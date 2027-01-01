import Foundation
import ExternalAccessory

/// MFi / 有线外设接入监控。
/// 只监听接入与断开事件；若要打开会话，需在 Info.plist 声明 UISupportedExternalAccessoryProtocols。
final class AccessoryMonitor: NSObject {

    static let shared = AccessoryMonitor()

    struct AccessoryInfo {
        let connectionID: Int
        let name: String
        let manufacturer: String
        let modelNumber: String
        let serialNumber: String
        let protocols: [String]

        var detailText: String {
            let parts = [manufacturer, modelNumber, serialNumber].filter { !$0.isEmpty }
            return parts.joined(separator: " / ")
        }
    }

    private(set) var accessories: [AccessoryInfo] = []
    var onUpdate: (() -> Void)?
    var onEvent: ((PeripheralEvent) -> Void)?
    private var observers: [NSObjectProtocol] = []

    private override init() { super.init() }

    func start() {
        if observers.isEmpty {
            EAAccessoryManager.shared().registerForLocalNotifications()
            let center = NotificationCenter.default
            observers.append(center.addObserver(forName: .EAAccessoryDidConnect, object: nil, queue: .main) { [weak self] note in
                guard let accessory = note.userInfo?[EAAccessoryKey] as? EAAccessory else { return }
                self?.handle(accessory, kind: .accessoryConnected)
            })
            observers.append(center.addObserver(forName: .EAAccessoryDidDisconnect, object: nil, queue: .main) { [weak self] note in
                guard let accessory = note.userInfo?[EAAccessoryKey] as? EAAccessory else { return }
                self?.handle(accessory, kind: .accessoryDisconnected)
            })
        }
        refresh()
    }

    func refresh() {
        accessories = EAAccessoryManager.shared().connectedAccessories.map {
            AccessoryInfo(connectionID: $0.connectionID,
                          name: $0.name,
                          manufacturer: $0.manufacturer,
                          modelNumber: $0.modelNumber,
                          serialNumber: $0.serialNumber,
                          protocols: $0.protocolStrings)
        }
        onUpdate?()
    }

    private func handle(_ accessory: EAAccessory, kind: PeripheralEvent.Kind) {
        refresh()
        let detail = [accessory.manufacturer, accessory.modelNumber, accessory.serialNumber]
            .filter { !$0.isEmpty }.joined(separator: " / ")
        let event = PeripheralEvent(kind: kind, name: accessory.name,
                                    identifier: String(accessory.connectionID), detail: detail)
        onEvent?(event)
        NotificationHelper.post(title: "外设\(kind.label)：\(accessory.name)", body: detail)
    }
}
