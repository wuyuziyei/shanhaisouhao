import Foundation

/// 一条“外设插入 / 拔出 / 连接状态变化”的事件
struct PeripheralEvent: Codable {
    enum Kind: String, Codable {
        case appeared
        case disappeared
        case connected
        case disconnected
        case accessoryConnected
        case accessoryDisconnected
        case error

        var label: String {
            switch self {
            case .appeared: return "插入"
            case .disappeared: return "拔出"
            case .connected: return "连接"
            case .disconnected: return "断开"
            case .accessoryConnected: return "配件接入"
            case .accessoryDisconnected: return "配件移除"
            case .error: return "错误"
            }
        }

        var symbol: String {
            switch self {
            case .appeared: return "bolt.horizontal.circle.fill"
            case .disappeared: return "bolt.horizontal.circle"
            case .connected: return "link.circle.fill"
            case .disconnected: return "link.circle"
            case .accessoryConnected: return "cable.connector"
            case .accessoryDisconnected: return "cable.connector.slash"
            case .error: return "exclamationmark.triangle"
            }
        }
    }

    let id: UUID
    let date: Date
    let kind: Kind
    let name: String
    let identifier: String
    let detail: String

    init(id: UUID = UUID(), date: Date = Date(), kind: Kind,
         name: String, identifier: String, detail: String = "") {
        self.id = id
        self.date = date
        self.kind = kind
        self.name = name
        self.identifier = identifier
        self.detail = detail
    }

    var timeText: String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return f.string(from: date)
    }

    var csvRow: String {
        let clean: (String) -> String = { s in
            s.replacingOccurrences(of: ",", with: " ").replacingOccurrences(of: "\"", with: "'")
        }
        return [timeText, kind.label, clean(name), clean(identifier), clean(detail)].joined(separator: ",")
    }
}
