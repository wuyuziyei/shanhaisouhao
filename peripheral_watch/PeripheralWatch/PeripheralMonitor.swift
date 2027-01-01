import Foundation
import CoreBluetooth

/// BLE 外设接入监控。
/// 说明：iOS 从未开放经典蓝牙 SPP 给第三方 App，本工具只覆盖 BLE 外设。
/// CoreBluetooth 回调队列指定为 main，因此所有 UI 刷新都可直接在同一线程进行。
final class PeripheralMonitor: NSObject {

    static let shared = PeripheralMonitor()

    enum ScanState: String {
        case idle
        case scanning
        case unauthorized
        case unsupported
        case poweredOff
        case unknown

        var text: String {
            switch self {
            case .idle: return "未扫描"
            case .scanning: return "扫描中"
            case .unauthorized: return "未授权"
            case .unsupported: return "不支持"
            case .poweredOff: return "已关闭"
            case .unknown: return "未知"
            }
        }
    }

    private(set) var state: ScanState = .idle
    private(set) var records: [PeripheralRecord] = []
    private(set) var statusText: String = "初始化中"

    var onUpdate: (() -> Void)?
    var onEvent: ((PeripheralEvent) -> Void)?

    var nameFilter: String {
        didSet {
            UserDefaults.standard.set(nameFilter, forKey: "pw.nameFilter")
            rebuild()
        }
    }

    var serviceUUIDFilter: String {
        didSet {
            UserDefaults.standard.set(serviceUUIDFilter, forKey: "pw.serviceUUIDFilter")
            restartScan()
        }
    }

    var autoConnectFirstMatch: Bool {
        didSet { UserDefaults.standard.set(autoConnectFirstMatch, forKey: "pw.autoConnect") }
    }

    private var central: CBCentralManager!
    private var seen: [String: PeripheralRecord] = [:]
    private var peripherals: [String: CBPeripheral] = [:]
    private var pendingConnect: Set<String> = []
    private var timer: Timer?
    private let restoreKey = "com.local.PeripheralWatch.central"

    private override init() {
        nameFilter = UserDefaults.standard.string(forKey: "pw.nameFilter") ?? ""
        serviceUUIDFilter = UserDefaults.standard.string(forKey: "pw.serviceUUIDFilter") ?? ""
        autoConnectFirstMatch = UserDefaults.standard.bool(forKey: "pw.autoConnect")
        super.init()
    }

    func start() {
        guard central == nil else { return }
        central = CBCentralManager(delegate: self, queue: .main,
                                   options: [CBCentralManagerOptionRestoreIdentifierKey: restoreKey])
    }

    func startScanning() {
        guard let central = central else { return }
        if state == .scanning {
            central.stopScan()
            rebuild()
        }
        central.scanForPeripherals(withServices: parsedServiceUUIDs(),
                                   options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        state = .scanning
        startTimer()
        notifyUpdate()
    }

    func stopScanning() {
        central?.stopScan()
        timer?.invalidate()
        timer = nil
        state = .idle
        notifyUpdate()
    }

    func toggleConnection(_ id: String) {
        guard let peripheral = peripherals[id] else { return }
        if seen[id]?.isConnected == true {
            central.cancelPeripheralConnection(peripheral)
        } else {
            pendingConnect.insert(id)
            central.connect(peripheral)
        }
    }

    func forget(_ id: String) {
        seen.removeValue(forKey: id)
        peripherals.removeValue(forKey: id)
        rebuild()
        notifyUpdate()
    }

    private func parsedServiceUUIDs() -> [CBUUID]? {
        let raw = serviceUUIDFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.isEmpty { return nil }
        let parts = raw.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        if parts.isEmpty { return nil }
        return parts.map { CBUUID(string: String($0)) }
    }

    private func restartScan() {
        central?.stopScan()
        timer?.invalidate()
        timer = nil
        state = .idle
        startScanning()
    }

    /// 每 3 秒巡检一次：超过 12 秒未再出现的设备判定为「拔出」
    private func startTimer() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            self?.sweep()
        }
    }

    private func sweep() {
        let now = Date()
        var changed = false
        for (id, record) in seen {
            if now.timeIntervalSince(record.lastSeen) > 12 && !record.isConnected {
                seen.removeValue(forKey: id)
                changed = true
                emit(PeripheralEvent(kind: .disappeared, name: record.name, identifier: id,
                                     detail: "12 秒内未再扫描到"))
            }
        }
        if changed { rebuild() }
        notifyUpdate()
    }

    private func matches(_ record: PeripheralRecord) -> Bool {
        let filter = nameFilter.trimmingCharacters(in: .whitespacesAndNewlines)
        if filter.isEmpty { return true }
        return record.name.lowercased().contains(filter.lowercased())
    }

    private func rebuild() {
        records = seen.values.filter { matches($0) }.sorted { lhs, rhs in
            if lhs.isConnected != rhs.isConnected { return lhs.isConnected }
            return lhs.rssi > rhs.rssi
        }
    }

    private func notifyUpdate() {
        onUpdate?()
    }

    private func emit(_ event: PeripheralEvent) {
        onEvent?(event)
        switch event.kind {
        case .appeared, .disappeared, .connected, .disconnected:
            NotificationHelper.post(title: "外设\(event.kind.label)：\(event.name)", body: event.detail)
        default:
            break
        }
    }
}

