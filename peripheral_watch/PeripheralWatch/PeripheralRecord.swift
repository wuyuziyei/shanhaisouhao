import Foundation

/// 扫描到的 BLE 外设的当前状态快照
struct PeripheralRecord {
    let id: String
    var name: String
    var rssi: Int
    var lastSeen: Date
    var isConnected: Bool
    var serviceUUIDs: [String]

    var rssiDescription: String {
        switch rssi {
        case (-59)...: return "很强"
        case (-69)...: return "强"
        case (-79)...: return "中"
        case (-89)...: return "弱"
        default: return "极弱"
        }
    }

    var ageText: String {
        return "\(Int(Date().timeIntervalSince(lastSeen))) 秒前"
    }
}
