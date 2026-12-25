import UIKit
import WebKit

/// QQ 扫码登录：复刻 Android 版的 auth -> pickframe -> grabbing -> wait -> poll -> agree -> exchange 状态机
final class QrLoginController: UIViewController, WKNavigationDelegate, WKUIDelegate, BridgeDelegate {
    var onResult: ((String) -> Void)?
    var onCancel: (() -> Void)?

    private var webView: WKWebView!
    private var stage = "idle"
    private var generation = 0
    private var pendingLoginURL: String?
    private var pollURL: String?
    private var pollTimer: Timer?
    private var frameTimer: Timer?
    private var grabTimer: Timer?
    private var frameAttempt = 0
    private var grabAttempt = 0
    private var qrImage: UIImage?
    private var dismissed = false

    private let qrImageView = UIImageView()
    private let statusLabel = UILabel()
    private let tipLabel = UILabel()
    private let card = UIView()
    /// 账号密码登录模式：把内置的 QQ 登录页显示出来，让用户自己输账号密码
    private var passwordMode = false
    /// 轮询诊断：把最后一次轮询的原始信息直接显示在界面上（手机上读不到日志文件）
    private let diagLabel = UILabel()
    /// 轮询地址为空时（页面里的 pt.plogin 尚未就绪）用 JS 反复探测
    private var pollProbeTimer: Timer?

    private static let grabQRJS = """
    (function(){
      if(window.__wxsQrSent)return;
      function send(){
        if(window.__wxsQrSent)return true;
        var i=document.getElementById('qrlogin_img');
        if(!i||!i.complete||!i.naturalWidth)return false;
        try{
          window.__wxsQrSent=true;
          try{clearInterval(window.__wxsQrTimer);}catch(_e){}
          var c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;
          c.getContext('2d').drawImage(i,0,0);
          var d=c.toDataURL('image/png');
          var poll='';try{poll=pt.plogin.getSubmitUrl('ptqrlogin');}catch(e){}
          try{clearInterval(pt.plogin.qrlogin_clock);clearTimeout(pt.plogin.qrlogin_timeout);pt.plogin.qrlogin_clock=0;pt.plogin.qrlogin_submit=function(){};pt.plogin.set_qrlogin_invalid=function(){};}catch(e){}
          AndroidLogin.qrReady(d,poll);
          return true;
        }catch(e){window.__wxsQrSent=false;try{clearInterval(window.__wxsQrTimer);}catch(_e){}try{AndroidLogin.qrError('二维码获取失败：'+(e.message||e));}catch(_){}return true;}
      }
      if(send())return;
      if(window.__wxsQrTimer)return;
      var n=0;
      window.__wxsQrTimer=setInterval(function(){n++;if(send()||n>70){try{clearInterval(window.__wxsQrTimer);}catch(e){}}},300);
    })()
    """

    private static let agreeJS = """
    (function(){
      if(window.__wxsAgreeStarted)return;window.__wxsAgreeStarted=true;
      var n=0;var t=setInterval(function(){
        n++;
        try{
          if(typeof Q==='object'&&Q&&typeof Q.agree==='function'){clearInterval(t);window.__wxsAgreeCalled=true;Q.agree();return;}
        }catch(e){}
        if(n>40){clearInterval(t);}
      },300);
    })()
    """

    /// QQ 的 ptlogin 接口返回 GBK/GB18030 编码的文本，
    /// 只用 UTF-8 解码会在遇到中文提示时整段失败（表现为永远停在「等待扫码」）。
    static let gb18030: String.Encoding = {
        let cf = CFStringConvertEncodingToNSStringEncoding(0x0630)   // kCFStringEncodingGB_18030_2000
        return String.Encoding(rawValue: UInt(cf))
    }()

    static func decodeServerText(_ data: Data) -> String {
        if let s = String(data: data, encoding: .utf8) { return s }
        if let s = String(data: data, encoding: gb18030) { return s }
        return String(decoding: data, as: UTF8.self)
    }

