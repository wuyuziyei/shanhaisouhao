import Foundation
import Dispatch
import Darwin
import Network

/// App 内置的本地 HTTP 服务：
///  1) 提供前端静态资源（http://127.0.0.1:port/index.html）
///     —— 用 http 源而不是 file://，保证 localStorage 有稳定 origin、页面同源可用
///  2) /__proxy  —— 原生代发跨域请求，绕开 WKWebView 的 CORS 限制
///  3) /__store  —— 本地账号库 / 结果缓存的文件读写（同步 XHR 调用，不受 localStorage 容量限制）
///
/// iOS 13.6.1 真机实测：`NWListener` 无论哪种写法（仅端口 / 端点+端口 / 仅端点）
/// 都直接以 POSIXErrorCode: Invalid argument 失败（换任何端口号都一样）。
/// 因此 r20 起把 BSD socket 提为主路径，Network.framework 降为兜底：
///   A. 主路径：纯 BSD socket（bind 127.0.0.1 + listen），完全不依赖 Network.framework
///   B. 兜底：NWListener 显式绑定回环地址（requiredLocalEndpoint）并关闭 peer-to-peer
///   C. 每个候选端口都做一次 /__ping 自检，只有真能服务才宣布启动成功
final class LocalServer {
    struct Request {
        var method = "GET"
        var path = "/"
        var query: [String: String] = [:]
        var headers: [String: String] = [:]
        var body = Data()
    }
    struct Response {
        var status = 200
        var headers: [String: String] = [:]
        var body = Data()
    }

    private enum ListenerMode {
        /// 只给 requiredLocalEndpoint，端口由端点自带。
        /// Apple 的 init(using:on:) 端口参数默认就是 .any，两者同时给会冲突。
        case endpointOnly
        /// 同时给 requiredLocalEndpoint 和端口
        case endpointAndPort
        /// 只给端口（iOS 13.6.1 上会 EINVAL，保留作对照）
        case plainPort
    }

    private struct Attempt {
        var host: String
        var port: Int
        var mode: ListenerMode
    }

    private let root: URL
    private let store: LocalStore
    private let http: HTTPClient
    private let queue = DispatchQueue(label: "shydt.server", qos: .userInitiated)
    private var listener: NWListener?
    private var rawServer: RawServer?
    private(set) var port: Int = 0
    /// 保持活跃连接处理器不被释放（否则连接会立刻断开）
    private var handlers: [ObjectIdentifier: ConnHandler] = [:]
    private var rawHandlers: [Int32: RawConnHandler] = [:]
    private let rawLock = NSLock()
    private var failures: [String] = []
    private var portCandidates: [Int] = []

    init(root: URL, store: LocalStore, http: HTTPClient) {
        self.root = root
        self.store = store
        self.http = http
    }

    // MARK: - 启动

    func start(completion: @escaping (Result<Int, Error>) -> Void) {
        DiagLog.append("本地服务开始启动")
        failures = []
        var ports: [Int] = []
        let saved = UserDefaults.standard.integer(forKey: "shydt.port")
        if saved > 0 { ports.append(saved) }
        if !ports.contains(8971) { ports.append(8971) }
        for _ in 0..<3 { ports.append(Int.random(in: 49152...65535)) }
        portCandidates = ports

        // 主路径：BSD socket。iOS 13.6.1 真机实测 NWListener 三种写法全部 EINVAL，
        // 所以先跑 POSIX；POSIX 全失败才退回 Network.framework。
        attemptRaw(index: 0, completion: completion)
    }

    /// Network.framework 的候选计划（只作兜底，只保留官方「仅 requiredLocalEndpoint」写法）
    private func networkPlan() -> [Attempt] {
        var plan: [Attempt] = []
        for p in portCandidates.prefix(3) {
            plan.append(Attempt(host: "127.0.0.1", port: p, mode: .endpointOnly))
        }
        return plan
    }

