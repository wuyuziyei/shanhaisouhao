import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var host: WebHostController?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        CrashCatcher.install()
        DiagLog.append("App 进程启动")
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.backgroundColor = UIColor(red: 0.043, green: 0.043, blue: 0.059, alpha: 1)
        if let report = CrashCatcher.takePendingReport() {
            window.rootViewController = CrashReportViewController(text: report)
        } else {
            let host = WebHostController()
            self.host = host
            window.rootViewController = host
        }
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    func applicationWillTerminate(_ application: UIApplication) {
        NotificationCenter.default.post(name: Notification.Name("shydt.willTerminate"), object: nil)
    }
}
