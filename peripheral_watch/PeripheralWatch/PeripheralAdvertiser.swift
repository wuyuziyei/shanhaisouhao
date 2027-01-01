import Foundation
import CoreBluetooth

/// 模拟外设：以 CBPeripheralManager（Peripheral 角色）对外广播，
/// 并可对外提供一个可读写的 GATT 服务，让别的 App 把你这台手机当成某个外设。
///
/// 重要限制：iOS 不允许在广播里自定义「名字」——广告名固定取本机『设置 > 蓝牙』的名称。
/// 能伪装的是 **服务 UUID** 和 **厂商数据（manufacturer data）**，
/// 绝大多数近距检测正是靠这两项判定。要名字一致，就把本机蓝牙名称改成目标名。
final class PeripheralAdvertiser: NSObject {

    static let shared = PeripheralAdvertiser()

    enum State: String {
        case idle
        case advertising
        case unsupported
        case unauthorized
        case poweredOff
        case failed

        var text: String {
            switch self {
            case .idle: return "未广播"
            case .advertising: return "广播中"
            case .unsupported: return "本机不支持蓝牙"
            case .unauthorized: return "未授权蓝牙"
            case .poweredOff: return "蓝牙已关闭"
            case .failed: return "广播失败"
            }
        }
    }

    private enum Key {
        static let enabled = "pw.adv.enabled"
        static let serviceUUID = "pw.adv.serviceUUID"
        static let manufacturer = "pw.adv.manufacturer"
        static let charUUID = "pw.adv.charUUID"
        static let charValue = "pw.adv.charValue"
    }

    private(set) var state: State = .idle
    private(set) var lastError: String = ""
    var onUpdate: (() -> Void)?

    var enabled: Bool {
        didSet {
            UserDefaults.standard.set(enabled, forKey: Key.enabled)
            restart()
        }
    }

    /// 要广播的服务 UUID，例如 181A 或 FFF0
    var serviceUUIDText: String {
        didSet { persist(Key.serviceUUID, serviceUUIDText); restart() }
    }

    /// 厂商数据（十六进制）。前 2 字节是厂商 ID（小端），后面是自定义负载
    var manufacturerHex: String {
        didSet { persist(Key.manufacturer, manufacturerHex); restart() }
    }

    /// 对外提供的特征 UUID（可选）。留空则只广播服务、不提供特征
    var characteristicUUIDText: String {
        didSet { persist(Key.charUUID, characteristicUUIDText); restart() }
    }

    /// 特征值（十六进制，被读取时返回它）
    var characteristicValueHex: String {
        didSet { persist(Key.charValue, characteristicValueHex); restart() }
    }

    private var manager: CBPeripheralManager?
    private var localService: CBMutableService?

    private override init() {
        let d = UserDefaults.standard
        enabled = d.bool(forKey: Key.enabled)
        serviceUUIDText = d.string(forKey: Key.serviceUUID) ?? ""
        manufacturerHex = d.string(forKey: Key.manufacturer) ?? ""
        characteristicUUIDText = d.string(forKey: Key.charUUID) ?? ""
        characteristicValueHex = d.string(forKey: Key.charValue) ?? ""
        super.init()
    }

    private func persist(_ key: String, _ value: String) {
        UserDefaults.standard.set(value, forKey: key)
    }

    /// 开启后才会创建 CBPeripheralManager，避免一进设置页就弹系统蓝牙权限框
    func restart() {
        if !enabled {
            manager?.stopAdvertising()
            state = .idle
            onUpdate?()
            return
        }
        if manager == nil {
            manager = CBPeripheralManager(delegate: self, queue: .main)
            return
        }
        buildAndAdvertise()
    }

    private func buildAndAdvertise() {
        guard let manager = manager else { return }
        manager.stopAdvertising()

        let uuidText = serviceUUIDText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !uuidText.isEmpty, let uuid = CBUUID(string: uuidText) else {
            state = .failed
            lastError = "请填写有效的服务 UUID"
            onUpdate?()
            return
        }

        let svc = CBMutableService(type: uuid, primaryService: true)
        let charText = characteristicUUIDText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !charText.isEmpty, let cUUID = CBUUID(string: charText) {
            let value = Data(hex: characteristicValueHex) ?? Data()
            let ch = CBMutableCharacteristic(type: cUUID,
                                              properties: [.read, .write],
                                              value: value,
                                              permissions: [.readable, .writeable])
            svc.characteristics = [ch]
        }
        manager.add(svc)
        localService = svc

        var adv: [String: Any] = [CBAdvertisementDataServiceUUIDsKey: [uuid]]
        let mfrText = manufacturerHex.trimmingCharacters(in: .whitespacesAndNewlines)
        if !mfrText.isEmpty, let mfr = Data(hex: mfrText) {
            adv[CBAdvertisementDataManufacturerDataKey] = mfr
        }
        manager.startAdvertising(adv)
        onUpdate?()
    }
}

extension PeripheralAdvertiser: CBPeripheralManagerDelegate {

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        switch peripheral.state {
        case .poweredOn:
            lastError = ""
            buildAndAdvertise()
        case .poweredOff:
            state = .poweredOff
        case .unauthorized:
            state = .unauthorized
        case .unsupported:
            state = .unsupported
        default:
            state = .idle
        }
        onUpdate?()
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if let e = error {
            state = .failed
            lastError = e.localizedDescription
        } else {
            state = .advertising
            lastError = ""
        }
        onUpdate?()
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        if let ch = request.characteristic,
           let svc = localService,
           let original = svc.characteristics?.first(where: { $0.uuid == ch.uuid }),
           let value = original.value {
            request.value = value
        }
        peripheral.respond(to: request, result: .success)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for r in requests {
            if let ch = r.characteristic,
               let svc = localService,
               let idx = svc.characteristics?.firstIndex(where: { $0.uuid == ch.uuid }) {
                svc.characteristics?[idx].value = r.value
            }
            peripheral.respond(to: r, result: .success)
        }
    }
}

extension Data {
    /// 十六进制字符串转字节数组
    init?(hex: String) {
        let cleaned = hex.replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: ":", with: "")
            .replacingOccurrences(of: "-", with: "")
        if cleaned.isEmpty { return Data() }
        guard cleaned.count % 2 == 0 else { return nil }
        var bytes = [UInt8]()
        bytes.reserveCapacity(cleaned.count / 2)
        var index = cleaned.startIndex
        while index < cleaned.endIndex {
            let next = cleaned.index(index, offsetBy: 2)
            guard let b = UInt8(cleaned[index..<next], radix: 16) else { return nil }
            bytes.append(b)
            index = next
        }
        self.init(bytes)
    }

    /// 字节数组转十六进制字符串
    var hexString: String {
        return map { String(format: "%02x", $0) }.joined()
    }
}