    private func attemptNetwork(_ plan: [Attempt], index: Int,
                               completion: @escaping (Result<Int, Error>) -> Void) {
        guard index < plan.count else {
            record("NWListener 全部候选失败，本地服务无法启动")
            let detail = failures.suffix(8).joined(separator: " | ")
            let text = detail.isEmpty ? "无法启动本地服务" : detail
            completion(.failure(NSError(domain: "shydt.server", code: -1,
                                       userInfo: [NSLocalizedDescriptionKey: text])))
            return
        }
        let a = plan[index]
        guard let nwPort = NWEndpoint.Port(rawValue: UInt16(a.port)) else {
            attemptNetwork(plan, index: index + 1, completion: completion)
            return
        }
        let params = NWParameters.tcp
        // iOS 上默认会带上 peer-to-peer(AWDL) 网卡，正是 EINVAL 的高发原因
        params.includePeerToPeer = false
        let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(a.host), port: nwPort)

        var listener: NWListener
        switch a.mode {
        case .endpointOnly:
            // 官方写法：端点完全由 requiredLocalEndpoint 提供，端口参数留默认 .any
            params.requiredLocalEndpoint = endpoint
            do {
                listener = try NWListener(using: params)
            } catch {
                let text = "NWListener \(a.host):\(a.port) 创建失败(仅端点)：\(error)"
                record(text)
                attemptNetwork(plan, index: index + 1, completion: completion)
                return
            }
        case .endpointAndPort:
            params.requiredLocalEndpoint = endpoint
            do {
                listener = try NWListener(using: params, on: nwPort)
            } catch {
                let text = "NWListener \(a.host):\(a.port) 创建失败(端点+端口)：\(error)"
                record(text)
                attemptNetwork(plan, index: index + 1, completion: completion)
                return
            }
        case .plainPort:
            do {
                listener = try NWListener(using: params, on: nwPort)
            } catch {
                let text = "NWListener \(a.host):\(a.port) 创建失败(仅端口)：\(error)"
                record(text)
                attemptNetwork(plan, index: index + 1, completion: completion)
                return
            }
        }

