import Foundation

/// 文件落盘的大本地库 / 结果缓存（不受 WKWebView localStorage 容量限制）
final class LocalStore {
    private let dir: URL
    private let lock = NSLock()
    private var readers: [String: FileHandle] = [:]
    private var carries: [String: Data] = [:]
    private var writers: [String: FileHandle] = [:]

    init(dir: URL) {
        self.dir = dir
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
    }

    private func url(_ name: String) -> URL { dir.appendingPathComponent(name) }

    /// 字符长度（与 JS 字符串下标一致：UTF-16 code unit）
    func length(name: String) -> Int {
        lock.lock(); defer { lock.unlock() }
        guard let s = try? String(contentsOf: url(name), encoding: .utf8) else { return 0 }
        return s.utf16.count
    }

    func read(name: String, offset: Int, length: Int) -> String {
        lock.lock(); defer { lock.unlock() }
        guard offset >= 0, length > 0,
              let s = try? String(contentsOf: url(name), encoding: .utf8) else { return "" }
        let units = Array(s.utf16)
        guard offset < units.count else { return "" }
        let end = min(units.count, offset + length)
        return String(decoding: units[offset..<end], as: UTF16.self)
    }

    func saveStart(name: String) {
        lock.lock(); defer { lock.unlock() }
        writers[name]?.closeFile()
        writers[name] = nil
        let tmp = url(name + ".tmp")
        try? FileManager.default.removeItem(at: tmp)
        FileManager.default.createFile(atPath: tmp.path, contents: nil)
        writers[name] = try? FileHandle(forWritingTo: tmp)
    }

    func saveChunk(name: String, _ text: String) {
        lock.lock(); defer { lock.unlock() }
        guard let h = writers[name], let data = text.data(using: .utf8), !data.isEmpty else { return }
        h.write(data)
    }

    func saveEnd(name: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let h = writers[name] else { return false }
        writers[name] = nil
        h.synchronizeFile()
        h.closeFile()
        let tmp = url(name + ".tmp")
        let dst = url(name)
        do {
            try? FileManager.default.removeItem(at: dst)
            try FileManager.default.moveItem(at: tmp, to: dst)
            return true
        } catch {
            return false
        }
    }

    func clear(name: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        readers[name]?.closeFile()
        readers[name] = nil
        writers[name]?.closeFile()
        writers[name] = nil
        carries[name] = nil
        let f = url(name)
        let t = url(name + ".tmp")
        try? FileManager.default.removeItem(at: t)
        if FileManager.default.fileExists(atPath: f.path) {
            do { try FileManager.default.removeItem(at: f) } catch { return false }
        }
        return true
    }

    func readAllStart(name: String) {
        lock.lock(); defer { lock.unlock() }
        readers[name]?.closeFile()
        readers[name] = nil
        carries[name] = Data()
        guard FileManager.default.fileExists(atPath: url(name).path),
              let h = try? FileHandle(forReadingFrom: url(name)) else { return }
        readers[name] = h
    }

    func readAllChunk(name: String) -> String {
        lock.lock(); defer { lock.unlock() }
        guard let h = readers[name] else { return "" }
        guard let data = try? h.read(upToCount: 400_000), !data.isEmpty else {
            readers[name]?.closeFile()
            readers[name] = nil
            carries[name] = nil
            return ""
        }
        var carry = carries[name] ?? Data()
        carry.append(data)
        let (text, rest) = LocalStore.decodeUTF8(carry)
        carries[name] = rest
        return text
    }

    /// 按 UTF-8 解码，末尾不完整的多字节序列留到下一块
    static func decodeUTF8(_ data: Data) -> (String, Data) {
        // 相对下标：Data 切片的下标空间可能不从 0 开始
        let base = data.startIndex
        let count = data.count
        var cut = count
        var i = count - 1
        var scanned = 0
        while i >= 0 && scanned < 4 {
            let b = data[base + i]
            if b & 0xC0 == 0x80 {
                i -= 1
                scanned += 1
                continue
            }
            let need: Int
            if b < 0x80 { need = 1 }
            else if b & 0xE0 == 0xC0 { need = 2 }
            else if b & 0xF0 == 0xE0 { need = 3 }
            else { need = 4 }
            if count - i < need { cut = i }
            break
        }
        let text = String(decoding: data.prefix(cut), as: UTF8.self)
        let rest = Data(data.suffix(count - cut))
        return (text, rest)
    }
}
