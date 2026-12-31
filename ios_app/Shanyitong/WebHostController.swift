import UIKit
import WebKit

/// 主界面：WKWebView 宿主 + 本地服务 + 各类原生能力
final class WebHostController: UIViewController, WKNavigationDelegate, WKUIDelegate, BridgeDelegate {
    private(set) var webView: WKWebView!
    private let store = LocalStore(dir: appDataDirectory())
    private let http = HTTPClient()
    private var server: LocalServer!
    private var banner: ProgressBanner?
    private var qrController: QrLoginController?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.043, green: 0.043, blue: 0.059, alpha: 1)

        let bridge = ScriptBridge(delegate: self, role: "main")
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.websiteDataStore = .default()
        config.userContentController = WKUserContentController()
        config.userContentController.add(bridge, name: "shyDT")
        if let script = BridgeScript.load(role: "main") {
            config.userContentController.addUserScript(WKUserScript(source: script,
                                                                     injectionTime: .atDocumentStart,
                                                                     forMainFrameOnly: false))
        }

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.customUserAgent = AppInfo.mobileUA + AppInfo.uaSuffix
        webView.scrollView.bounces = true
        webView.backgroundColor = UIColor(red: 0.043, green: 0.043, blue: 0.059, alpha: 1)
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])

        NotificationCenter.default.addObserver(self, selector: #selector(notifyStart(_:)),
                                               name: Notification.Name("shydt.notify.start"), object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(notifyUpdate(_:)),
                                               name: Notification.Name("shydt.notify.update"), object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(notifyStop),
                                               name: Notification.Name("shydt.notify.stop"), object: nil)

        startServer()
    }

    private func startServer() {
        let root = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true)
            ?? Bundle.main.bundleURL
        let server = LocalServer(root: root, store: store, http: http)
        self.server = server
        server.start { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                switch result {
                case .success(let port):
                    DiagLog.append("本地服务已启动，端口 \(port)，开始加载 index.html")
                    guard let url = URL(string: "http://127.0.0.1:\(port)/index.html") else {
                        self.showFatal("本地地址构造失败")
                        return
                    }
                    var request = URLRequest(url: url)
                    request.cachePolicy = .reloadIgnoringLocalCacheData
                    self.webView.load(request)
                case .failure(let error):
                    self.showFatal("本地服务启动失败：\(error.localizedDescription)")
                }
            }
        }
    }

    private func showFatal(_ message: String) {
        let alert = UIAlertController(title: "启动失败", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "退出", style: .default) { _ in exit(0) })
        present(alert, animated: true)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let s = url.absoluteString
        if s.hasPrefix("http://127.0.0.1") || s.hasPrefix("http://localhost") {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" {
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        openInDetailBrowser(url)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DiagLog.append("首屏加载完成")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        DiagLog.append("首屏加载失败：\(error.localizedDescription)")
        NSLog("[shydt] provisional load failed: %@", String(describing: error))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        DiagLog.append("页面加载失败：\(error.localizedDescription)")
        NSLog("[shydt] load failed: %@", String(describing: error))
    }

    // MARK: - WKUIDelegate

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard presentedViewController == nil else { completionHandler(); return }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard presentedViewController == nil else { completionHandler(false); return }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        guard presentedViewController == nil else { completionHandler(nil); return }
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in field.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            openInDetailBrowser(url)
        }
        return nil
    }

    // MARK: - BridgeDelegate

    func bridgeCallJS(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func bridgeToast(_ text: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.webView.evaluateJavaScript("window.toast && toast(\(jsLiteral(text)));") { _, _ in }
            self.showNativeToast(text)
        }
    }

    func bridgeOpenLogin(_ url: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let controller = QrLoginController()
            controller.onResult = { [weak self] json in
                self?.deliverLoginResult(json)
            }
            controller.onCancel = { [weak self] in
                self?.bridgeCallJS("window.setQQLoginStatus && setQQLoginStatus('已取消登录');")
            }
            self.qrController = controller
            let nav = UINavigationController(rootViewController: controller)
            nav.modalPresentationStyle = .fullScreen
            self.present(nav, animated: true)
        }
    }

    func bridgeQRReady(dataUrl: String, pollUrl: String) { qrController?.bridgeQRReady(dataUrl: dataUrl, pollUrl: pollUrl) }
    func bridgeQRError(_ message: String) { qrController?.bridgeQRError(message) }
    func bridgeQRRefresh() { qrController?.bridgeQRRefresh() }
    func bridgeQRSave() { qrController?.bridgeQRSave() }
    func bridgeQRClose() { qrController?.bridgeQRClose() }

    func bridgeLoginResult(_ json: String) {
        deliverLoginResult(json)
    }

    /// 设置页「导出日志」：把前端信息 + 原生运行日志 + 崩溃现场 + 设备信息
    /// 写成文本文件，再弹系统分享面板，用户可存到「文件」或直接发送。
    func bridgeExportLog(_ text: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            var body = text
            body += "\n\n==== 原生运行日志 ====\n" + DiagLog.tail(150)
            let crash = DiagLog.crashTail()
            if !crash.isEmpty { body += "\n\n==== 崩溃现场 ====\n" + crash }
            body += "\n\n==== 设备信息 ====\n"
            body += "系统: \(UIDevice.current.systemName) \(UIDevice.current.systemVersion)\n"
            body += "机型: \(UIDevice.current.model)\n"
            body += "App: \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?")\n"
            body += "Bundle: \(Bundle.main.bundleIdentifier ?? "?")\n"
            let stamp = DateFormatter()
            stamp.dateFormat = "yyyyMMdd-HHmmss"
            stamp.locale = Locale(identifier: "en_US_POSIX")
            let name = "shanyitong-log-\(stamp.string(from: Date())).txt"
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let url = docs.appendingPathComponent(name)
            do {
                try body.write(to: url, atomically: true, encoding: .utf8)
            } catch {
                self.bridgeToast("日志写入失败：\(error.localizedDescription)")
                self.bridgeCallJS("window.__shydtExportLogFail && __shydtExportLogFail()")
                return
            }
            let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            if let pop = vc.popoverPresentationController {
                pop.sourceView = self.webView
                pop.sourceRect = CGRect(x: self.webView.bounds.midX, y: max(self.webView.bounds.maxY - 60, 1), width: 1, height: 1)
            }
            self.present(vc, animated: true) { [weak self] in
                self?.bridgeToast("日志已生成：\(name)")
            }
            self.bridgeCallJS("window.__shydtExportLogDone && __shydtExportLogDone(\(jsLiteral(name)))")
        }
    }

    func bridgeOpenExternal(_ url: String) {
        guard let u = URL(string: url) else { return }
        DispatchQueue.main.async { [weak self] in self?.openInDetailBrowser(u) }
    }

    func bridgeOpenDetail(url: String, openid: String, token: String, appid: String, acctype: String) {
        let domain = ".xinyue.qq.com"
        var cookies: [HTTPCookie] = []
        if !openid.isEmpty && !token.isEmpty {
            let pairs: [(String, String)] = [
                ("openid", openid),
                ("access_token", token),
                ("appid", appid.isEmpty ? AppInfo.qqAppId : appid),
                ("acctype", acctype.isEmpty ? "qc" : acctype)
            ]
            for (name, value) in pairs {
                if let cookie = HTTPCookie(properties: [
                    .name: name, .value: value, .path: "/", .domain: domain
                ]) {
                    cookies.append(cookie)
                }
            }
        }
        let store = WKWebsiteDataStore.default().httpCookieStore
        for cookie in cookies {
            store.setCookie(cookie) { }
        }
        guard let u = URL(string: url) else { return }
        DispatchQueue.main.async { [weak self] in self?.openInDetailBrowser(u) }
    }

    private func deliverLoginResult(_ raw: String) {
        var body = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let l = body.firstIndex(of: "("), let r = body.lastIndex(of: ")"), l < r {
            body = String(body[body.index(after: l)..<r]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        bridgeCallJS("window.__shydtSetDiag && __shydtSetDiag('登录返回 ' + \(jsLiteral(String(body.prefix(300)))))")
        bridgeCallJS("window.WXS_QQ_LOGIN_RESULT && WXS_QQ_LOGIN_RESULT(\(jsLiteral(body)))")
    }

    // MARK: - 其它

    func openInDetailBrowser(_ url: URL) {
        let browser = DetailBrowserController(url: url)
        let nav = UINavigationController(rootViewController: browser)
        nav.modalPresentationStyle = .fullScreen
        present(nav, animated: true)
    }

    private func showNativeToast(_ text: String) {
        let label = UILabel()
        label.text = text
        label.textColor = .white
        label.font = .systemFont(ofSize: 14, weight: .medium)
        label.backgroundColor = UIColor(white: 0, alpha: 0.78)
        label.textAlignment = .center
        label.numberOfLines = 0
        label.layer.cornerRadius = 10
        label.clipsToBounds = true
        label.alpha = 0
        view.addSubview(label)
        label.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -60),
            label.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 32),
            label.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -32),
            label.heightAnchor.constraint(greaterThanOrEqualToConstant: 38)
        ])
        view.layoutIfNeeded()
        UIView.animate(withDuration: 0.2, animations: { label.alpha = 1 }) { _ in
            UIView.animate(withDuration: 0.25, delay: 1.8, options: [], animations: { label.alpha = 0 }) { _ in
                label.removeFromSuperview()
            }
        }
    }

    @objc private func notifyStart(_ note: Notification) {
        let title = note.userInfo?["title"] as? String ?? "山海一点通"
        let text = note.userInfo?["text"] as? String ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.banner == nil {
                let b = ProgressBanner()
                self.banner = b
                self.view.addSubview(b)
            }
            self.banner?.show(title: title, text: text, progress: 0, maxValue: 0)
        }
    }

    @objc private func notifyUpdate(_ note: Notification) {
        let title = note.userInfo?["title"] as? String ?? "山海一点通"
        let text = note.userInfo?["text"] as? String ?? ""
        let progress = note.userInfo?["progress"] as? Int ?? 0
        let max = note.userInfo?["max"] as? Int ?? 0
        DispatchQueue.main.async { [weak self] in
            self?.banner?.show(title: title, text: text, progress: progress, maxValue: max)
        }
    }

    @objc private func notifyStop() {
        DispatchQueue.main.async { [weak self] in
            self?.banner?.hide()
        }
    }
}
