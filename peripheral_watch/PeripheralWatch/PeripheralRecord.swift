import Foundation

/// 扫描到的 BLE 外设的当前状态快照
struct PeripheralRecord {
    let id: String
    var name: String
    var rssi: Int
    var lastSeen: Date
    var isConnected: Bool
    var serviceUUIDs: [String]
    var manufacturerData: Data? = nil
    var services: [PeripheralService] = []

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

    var manufacturerHex: String {
        guard let data = manufacturerData, !data.isEmpty else { return "" }
        return data.hexString
    }
}

/// 连接后发现的 GATT 服务
struct PeripheralService {
    let uuid: String
    var characteristics: [PeripheralCharacteristic]
}

/// GATT 特征：UUID、属性、当前值
struct PeripheralCharacteristic {
    let uuid: String
    let properties: String
    let valueHex: String
}
