import Foundation
import Dispatch
import Network

/// App 内置的本地 HTTP 服务：
///  1) 提供前端静态资源（http://127.0.0.1:port/index.html）
///     —— 用 http 源而不是 file://，保证 localStorage 有稳定 origin、页面同源可用
///  2) /__proxy  —— 原生代发跨域请求，绕开 WKWebView 的 CORS 限制
///  3) /__store  —— 本地账号库 / 结果缓存的文件读写（同步 XHR 调用，不受 localStorage 容量限制）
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

    private let root: URL
    private let store: LocalStore
    private let http: HTTPClient
    private let queue = DispatchQueue(label: "shydt.server", qos: .userInitiated)
    private var listener: NWListener?
    private(set) var port: Int = 0
    /// 保持活跃连接处理器不被释放（否则连接会立刻断开）
    private var handlers: [ObjectIdentifier: ConnHandler] = [:]

    init(root: URL, store: LocalStore, http: HTTPClient) {
        self.root = root
        self.store = store
        self.http = http
    }

    // MARK: - 启动

    func start(completion: @escaping (Result<Int, Error>) -> Void) {
        // iOS 上不能依赖固定端口：8971...8999 可能被系统或其它进程占用，
        // 而 NWListener 对显式端口的失败反馈很弱（只有 .failed，没有原因）。
        // 策略：先在系统临时端口段随机试若干个，再回退到 8971...8999。
        var candidates: [Int] = []
        let saved = UserDefaults.standard.integer(forKey: "shydt.port")
        if saved > 0 { candidates.append(saved) }
        for _ in 0..<24 { candidates.append(Int.random(in: 49152...65535)) }
        for p in 8971...8999 where !candidates.contains(p) { candidates.append(p) }
        attempt(candidates, index: 0, lastError: nil, completion: completion)
    }

    private func attempt(_ candidates: [Int], index: Int, lastError: String?,
                         completion: @escaping (Result<Int, Error>) -> Void) {
        guard index < candidates.count else {
            let detail = (lastError ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let text = detail.isEmpty
                ? "无法启动本地服务（端口被占用）"
                : "无法启动本地服务（端口被占用）：\(detail)"
            completion(.failure(NSError(domain: "shydt.server", code: -1,
                userInfo: [NSLocalizedDescriptionKey: text])))
            return
        }
        let candidate = candidates[index]
        guard let port = NWEndpoint.Port(rawValue: UInt16(candidate)) else {
            attempt(candidates, index: index + 1, lastError: lastError, completion: completion)
            return
        }
        let listener: NWListener
        do {
            listener = try NWListener(using: .tcp, on: port)
        } catch {
            let text = "port \(candidate) 创建失败：\(error)"
            NSLog("[shydt] %@", text)
            attempt(candidates, index: index + 1, lastError: text, completion: completion)
            return
        }
        var settled = false
        // 单个候选端口最多等 5 秒，超时即换下一个（iOS 上 NWListener 可能一直停在 .waiting）
        var timeout: DispatchWorkItem?
        listener.stateUpdateHandler = { [weak self] (state: NWListener.State) in
            guard let self = self else { return }
            switch state {
            case .ready:
                guard !settled else { return }
                settled = true
                timeout?.cancel()
                listener.stateUpdateHandler = nil
                self.listener = listener
                self.port = candidate
                UserDefaults.standard.set(candidate, forKey: "shydt.port")
                listener.newConnectionHandler = { conn in self.handle(conn) }
                completion(.success(candidate))
            case .failed(let error):
                guard !settled else { return }
                settled = true
                timeout?.cancel()
                listener.stateUpdateHandler = nil
                listener.cancel()
                let text = "port \(candidate) 失败：\(error)"
                NSLog("[shydt] %@", text)
                self.attempt(candidates, index: index + 1, lastError: text, completion: completion)
            case .cancelled:
                if !settled {
                    settled = true
                    timeout?.cancel()
                    self.attempt(candidates, index: index + 1, lastError: lastError, completion: completion)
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
            let text = "port \(candidate) 等待超时"
            NSLog("[shydt] %@", text)
            self?.attempt(candidates, index: index + 1, lastError: text, completion: completion)
        }
        timeout = work
        queue.asyncAfter(deadline: .now() + 5, execute: work)
    }

    func stop() {
        listener?.cancel()
        listener = nil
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

        private func readMore() {
            conn.receive(minimumIncompleteLength: 1, maximumLength: 512 * 1024) { [weak self] data, _, isComplete, error in
                guard let self = self else { return }
                if let d = data, !d.isEmpty { self.buffer.append(d) }
                if let (req, consumed) = self.server.parse(self.buffer) {
                    self.buffer.removeFirst(consumed)
                    self.server.dispatch(req, conn: self.conn) { [weak self] keepAlive in
                        guard let self = self else { return }
                        if keepAlive { self.readMore() } else { self.server.release(self.conn); self.conn.cancel() }
                    }
                    return
                }
                if isComplete || error != nil { self.server.release(self.conn); self.conn.cancel(); return }
                self.readMore()
            }
        }
    }

    /// 解析请求；头部或 body 不完整时返回 nil 等待更多数据
    private func parse(_ data: Data) -> (Request, Int)? {
        let sep = Data("\r\n\r\n".utf8)
        guard let range = data.range(of: sep) else { return nil }
        let headerEnd = range.upperBound
        let headerData = data.subdata(in: 0..<range.lowerBound)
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
        guard data.count >= headerEnd + contentLength else { return nil }
        req.body = data.subdata(in: headerEnd..<(headerEnd + contentLength))
        return (req, headerEnd + contentLength)
    }

    private func dispatch(_ req: Request, conn: NWConnection, done: @escaping (Bool) -> Void) {
        if req.path == "/__proxy" {
            proxy(req) { resp in self.write(resp, to: conn, request: req, done: done) }
            return
        }
        let resp = route(req)
        write(resp, to: conn, request: req, done: done)
    }

    private func write(_ resp: Response, to conn: NWConnection, request req: Request, done: @escaping (Bool) -> Void) {
        var headers = resp.headers
        headers["Content-Length"] = String(resp.body.count)
        let keepAlive = (req.headers["connection"]?.lowercased() != "close")
        headers["Connection"] = keepAlive ? "keep-alive" : "close"
        headers["Access-Control-Allow-Origin"] = "*"
        headers["Cache-Control"] = "no-store"
        var head = "HTTP/1.1 \(resp.status) \(HTTPURLResponse.localizedString(forStatusCode: resp.status))\r\n"
        for (k, v) in headers { head += "\(k): \(v)\r\n" }
        head += "\r\n"
        var out = Data(head.utf8)
        out.append(resp.body)
        conn.send(content: out, completion: .contentProcessed { _ in done(keepAlive) })
    }

    // MARK: - 路由

    private func route(_ req: Request) -> Response {
        if req.path == "/__ping" { return text("ok") }
        if req.path.hasPrefix("/__store/") { return storeRoute(req) }
        return staticFile(req)
    }

    private func storeRoute(_ req: Request) -> Response {
        let name = req.query["name"] ?? ""
        guard name == AppInfo.localDBFile || name == AppInfo.searchCacheFile else {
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
            return text("1")
        case "readall_chunk":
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