    /// QQ 登录票据大多挂在 .qq.com 域上（ptsigx / skey / p_uin / p_skey），
    /// 只按 ptlogin2.qq.com 过滤会全部漏掉，check_sig 轮询拿不到票据，
    /// 表现就是二维码出来了却一直停在「等待扫码」。这里与 Android 原版对齐：带上整片 qq.com。
    static func cookieHeader(cookies: [HTTPCookie], host: String) -> String {
        let h = host.lowercased()
        var parts: [String] = []
        var seen = Set<String>()
        for c in cookies {
            var d = c.domain.lowercased()
            while d.hasPrefix(".") { d = String(d.dropFirst()) }
            let isQQ = (d == "qq.com" || d.hasSuffix(".qq.com"))
            let hostMatch = !h.isEmpty && (h == d || h.hasSuffix("." + d))
            guard isQQ || hostMatch else { continue }
            let item = c.name + "=" + c.value
            if seen.contains(item) { continue }
            seen.insert(item)
            parts.append(item)
        }
        return parts.joined(separator: "; ")
    }

    /// 尝试把 QQ 登录页切到「账号密码登录」表单（找不到就交给用户手动点）
    private static let pwdSwitchJS = #"""
    (function(){
      var n = 0;
      var t = setInterval(function(){
        n++;
        var all = document.querySelectorAll('a,button,span,div,label');
        for (var i = 0; i < all.length; i++) {
          var el = all[i];
          var tx = (el.textContent || '').replace(/\s+/g, '');
          if (tx.indexOf('账号密码登录') >= 0 || tx.indexOf('帐号密码登录') >= 0) {
            if (tx.length <= 12) { try { el.click(); clearInterval(t); } catch (e) {} return; }
          }
        }
        if (n > 30) clearInterval(t);
      }, 300);
    })()
    """#

    private static let frameJS = """
    (function(){var f=document.getElementById('ptlogin_iframe');if(f&&f.src)return f.src;
      var a=document.querySelectorAll('iframe');for(var i=0;i<a.length;i++){
        var s=a[i].src||a[i].getAttribute('src')||'';
        if(s.indexOf('ptlogin2.qq.com')>=0||s.indexOf('xlogin')>=0)return s;}
      return '';})()
    """

    // MARK: - UI

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.95, green: 0.96, blue: 0.98, alpha: 1)
        title = "QQ 扫码登录"

        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "取消", style: .plain,
                                                          target: self, action: #selector(cancelTapped))

        qrImageView.contentMode = .scaleAspectFit
        qrImageView.backgroundColor = .white
        qrImageView.layer.cornerRadius = 12
        qrImageView.clipsToBounds = true
        qrImageView.layer.borderWidth = 1
        qrImageView.layer.borderColor = UIColor(white: 0.88, alpha: 1).cgColor

        statusLabel.font = .systemFont(ofSize: 14, weight: .medium)
        statusLabel.textColor = UIColor(white: 0.25, alpha: 1)
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 2
        statusLabel.text = "正在获取二维码…"

        tipLabel.font = .systemFont(ofSize: 12)
        tipLabel.textColor = UIColor(white: 0.5, alpha: 1)
        tipLabel.textAlignment = .center
        tipLabel.numberOfLines = 0
        tipLabel.text = "用手机 QQ 扫一扫；也可以点下方「账号密码登录」"

        diagLabel.font = .systemFont(ofSize: 10)
        diagLabel.textColor = UIColor(white: 0.62, alpha: 1)
        diagLabel.textAlignment = .center
        diagLabel.numberOfLines = 3
        diagLabel.text = ""

        let saveBtn = UIButton(type: .system)
        saveBtn.setTitle("保存到相册", for: .normal)
        saveBtn.setTitleColor(.white, for: .normal)
        saveBtn.backgroundColor = UIColor(red: 0.06, green: 0.47, blue: 0.36, alpha: 1)
        saveBtn.layer.cornerRadius = 10
        saveBtn.addTarget(self, action: #selector(saveTapped), for: .touchUpInside)

        let refreshBtn = UIButton(type: .system)
        refreshBtn.setTitle("刷新", for: .normal)
        refreshBtn.setTitleColor(.white, for: .normal)
        refreshBtn.backgroundColor = UIColor(red: 0.09, green: 0.47, blue: 0.99, alpha: 1)
        refreshBtn.layer.cornerRadius = 10
        refreshBtn.addTarget(self, action: #selector(refreshTapped), for: .touchUpInside)

        let pwdBtn = UIButton(type: .system)
        pwdBtn.setTitle("账号密码登录", for: .normal)
        pwdBtn.setTitleColor(.white, for: .normal)
        pwdBtn.backgroundColor = UIColor(red: 0.20, green: 0.40, blue: 0.85, alpha: 1)
        pwdBtn.layer.cornerRadius = 10
        pwdBtn.addTarget(self, action: #selector(passwordTapped), for: .touchUpInside)

        card.backgroundColor = .white
        card.layer.cornerRadius = 16
        card.layer.shadowColor = UIColor(white: 0, alpha: 0.12).cgColor
        card.layer.shadowOpacity = 1
        card.layer.shadowRadius = 12
        card.layer.shadowOffset = CGSize(width: 0, height: 6)

        let stack = UIStackView(arrangedSubviews: [qrImageView, statusLabel, diagLabel, tipLabel, saveBtn, refreshBtn, pwdBtn])
        stack.axis = .vertical
        stack.spacing = 14
        stack.alignment = .fill
        stack.setCustomSpacing(6, after: statusLabel)
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.addSubview(stack)

        view.addSubview(card)
        card.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            card.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            card.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -20),
            card.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            card.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: card.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -20),
            qrImageView.heightAnchor.constraint(equalToConstant: 230),
            qrImageView.widthAnchor.constraint(equalToConstant: 230),
            saveBtn.heightAnchor.constraint(equalToConstant: 44),
            refreshBtn.heightAnchor.constraint(equalToConstant: 44),
            pwdBtn.heightAnchor.constraint(equalToConstant: 44),
            diagLabel.heightAnchor.constraint(greaterThanOrEqualToConstant: 14)
        ])
        qrImageView.centerXAnchor.constraint(equalTo: stack.centerXAnchor).isActive = true

        // QQ 登录页需要一个真实 WKWebView 运行：放在屏幕外但保持在视图层级里
        let bridge = ScriptBridge(delegate: self, role: "login")
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.userContentController = WKUserContentController()
        config.userContentController.add(bridge, name: "shyDT")
        if let script = BridgeScript.load(role: "login") {
            config.userContentController.addUserScript(WKUserScript(source: script,
                                                                     injectionTime: .atDocumentStart,
                                                                     forMainFrameOnly: false))
        }
        webView = WKWebView(frame: CGRect(x: -2000, y: -2000, width: 390, height: 844), configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.customUserAgent = AppInfo.desktopUA
        view.addSubview(webView)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if pendingLoginURL == nil { start() }
    }

    // MARK: - 流程

    private func start() {
        stopTimers()
        dismissed = false
        qrImage = nil
        qrImageView.image = nil
        pollURL = nil
        stage = "idle"
        setStatus("正在获取二维码…")
        let url = QQAuthUrl.make(state: "wxs\(Int(Date().timeIntervalSince1970 * 1000))")
        pendingLoginURL = url
        generation += 1
        stage = "auth"
        webView.customUserAgent = AppInfo.desktopUA
        // 不要用强制解包：URL 构造失败会直接 fatalError 把 App 打死
        guard let authURL = URL(string: url) else {
            setStatus("授权地址异常，请点刷新重试")
            return
        }
        webView.load(URLRequest(url: authURL))
    }

    private func loadURL(_ urlString: String) {
        guard let url = URL(string: urlString) else { return }
        webView.customUserAgent = AppInfo.desktopUA
        webView.load(URLRequest(url: url))
    }

    private func setStatus(_ text: String) {
        DispatchQueue.main.async { [weak self] in
            self?.statusLabel.text = text
        }
    }

    private func setDiag(_ text: String) {
        DispatchQueue.main.async { [weak self] in
            self?.diagLabel.text = text
        }
    }

    private func stopTimers() {
        pollTimer?.invalidate(); pollTimer = nil
        frameTimer?.invalidate(); frameTimer = nil
        grabTimer?.invalidate(); grabTimer = nil
        pollProbeTimer?.invalidate(); pollProbeTimer = nil
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let s = url.absoluteString
        let lower = s.lowercased()
        if lower.hasPrefix("wtloginmqq:") || lower.hasPrefix("mqq:")
            || lower.hasPrefix("qqconnectlogin:") || lower.hasPrefix("tencentapi:") {
            decisionHandler(.cancel)
            setStatus("请用 QQ 扫描下方二维码登录")
            return
        }
        if lower.hasPrefix("https://graph.qq.com/oauth2.0/login_jump"), let pending = pendingLoginURL {
            decisionHandler(.cancel)
            stage = "agree"
            loadURL(pending)
            return
        }
        if isLoginCallback(s) {
            decisionHandler(.cancel)
            handleCallback(s)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        advanceStage(for: webView.url?.absoluteString ?? "")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        advanceStage(for: webView.url?.absoluteString ?? "")
        if passwordMode {
            // 自动点「账号密码登录」；点不到也没关系，用户可以自己点
            webView.evaluateJavaScript(QrLoginController.pwdSwitchJS, completionHandler: nil)
        }
    }

    private func advanceStage(for url: String) {
        if url.contains("graph.qq.com/oauth2.0/") {
            if stage == "auth" {
                stage = "pickframe"
                startFramePoll()
            } else if stage == "agree" {
                injectAgree()
            }
            return
        }
        if url.contains("ptlogin2.qq.com") && (stage == "xlogin" || stage == "grabbing") {
            stage = "grabbing"
            startGrabPoll()
        }
    }

    private func startFramePoll() {
        frameAttempt = 0
        frameTimer?.invalidate()
        frameTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            self.frameAttempt += 1
            self.webView.evaluateJavaScript(QrLoginController.frameJS) { value, _ in
                var src = (value as? String) ?? ""
                if src.hasPrefix("\"") && src.hasSuffix("\"") && src.count >= 2 {
                    src = String(src.dropFirst().dropLast())
                }
                if src.isEmpty || src == "null" {
                    if self.frameAttempt > 30 {
                        timer.invalidate()
                        self.stage = "grabbing"
                        self.startGrabPoll()
                    }
                    return
                }
                if src.hasPrefix("//") { src = "https:" + src }
                else if src.hasPrefix("http://") { src = "https://" + String(src.dropFirst(7)) }
                guard src.hasPrefix("https://"), src.contains("ptlogin2.qq.com") else {
                    if self.frameAttempt > 30 {
                        timer.invalidate()
                        self.stage = "grabbing"
                        self.startGrabPoll()
                    }
                    return
                }
                timer.invalidate()
                self.stage = "xlogin"
                self.loadURL(src)
            }
        }
    }

    private func startGrabPoll() {
        grabAttempt = 0
        grabTimer?.invalidate()
        grabTimer = Timer.scheduledTimer(withTimeInterval: 0.8, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            self.grabAttempt += 1
            self.webView.evaluateJavaScript(QrLoginController.grabQRJS, completionHandler: nil)
            if self.grabAttempt > 30 {
                timer.invalidate()
                if self.qrImage == nil {
                    self.setStatus("二维码加载超时，请点刷新重试")
                }
            }
        }
    }

    private func injectAgree() {
        webView.evaluateJavaScript(QrLoginController.agreeJS, completionHandler: nil)
    }

    private func isLoginCallback(_ url: String) -> Bool {
        let hasCode = url.contains("code=")
        guard hasCode else { return false }
        return url.contains("milo.qq.com/comm-htdocs/login/")
            || url.contains("xinyue.qq.com/comm-htdocs/login/")
            || url.contains("connect.qq.com")
    }

    private func findParam(_ url: String, _ name: String) -> String? {
        guard let comps = URLComponents(string: url) else { return nil }
        if let v = comps.queryItems?.first(where: { $0.name == name })?.value, !v.isEmpty { return v }
        var decoded = url
        for _ in 0..<3 {
            if let range = decoded.range(of: "[?&#]\(name)=([^&#\\s]+)", options: .regularExpression) {
                let value = String(decoded[range]).dropFirst(name.count + 2)
                return percentDecode(String(value))
            }
            let next = percentDecode(decoded)
            if next == decoded { break }
            decoded = next
        }
        return nil
    }

    private func handleCallback(_ url: String) {
        guard let code = findParam(url, "code"), !code.isEmpty else { return }
        let state = findParam(url, "state") ?? ""
        let appid = findParam(url, "appid") ?? AppInfo.qqAppId
        let redirect = findParam(url, "redirect_uri") ?? AppInfo.qqRedirectUri
        stopPolling()
        exchangeCode(code, state: state, appid: appid, redirect: redirect)
    }

    private func exchangeCode(_ code: String, state: String, appid: String, redirect: String) {
        setStatus("授权成功，正在换取登录态…")
        var api = "https://ams.game.qq.com/ams/userLoginSvr?a=qcCodeToOpenId"
        api += "&qc_code=" + (code.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? code)
        api += "&appid=" + (appid.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? appid)
        api += "&redirect_uri=" + (redirect.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? redirect)
        api += "&state=" + (state.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? state)
        guard let url = URL(string: api) else { return }
        var request = URLRequest(url: url)
        request.timeoutInterval = 15
        request.setValue("https://xinyue.qq.com/", forHTTPHeaderField: "Referer")
        request.setValue(AppInfo.desktopUA, forHTTPHeaderField: "User-Agent")
        URLSession.shared.dataTask(with: request) { [weak self] data, _, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if let error = error {
                    self.setStatus("换取登录态失败：\(error.localizedDescription)")
                    return
                }
                var body = data.map { QrLoginController.decodeServerText($0) } ?? ""
                body = body.trimmingCharacters(in: .whitespacesAndNewlines)
                if let l = body.firstIndex(of: "("), let r = body.lastIndex(of: ")"), l < r {
                    body = String(body[body.index(after: l)..<r]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if body.contains("openid") && body.contains("access_token") {
                    self.finish(with: body)
                } else {
                    self.setStatus("换取登录态失败：" + String(body.prefix(40)))
                    DiagLog.append("QQ 换取登录态返回：\(String(body.prefix(200)))")
                }
            }
        }.resume()
    }

    private func finish(with json: String) {
        guard !dismissed else { return }
        dismissed = true
        stopTimers()
        let handler = onResult
        dismiss(animated: true) { handler?(json) }
    }

    // MARK: - 轮询

    private func startPolling(pollURL: String) {
        stopPolling()
        self.pollURL = pollURL
        pollTimer = Timer.scheduledTimer(withTimeInterval: 2.2, repeats: true) { [weak self] _ in
            self?.pollOnce()
        }
        pollTimer?.fire()
    }

    private func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
    }

    /// 页面的 pt.plogin 偶尔还没准备好，轮询地址会是空串；这里反复探测直到拿到
    private func startPollURLProbe() {
        pollProbeTimer?.invalidate()
        var attempts = 0
        pollProbeTimer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { [weak self] timer in
            guard let self = self else { timer.invalidate(); return }
            attempts += 1
            if self.pollURL != nil { timer.invalidate(); return }
            self.webView.evaluateJavaScript("try{pt.plogin.getSubmitUrl('ptqrlogin')}catch(e){''}") { value, _ in
                var s = (value as? String) ?? ""
                if s.hasPrefix("\"") && s.hasSuffix("\"") && s.count >= 2 {
                    s = String(s.dropFirst().dropLast())
                }
                if s.hasPrefix("https://") {
                    self.pollURL = s
                    self.setDiag("已取得轮询地址")
                    self.startPolling(pollURL: s)
                    timer.invalidate()
                }
            }
            if attempts > 40 { timer.invalidate() }
        }
    }

    private func pollOnce() {
        guard let pollURL = pollURL, let url = URL(string: pollURL) else { return }
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { [weak self] cookies in
            let cookieHeader = QrLoginController.cookieHeader(cookies: cookies, host: url.host ?? "")
            var request = URLRequest(url: url)
            request.timeoutInterval = 8
            request.setValue(AppInfo.desktopUA, forHTTPHeaderField: "User-Agent")
            request.setValue("https://xui.ptlogin2.qq.com/", forHTTPHeaderField: "Referer")
            if !cookieHeader.isEmpty { request.setValue(cookieHeader, forHTTPHeaderField: "Cookie") }
            URLSession.shared.dataTask(with: request) { data, resp, err in
                guard let self = self else { return }
                let httpCode = (resp as? HTTPURLResponse)?.statusCode ?? -1
                if let err = err {
                    DiagLog.append("QQ 轮询失败：\(err.localizedDescription)")
                    self.setDiag("轮询失败：\(err.localizedDescription)")
                    return
                }
                guard let data = data, !data.isEmpty else {
                    DiagLog.append("QQ 轮询无响应体（HTTP \(httpCode)）")
                    self.setDiag("HTTP \(httpCode) 无响应体")
                    return
                }
                let body = QrLoginController.decodeServerText(data)
                DiagLog.append("QQ 轮询返回 \(data.count) 字节：\(String(body.prefix(100)))")
                self.setDiag("HTTP \(httpCode) · \(data.count)B · \(String(body.prefix(40)))")
                self.handlePollBody(body)
            }.resume()
        }
    }

    private func handlePollBody(_ body: String) {
        let pattern = "ptuiCB\\s*\\(\\s*'([^']*)'\\s*,\\s*'([^']*)'\\s*,\\s*'([^']*)'\\s*,\\s*'([^']*)'\\s*,\\s*'([^']*)'"
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: body, range: NSRange(body.startIndex..., in: body)),
              match.numberOfRanges > 3 else {
            DiagLog.append("QQ 轮询未匹配 ptuiCB：\(String(body.prefix(100)))")
            self.setDiag("未匹配：\(String(body.prefix(40)))")
            return
        }
        func group(_ i: Int) -> String {
            guard let r = Range(match.range(at: i), in: body) else { return "" }
            return String(body[r])
        }
        let ret = group(1)
        let jump = group(3)
        DiagLog.append("QQ 轮询 ret=\(ret)")
        self.setDiag("ret=\(ret)")
        if ret == "0" {
            stopPolling()
            if jump.hasPrefix("https://"), jump.contains("qq.com") {
                setStatus("登录成功，正在返回…")
                stage = "agree"
                loadURL(jump)
            } else {
                setStatus("登录失败，点刷新重试")
            }
        } else if ret == "67" {
            setStatus("已扫码，请到 QQ 点击确认")
        } else if ret == "65" {
            stopPolling()
            setStatus("二维码已失效，点刷新重试")
        }
    }

    // MARK: - BridgeDelegate

    func bridgeCallJS(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func bridgeToast(_ text: String) { setStatus(text) }

    func bridgeOpenLogin(_ url: String) { loadURL(url) }

    func bridgeQRReady(dataUrl: String, pollUrl: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let image = QrLoginController.decodeImage(dataURL: dataUrl) {
                self.qrImage = image
                self.qrImageView.image = image
                self.setStatus("等待扫码…")
            } else {
                self.setStatus("二维码解析失败，请点刷新重试")
                return
            }
            if !pollUrl.isEmpty {
                self.startPolling(pollURL: pollUrl)
            } else {
                self.setDiag("未取到轮询地址，正在重试…")
                self.startPollURLProbe()
            }
        }
    }

    func bridgeQRError(_ message: String) {
        setStatus(message.isEmpty ? "获取二维码失败，请重试" : message)
    }

    func bridgeQRRefresh() { refresh() }

    func bridgeQRSave() { saveToAlbum() }

    func bridgeQRClose() { cancel() }

    func bridgeLoginResult(_ json: String) {
        finish(with: json)
    }

    func bridgeOpenExternal(_ url: String) {
        guard let u = URL(string: url) else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let browser = DetailBrowserController(url: u)
            self.present(UINavigationController(rootViewController: browser), animated: true)
        }
    }

    func bridgeOpenDetail(url: String, openid: String, token: String, appid: String, acctype: String) {
        bridgeOpenExternal(url)
    }

    // MARK: - 操作

    @objc private func cancelTapped() {
        if passwordMode {
            leavePasswordMode()
            return
        }
        cancel()
    }

    private func cancel() {
        guard !dismissed else { return }
        dismissed = true
        stopTimers()
        let handler = onCancel
        dismiss(animated: true) { handler?() }
    }

    @objc private func refreshTapped() { refresh() }

    /// 账号密码登录：把屏幕外的 QQ 登录页搬到屏内，交给用户自己输入账号密码
    @objc private func passwordTapped() {
        passwordMode = true
        card.isHidden = true
        webView.frame = view.bounds
        view.bringSubviewToFront(webView)
        setStatus("请在下方完成 QQ 账号密码登录")
        DiagLog.append("进入账号密码登录模式")
        start()
    }

    private func leavePasswordMode() {
        passwordMode = false
        webView.frame = CGRect(x: -2000, y: -2000, width: 390, height: 844)
        card.isHidden = false
        setStatus("正在获取二维码…")
        start()
    }

    private func refresh() {
        stopTimers()
        dismissed = false
        start()
    }

    @objc private func saveTapped() { saveToAlbum() }

    private func saveToAlbum() {
        guard let image = qrImage else {
            setStatus("二维码还没准备好")
            return
        }
        UIImageWriteToSavedPhotosAlbum(image, self, #selector(imageSaved(_:didFinishSavingWithError:contextInfo:)), nil)
    }

    @objc private func imageSaved(_ image: UIImage, didFinishSavingWithError error: Error?, contextInfo: UnsafeRawPointer) {
        if let error = error {
            setStatus("保存失败：\(error.localizedDescription)")
        } else {
            setStatus("已保存到相册，请用 QQ 扫一扫 → 相册选择")
        }
    }

    private static func decodeImage(dataURL: String) -> UIImage? {
        guard let comma = dataURL.firstIndex(of: ",") else { return nil }
        let base64 = String(dataURL[dataURL.index(after: comma)...])
        guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters) else { return nil }
        return UIImage(data: data)
    }
}

/// 生成 QQ 扫码授权地址（与 Android 版 xyQrAuthUrl 一致）
enum QQAuthUrl {
    static let appId = AppInfo.qqAppId
    static let redirectUri = "https://xinyue.qq.com/comm-htdocs/login/qc_redirect.html?parent_domain=https%3A%2F%2Fxinyue.qq.com"

    static func make(state: String) -> String {
        var url = "https://graph.qq.com/oauth2.0/authorize?response_type=code"
        url += "&client_id=" + appId
        url += "&redirect_uri=" + (redirectUri.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? redirectUri)
        url += "&state=" + (state.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? state)
        url += "&scope=get_user_info&display=pc"
        return url
    }
}
