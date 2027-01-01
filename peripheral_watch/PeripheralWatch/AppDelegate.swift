import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        NotificationHelper.requestAuthorization()
        EventStore.shared.load()

        // BLE 外设监控：发现 / 连接 / 断开 / 拔出
        let monitor = PeripheralMonitor.shared
        monitor.onEvent = { event in
            EventStore.shared.append(event)
        }
        monitor.start()

        // 有线（MFi / ExternalAccessory）外设监控：接入 / 移除
        let accessory = AccessoryMonitor.shared
        accessory.onEvent = { event in
            EventStore.shared.append(event)
        }
        accessory.start()

        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = UIColor.white
        let nav = UINavigationController(rootViewController: MainViewController(style: .insetGrouped))
        window.rootViewController = nav
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}