extension PeripheralMonitor: CBCentralManagerDelegate {

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            statusText = "蓝牙已开启"
            startScanning()
        case .poweredOff:
            statusText = "蓝牙已关闭"
            state = .poweredOff
            stopScanning()
        case .unauthorized:
            statusText = "未授权使用蓝牙"
            state = .unauthorized
        case .unsupported:
            statusText = "本机不支持蓝牙"
            state = .unsupported
        case .resetting:
            statusText = "蓝牙正在重置"
        case .unknown:
            statusText = "蓝牙状态未知"
        default:
            statusText = "蓝牙状态未知"
        }
        notifyUpdate()
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let advertised = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        let name = peripheral.name ?? advertised ?? "未知外设"
        let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID])?.map { $0.uuidString } ?? []
        let manufacturer = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data
        let id = peripheral.identifier.uuidString
        let rssi = RSSI.intValue

        peripherals[id] = peripheral
        let isNew = seen[id] == nil
        var record = seen[id] ?? PeripheralRecord(id: id, name: name, rssi: rssi,
                                                 lastSeen: Date(), isConnected: false,
                                                 serviceUUIDs: services)
        record.name = name
        record.rssi = rssi
        record.lastSeen = Date()
        if !services.isEmpty { record.serviceUUIDs = services }
        if let manufacturer = manufacturer { record.manufacturerData = manufacturer }
        seen[id] = record

        if isNew {
            emit(PeripheralEvent(kind: .appeared, name: name, identifier: id, detail: "RSSI \(rssi)"))
            if autoConnectFirstMatch && matches(record) {
                pendingConnect.insert(id)
            }
        }
        if pendingConnect.contains(id) {
            pendingConnect.remove(id)
            central.connect(peripheral)
        }
        rebuild()
        notifyUpdate()
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        var record = seen[id] ?? PeripheralRecord(id: id, name: peripheral.name ?? "未知外设",
                                                 rssi: 0, lastSeen: Date(),
                                                 isConnected: false, serviceUUIDs: [])
        record.isConnected = true
        seen[id] = record
        // 连上之后把服务与特征全部挖出来，供「服务与特征详情」查看
        peripheral.delegate = self
        peripheral.discoverServices(nil)
        rebuild()
        emit(PeripheralEvent(kind: .connected, name: record.name, identifier: id, detail: "已建立连接"))
        notifyUpdate()
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        let id = peripheral.identifier.uuidString
        if var record = seen[id] {
            record.isConnected = false
            record.lastSeen = Date()
            seen[id] = record
            rebuild()
            emit(PeripheralEvent(kind: .disconnected, name: record.name, identifier: id,
                                 detail: error?.localizedDescription ?? "已断开"))
        }
        notifyUpdate()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        let id = peripheral.identifier.uuidString
        emit(PeripheralEvent(kind: .error, name: peripheral.name ?? "未知外设", identifier: id,
                             detail: "连接失败：\(error?.localizedDescription ?? "未知原因")"))
        notifyUpdate()
    }

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        let list = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        statusText = "已从后台恢复"
        for peripheral in list {
            let id = peripheral.identifier.uuidString
            peripherals[id] = peripheral
            seen[id] = PeripheralRecord(id: id, name: peripheral.name ?? "已恢复外设", rssi: -60,
                                        lastSeen: Date(), isConnected: true, serviceUUIDs: [])
            emit(PeripheralEvent(kind: .connected, name: peripheral.name ?? "已恢复外设",
                                 identifier: id, detail: "后台恢复"))
        }
        rebuild()
        notifyUpdate()
    }
}

extension PeripheralMonitor: CBPeripheralDelegate {

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for svc in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(nil, for: svc)
        }
        updateServices(peripheral)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                    error: Error?) {
        updateServices(peripheral)
    }

    private func updateServices(_ peripheral: CBPeripheral) {
        var list: [PeripheralService] = []
        for svc in peripheral.services ?? [] {
            var chars: [PeripheralCharacteristic] = []
            for ch in svc.characteristics ?? [] {
                chars.append(PeripheralCharacteristic(uuid: ch.uuid.uuidString,
                                                      properties: describe(ch.properties),
                                                      valueHex: (ch.value ?? Data()).hexString))
            }
            list.append(PeripheralService(uuid: svc.uuid.uuidString, characteristics: chars))
        }
        let id = peripheral.identifier.uuidString
        guard var record = seen[id] else { return }
        record.services = list
        seen[id] = record
        rebuild()
        notifyUpdate()
    }

    private func describe(_ props: CBCharacteristicProperties) -> String {
        var parts: [String] = []
        if props.contains(.read) { parts.append("读") }
        if props.contains(.write) { parts.append("写") }
        if props.contains(.writeWithoutResponse) { parts.append("写(无响应)") }
        if props.contains(.notify) { parts.append("通知") }
        if props.contains(.indicate) { parts.append("指示") }
        if props.contains(.broadcast) { parts.append("广播") }
        if props.contains(.authenticatedSignedWrites) { parts.append("签名写") }
        return parts.isEmpty ? "-" : parts.joined(separator: "/")
    }
}
