import Foundation

/// 事件日志：内存 + 本地 JSON 落盘，可导出 CSV
final class EventStore {

    static let shared = EventStore()

    private(set) var events: [PeripheralEvent] = []
    private let limit = 2000

    private var fileURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PeripheralWatch", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("events.json")
    }

    private override init() { }

    func load() {
        guard let data = try? Data(contentsOf: fileURL) else { return }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        events = (try? decoder.decode([PeripheralEvent].self, from: data)) ?? []
    }

    func append(_ event: PeripheralEvent) {
        events.insert(event, at: 0)
        if events.count > limit {
            events.removeLast(events.count - limit)
        }
        save()
    }

    func clear() {
        events.removeAll()
        save()
    }

    private func save() {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(events) else { return }
        try? data.write(to: fileURL, options: .atomic)
    }

    var csvText: String {
        let head = "time,event,name,identifier,detail\n"
        let body = events.map { $0.csvRow }.joined(separator: "\n")
        return head + body
    }

    @discardableResult
    func writeCSV() -> URL? {
        let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        let url = dir.appendingPathComponent("peripheral-events.csv")
        let data = csvText.data(using: .utf8) ?? Data()
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }
}