        var settled = false
        var timeout: DispatchWorkItem?
        listener.stateUpdateHandler = { [weak self] (state: NWListener.State) in
            guard let self = self else { return }
            switch state {
            case .ready:
                guard !settled else { return }
                settled = true
                timeout?.cancel()
                listener.stateUpdateHandler = nil
                listener.newConnectionHandler = { conn in self.handle(conn) }
                // 自检：确认这个端口真的能服务，再宣布成功
                var verified = false
                self.verify(port: a.port) { ok in
                    guard !verified else { return }
                    verified = true
                    if ok {
                        self.listener = listener
                        self.port = a.port
                        UserDefaults.standard.set(a.port, forKey: "shydt.port")
                        completion(.success(a.port))
                    } else {
                        listener.cancel()
                        self.record("NWListener \(a.host):\(a.port) 起来了但 /__ping 不通")
                        self.attemptNetwork(plan, index: index + 1, completion: completion)
                    }
                }
            case .failed(let error):
                guard !settled else { return }
                settled = true
                timeout?.cancel()
                listener.stateUpdateHandler = nil
                listener.cancel()
                let text = "NWListener \(a.host):\(a.port) 失败：\(error)"
                self.record(text)
                self.attemptNetwork(plan, index: index + 1, completion: completion)
            case .cancelled:
                if !settled {
                    settled = true
                    timeout?.cancel()
                    self.attemptNetwork(plan, index: index + 1, completion: completion)
                }
            default:
                break
            }
        }
        listener.start(queue: queue)
        let work = DispatchWorkItem { [weak self] in
            guard !settled else { return }
            settled = true
            listener.stateUpdateHandler = nil
            listener.cancel()
            let text = "NWListener \(a.host):\(a.port) 等待超时"
            self?.record(text)
            self?.attemptNetwork(plan, index: index + 1, completion: completion)
        }
        timeout = work
        queue.asyncAfter(deadline: .now() + 2, execute: work)
    }

    // MARK: - POSIX socket 兜底实现（完全不依赖 Network.framework）

    private func attemptRaw(index: Int, completion: @escaping (Result<Int, Error>) -> Void) {
        guard index < portCandidates.count else {
            record("POSIX socket 全部候选失败，改用 NWListener 兜底")
            attemptNetwork(networkPlan(), index: 0, completion: completion)
            return
        }
        let p = portCandidates[index]
        let server = RawServer { [weak self] fd in self?.handleRaw(fd) }
        if let err = server.start(port: p) {
            record("POSIX socket \(p) 失败：\(err)")
            attemptRaw(index: index + 1, completion: completion)
            return
        }
        verify(port: p) { [weak self] ok in
            guard let self = self else { return }
            if ok {
                self.rawServer = server
                self.port = p
                UserDefaults.standard.set(p, forKey: "shydt.port")
                self.record("POSIX socket 已监听 127.0.0.1:\(p)")
                DiagLog.append("本地服务就绪，端口 \(p)")
                completion(.success(p))
            } else {
                server.stop()
                self.record("POSIX socket \(p) 起来了但 /__ping 不通")
                self.attemptRaw(index: index + 1, completion: completion)
            }
        }
    }

    /// 自检：向刚绑定的端口发一次 /__ping，确认真的能应答
    private func verify(port: Int, completion: @escaping (Bool) -> Void) {
        guard let url = URL(string: "http://127.0.0.1:\(port)/__ping") else {
            completion(false)
            return
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 4
        req.cachePolicy = .reloadIgnoringLocalCacheData
        var finished = false
        let task = URLSession.shared.dataTask(with: req) { data, _, _ in
            guard !finished else { return }
            finished = true
            let ok: Bool
            if let d = data, let s = String(data: d, encoding: .utf8) {
                ok = (s == "ok")
            } else {
                ok = false
            }
            completion(ok)
        }
        task.resume()
        queue.asyncAfter(deadline: .now() + 5) {
            if !finished {
                finished = true
                task.cancel()
                completion(false)
            }
        }
    }

    func stop() {
        listener?.cancel()
        listener = nil
        rawServer?.stop()
        rawServer = nil
        rawLock.lock()
        rawHandlers.removeAll()
        rawLock.unlock()
    }

    private func record(_ text: String) {
        NSLog("[shydt] %@", text)
        DiagLog.append(text)
        failures.append(text)
        if failures.count > 24 {
            failures.removeFirst(failures.count - 24)
        }
    }

    // MARK: - 连接处理

    private func handle(_ conn: NWConnection) {
        let handler = ConnHandler(conn: conn, server: self)
        handlers[ObjectIdentifier(conn)] = handler
        handler.start()
    }

    fileprivate func release(_ conn: NWConnection) {
        handlers.removeValue(forKey: ObjectIdentifier(conn))
    }

    private func handleRaw(_ fd: Int32) {
        let handler = RawConnHandler(fd: fd, server: self)
        rawLock.lock()
        rawHandlers[fd] = handler
        let live = rawHandlers.count
        rawLock.unlock()
        DiagLog.append("新连接 fd=\(fd)，当前连接数 \(live)")
        handler.start()
    }

    private func releaseRaw(_ handler: RawConnHandler) {
        rawLock.lock()
        var keep: [Int32: RawConnHandler] = [:]
        for (key, value) in rawHandlers {
            if value !== handler { keep[key] = value }
        }
        rawHandlers = keep
        let live = rawHandlers.count
        rawLock.unlock()
        DiagLog.append("连接关闭，剩余连接数 \(live)")
    }

    /// 单条 HTTP 连接：解析请求 -> 响应 -> 长连接下继续读下一个请求
    private final class ConnHandler {
        private let conn: NWConnection
        private let server: LocalServer
        private var buffer = Data()

        init(conn: NWConnection, server: LocalServer) {
            self.conn = conn
            self.server = server
        }

        func start() {
            conn.start(queue: server.queue)
            readMore()
        }

        /// 把 buffer 里已经收全的请求逐个派发出去。
        /// 返回 true 表示确实派发了一个请求（此时不能立刻再 receive：
        /// NWConnection 同时只允许一个未决的 receive）。
        @discardableResult
        private func pump() -> Bool {
            guard let (req, consumed) = server.parse(buffer) else { return false }
            buffer = server.drain(buffer, consumed: consumed)
            server.dispatch(req, sender: { [weak self] payload, cb in
                guard let self = self else { cb(); return }
                self.conn.send(content: payload, completion: .contentProcessed { _ in cb() })
            }, done: { [weak self] keepAlive in
                guard let self = self else { return }
                if !keepAlive { self.server.release(self.conn); self.conn.cancel(); return }
                // buffer 里可能还攒着下一个请求（长连接复用），先把它发出去，
                // 否则要等客户端再发新数据才会被读到，前端就会等到超时。
                if !self.pump() { self.readMore() }
            })
            return true
        }

        private func readMore() {
            conn.receive(minimumIncompleteLength: 1, maximumLength: 512 * 1024) { [weak self] data, _, isComplete, error in
                guard let self = self else { return }
                if let d = data, !d.isEmpty { self.buffer.append(d) }
                if self.pump() { return }
                if isComplete || error != nil { self.server.release(self.conn); self.conn.cancel(); return }
                self.readMore()
            }
        }
    }

    /// POSIX socket 的单连接处理器
    private final class RawConnHandler {
        private let fd: Int32
        private let queue: DispatchQueue
        private weak var server: LocalServer?
        private var source: DispatchSourceRead?
        private var buffer = Data()
        private var closed = false
        /// 请求已收到、响应还没写完的数量 / 对端半关闭标记。
        /// 响应是在 URLSession 的回调线程上写的，这里用锁保护，
        /// 免得和读线程抢同一个计数。
        private let stateLock = NSLock()
        private var pending = 0
        private var peerClosed = false

        private func beginRequest() {
            stateLock.lock()
            pending += 1
            stateLock.unlock()
        }

        /// 响应写完后调用；返回 true 表示这条连接可以关了
        private func endRequest() -> Bool {
            stateLock.lock()
            pending -= 1
            let shouldClose = (pending <= 0 && peerClosed)
            stateLock.unlock()
            return shouldClose
        }

        /// 对端半关闭；返回 true 表示没有在途响应、可以关连接
        private func markPeerClosed() -> Bool {
            stateLock.lock()
            peerClosed = true
            let idle = (pending <= 0)
            stateLock.unlock()
            return idle
        }

        init(fd: Int32, server: LocalServer) {
            self.fd = fd
            self.server = server
            self.queue = DispatchQueue(label: "shydt.raw.conn.\(fd)")
        }

        func start() {
            let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
            src.setEventHandler { [weak self] in self?.readMore() }
            let fdLocal = fd
            src.setCancelHandler { _ = Darwin.close(fdLocal) }
            source = src
            src.resume()
        }

        func closeConn() {
            guard !closed else { return }
            closed = true
            source?.cancel()
            source = nil
            server?.releaseRaw(self)
        }

        private func readMore() {
            var chunk = [UInt8](repeating: 0, count: 32 * 1024)
            // MSG_DONTWAIT：recv 绝不阻塞。
            // 旧写法在响应回调里再 readMore()，那个 recv 是阻塞的，
            // 于是每个 keep-alive 请求都多压一层栈、多占一个阻塞线程；
            // 首屏十几个并发大资源下来会把 App 打死。
            let n = chunk.withUnsafeMutableBytes { buf -> Int in
                recv(fd, buf.baseAddress, buf.count, Int32(MSG_DONTWAIT))
            }
            if n > 0 {
                buffer.append(contentsOf: chunk[0..<n])
                guard let server = server else { closeConn(); return }
                // 一段 TCP 里可能带多个请求：新版 WebKit 会复用长连接，
                // 两个请求可能挤在同一批数据里。必须把 buffer 里攒下的请求
                // 全部处理完，否则后一个请求没人应答，前端 fetch 只能等到
                // 超时，表现为「Load failed」。
                while let (req, consumed) = server.parse(buffer) {
                    buffer = server.drain(buffer, consumed: consumed)
                    beginRequest()
                    server.dispatch(req, sender: { [weak self] payload, cb in
                        guard let self = self else { cb(); return }
                        self.sendAll(payload) {
                            if self.endRequest() { self.closeConn() }
                            cb()
                        }
                    }, done: { [weak self] keepAlive in
                        guard let self = self else { return }
                        // keep-alive 的下一个请求交给 DispatchSource 再次触发读，
                        // 这里不要递归 readMore()（那会阻塞线程并累积栈帧）。
                        if !keepAlive { self.closeConn() }
                    })
                }
                return
            }
            if n == 0 {
                // 对端半关闭：可能还有响应在途。此时立刻关 fd 会让客户端
                // 收到 RST，而 /__proxy 用的是 POST，WebKit 不会自动重试
                // POST，于是直接报「Load failed」。先把在途响应写完再关。
                if self.markPeerClosed() { closeConn() }
                return
            }
            let e = errno
            if e == EAGAIN || e == EWOULDBLOCK { return }
            closeConn()
        }

        private func sendAll(_ data: Data, completion: @escaping () -> Void) {
            guard !data.isEmpty else { completion(); return }
            // 直接用 Data 的字节视图发送，避免 [UInt8](data) 再拷一份
            // （splash.mp4 有几十 MB，多一份拷贝很容易把内存吃穿）
            data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
                guard let base = raw.baseAddress else { completion(); return }
                let total = raw.count
                var sent = 0
                while sent < total {
                    let n = send(fd, base.advanced(by: sent), total - sent, Int32(0))
                    if n <= 0 { break }
                    sent += n
                }
                completion()
            }
        }
    }

    /// 极简 BSD socket 监听器：只做 bind/listen/accept，HTTP 解析复用上面的实现
    private final class RawServer {
        private let queue = DispatchQueue(label: "shydt.raw.accept")
        private var source: DispatchSourceRead?
        private var listenFD: Int32 = -1
        private let onAccept: (Int32) -> Void

        init(onAccept: @escaping (Int32) -> Void) {
            self.onAccept = onAccept
        }

        /// 返回 nil 表示监听成功；返回字符串表示失败原因
        func start(port: Int) -> String? {
            // 客户端提前断开时 send 会触发 SIGPIPE，直接把 App 打死
            _ = signal(SIGPIPE, SIG_IGN)

            let fd = socket(AF_INET, Int32(1), Int32(0))   // SOCK_STREAM
            guard fd >= 0 else {
                return "socket 失败 errno=\(errno)"
            }
            var yes: Int32 = 1
            setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = in_port_t(UInt16(port)).bigEndian
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

            let bindResult = withUnsafePointer(to: &addr) { ptr -> Int32 in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa -> Int32 in
                    bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindResult == 0 else {
                let e = errno
                _ = Darwin.close(fd)
                if e == EADDRINUSE { return "bind 失败：端口被占用" }
                return "bind 失败 errno=\(e)"
            }
            guard listen(fd, Int32(32)) == 0 else {
                let e = errno
                _ = Darwin.close(fd)
                return "listen 失败 errno=\(e)"
            }
            listenFD = fd

            let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
            src.setEventHandler { [weak self] in self?.acceptOne() }
            src.setCancelHandler { _ = Darwin.close(fd) }
            source = src
            src.resume()
            return nil
        }

        func stop() {
            source?.cancel()
            source = nil
        }

        private func acceptOne() {
            var addr = sockaddr_storage()
            var len = socklen_t(MemoryLayout<sockaddr_storage>.size)
            let client = withUnsafeMutablePointer(to: &addr) { p -> Int32 in
                p.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa -> Int32 in
                    withUnsafeMutablePointer(to: &len) { lp -> Int32 in
                        accept(listenFD, sa, lp)
                    }
                }
            }
            if client >= 0 {
                onAccept(client)
            }
        }
    }

    /// 解析请求；头部或 body 不完整时返回 nil 等待更多数据
    private func parse(_ data: Data) -> (Request, Int)? {
        let sep = Data("\r\n\r\n".utf8)
        guard let range = data.range(of: sep) else { return nil }
        let headerEnd = range.upperBound
        let headerData = data.subdata(in: data.startIndex..<range.lowerBound)
        guard let headerText = String(data: headerData, encoding: .utf8) else { return nil }
        var lines = headerText.components(separatedBy: "\r\n")
        guard !lines.isEmpty else { return nil }
        let parts = lines.removeFirst().split(separator: " ").map(String.init)
        guard parts.count >= 2 else { return nil }

        var req = Request()
        req.method = parts[0].uppercased()
        let target = parts[1]
        if let q = target.firstIndex(of: "?") {
            req.path = String(target[target.startIndex..<q])
            let qs = String(target[target.index(after: q)...])
            for pair in qs.components(separatedBy: "&") where !pair.isEmpty {
                let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
                if kv.count == 2 { req.query[percentDecode(kv[0])] = percentDecode(kv[1]) }
            }
        } else {
            req.path = String(target)
        }
        for line in lines {
            guard let idx = line.firstIndex(of: ":") else { continue }
            let key = String(line[line.startIndex..<idx]).trimmingCharacters(in: .whitespaces).lowercased()
            let value = String(line[line.index(after: idx)...]).trimmingCharacters(in: .whitespaces)
            req.headers[key] = value
        }
        let contentLength = Int(req.headers["content-length"] ?? "0") ?? 0
        let bodyEnd = headerEnd + contentLength
        guard data.endIndex >= bodyEnd else { return nil }
        req.body = data.subdata(in: headerEnd..<bodyEnd)
        // consumed 必须是「相对 startIndex 的元素个数」，不能是绝对下标：
        // buffer.removeFirst 之后 Data 的 startIndex 会前移，绝对下标会让
        // 同一 keep-alive 连接上的第二个请求越界崩溃（iOS 13.6.1 实测 SIGTRAP）。
        return (req, bodyEnd - data.startIndex)
    }

    /// 从缓冲区里去掉已消费的字节，并把 startIndex 归零，避免 Data 索引漂移累积
    private func drain(_ buffer: Data, consumed: Int) -> Data {
        guard consumed > 0 else { return buffer }
        var rest = Data()
        rest.reserveCapacity(buffer.count - consumed)
        rest.append(contentsOf: buffer.dropFirst(consumed))
        return rest
    }

    private func dispatch(_ req: Request,
                          sender: @escaping (Data, @escaping () -> Void) -> Void,
                          done: @escaping (Bool) -> Void) {
        DiagLog.append("REQ \(req.method) \(req.path)")
        let finish: (Response) -> Void = { resp in
            let (payload, keepAlive) = self.encode(resp, request: req)
            sender(payload) { done(keepAlive) }
        }
        if req.path == "/__proxy" {
            proxy(req, completion: finish)
            return
        }
        if req.path == "/__diag" {
            finish(text(DiagLog.tail(80)))
            return
        }
        finish(route(req))
    }

    private func encode(_ resp: Response, request req: Request) -> (Data, Bool) {
        var headers = resp.headers
        let keepAlive = (req.headers["connection"]?.lowercased() != "close")
        headers["Content-Length"] = String(resp.body.count)
        headers["Connection"] = keepAlive ? "keep-alive" : "close"
        headers["Access-Control-Allow-Origin"] = "*"
        headers["Cache-Control"] = "no-store"
        var head = "HTTP/1.1 \(resp.status) \(HTTPURLResponse.localizedString(forStatusCode: resp.status))\r\n"
        for (k, v) in headers { head += "\(k): \(v)\r\n" }
        head += "\r\n"
        var out = Data(head.utf8)
        out.reserveCapacity(head.utf8.count + resp.body.count)
        out.append(resp.body)
        return (out, keepAlive)
    }

    // MARK: - 路由

    private func route(_ req: Request) -> Response {
        if req.path == "/__ping" { return text("ok") }
        if req.path.hasPrefix("/__store/") { return storeRoute(req) }
        return staticFile(req)
    }

    private func storeRoute(_ req: Request) -> Response {
        let name = req.query["name"] ?? ""
        guard name == AppInfo.localDBFile || name == AppInfo.searchCacheFile
              || name == AppInfo.loginStateFile else {
            return text("bad name", status: 400)
        }
        let action = String(req.path.dropFirst("/__store/".count))
        switch action {
        case "len":
            return text(String(store.length(name: name)))
        case "read":
            let off = Int(req.query["off"] ?? "0") ?? 0
            let len = Int(req.query["len"] ?? "0") ?? 0
            return text(store.read(name: name, offset: off, length: len))
        case "save_start":
            store.saveStart(name: name)
            return text("1")
        case "save_chunk":
            store.saveChunk(name: name, String(data: req.body, encoding: .utf8) ?? "")
            return text("1")
        case "save_end":
            return text(store.saveEnd(name: name) ? "1" : "0")
        case "clear":
            return text(store.clear(name: name) ? "1" : "0")
        case "readall_start":
            store.readAllStart(name: name)
            return text(store.readAllChunk(name: name))
        default:
            return text("bad action", status: 400)
        }
    }

    private func staticFile(_ req: Request) -> Response {
        var p = req.path
        if p.hasSuffix("/") { p += "index.html" }
        if p.contains("..") || p.contains("\\") { return text("forbidden", status: 403) }
        let rel = p.hasPrefix("/") ? String(p.dropFirst()) : p
        let url = root.appendingPathComponent(rel)
        guard FileManager.default.fileExists(atPath: url.path), let data = try? Data(contentsOf: url) else {
            return text("not found", status: 404)
        }
        var resp = Response()
        resp.headers["Content-Type"] = mimeType(for: url.pathExtension)
        resp.body = data
        if data.count > 1_000_000 {
            DiagLog.append("大文件响应：\(rel) \(data.count) 字节")
        }
        return resp
    }

    private func proxy(_ req: Request, completion: @escaping (Response) -> Void) {
        guard let desc = (try? JSONSerialization.jsonObject(with: req.body)) as? [String: Any],
              let url = desc["url"] as? String, !url.isEmpty else {
            completion(json(["error": "bad request"]))
            return
        }
        let method = (desc["method"] as? String) ?? "GET"
        var headers: [String: String] = [:]
        if let h = desc["headers"] as? [String: String] { headers = h }
        var body: Data? = nil
        if let b = desc["body"] as? String, !b.isEmpty { body = b.data(using: .utf8) }
        http.request(url, method: method, headers: headers, body: body, timeout: 40) { result in
            switch result {
            case .success(let r):
                completion(self.json([
                    "status": r.status,
                    "statusText": HTTPURLResponse.localizedString(forStatusCode: r.status),
                    "headers": r.headers,
                    "bodyB64": r.body.base64EncodedString()
                ]))
            case .failure(let e):
                completion(self.json(["error": e.localizedDescription]))
            }
        }
    }

    // MARK: - 工具

    private func text(_ s: String, status: Int = 200) -> Response {
        var resp = Response()
        resp.status = status
        resp.headers["Content-Type"] = "text/plain; charset=utf-8"
        resp.body = Data(s.utf8)
        return resp
    }

    private func json(_ obj: [String: Any]) -> Response {
        var resp = Response()
        resp.headers["Content-Type"] = "application/json; charset=utf-8"
        resp.body = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
        return resp
    }

    private func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "txt", "md": return "text/plain; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "svg": return "image/svg+xml"
        case "ico": return "image/x-icon"
        case "mp4": return "video/mp4"
        case "webm": return "video/webm"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "webp": return "image/webp"
        default: return "application/octet-stream"
        }
    }
}
