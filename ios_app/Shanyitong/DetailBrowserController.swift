import UIKit
import WebKit

/// 应用内浏览器：打开官方账号详情页（与主 WebView 共享 Cookie，登录态直接可用）
final class DetailBrowserController: UIViewController, WKNavigationDelegate {
    private let initialURL: URL
    private var webView: WKWebView!

    init(url: URL) {
        self.initialURL = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = "详情页"
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "关闭", style: .plain,
                                                          target: self, action: #selector(closeTapped))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "浏览器", style: .plain,
                                                           target: self, action: #selector(safariTapped))

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        webView.load(URLRequest(url: initialURL))
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    @objc private func safariTapped() {
        guard let url = webView.url else { return }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let s = url.absoluteString.lowercased()
        if s.hasPrefix("wtloginmqq:") || s.hasPrefix("mqq:") || s.hasPrefix("qqconnectlogin:") {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}
