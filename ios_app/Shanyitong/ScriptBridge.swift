import UIKit
import WebKit

protocol BridgeDelegate: AnyObject {
    func bridgeCallJS(_ js: String)
    func bridgeToast(_ text: String)
    func bridgeOpenLogin(_ url: String)
    func bridgeQRReady(dataUrl: String, pollUrl: String)
    func bridgeQRError(_ message: String)
    func bridgeQRRefresh()
    func bridgeQRSave()
    func bridgeQRClose()
    func bridgeLoginResult(_ json: String)
    func bridgeOpenExternal(_ url: String)
    func bridgeOpenDetail(url: String, openid: String, token: String, appid: String, acctype: String)
}

/// 把前端的 AndroidUpdate / AndroidNotify / AndroidMD5 / AndroidLogin 桥接到原生实现
final class ScriptBridge: NSObject, WKScriptMessageHandler {
    weak var delegate: BridgeDelegate?
    private let role: String
    private static let shared = HTTPClient()

    init(delegate: BridgeDelegate, role: String) {
        self.delegate = delegate
        self.role = role
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
        let args = body["args"] as? [Any] ?? []
        // args 可能比预期少（前端调用参数个数不一致），直接下标会 Index out of range 直接崩
        func str(_ i: Int) -> String {
            guard i >= 0, i < args.count else { return "" }
            return (args[i] as? String) ?? ""
        }
        func num(_ i: Int) -> Int {
            guard i >= 0, i < args.count else { return 0 }
            return (args[i] as? Int) ?? (args[i] as? Double).map { Int($0) } ?? 0
        }

        switch op {
        case "checkUpdate":
            checkUpdate(str(0))
        case "fetchNotice":
            fetchNotice(str(0))
        case "fetchControl":
            fetchControl(str(0))
        case "fetchCloudData":
            fetchCloudData(str(0))
        case "downloadUpdate":
            downloadUpdate(url: str(0), md5: str(1))
        case "copyText":
            copyText(str(0))
        case "openExternal":
            delegate?.bridgeOpenExternal(str(0))
        case "openDetailWithLogin":
            delegate?.bridgeOpenDetail(url: str(0), openid: str(1), token: str(2), appid: str(3), acctype: str(4))
        case "exitApp":
            delegate?.bridgeToast("iOS 不支持主动退出应用，请直接关闭 App")
        case "appVersion":
            break
        case "openLogin":
            delegate?.bridgeOpenLogin(str(0))
        case "qrReady":
            delegate?.bridgeQRReady(dataUrl: str(0), pollUrl: str(1))
        case "qrError":
            delegate?.bridgeQRError(str(0))
        case "refreshQr":
            delegate?.bridgeQRRefresh()
        case "saveQr":
            delegate?.bridgeQRSave()
        case "closeLogin":
            delegate?.bridgeQRClose()
        case "loginResult":
            delegate?.bridgeLoginResult(str(0))
        case "notify.start":
            NotificationCenter.default.post(name: Notification.Name("shydt.notify.start"),
                                            object: nil,
                                            userInfo: ["title": str(0), "text": str(1)])
        case "notify.update":
            NotificationCenter.default.post(name: Notification.Name("shydt.notify.update"),
                                            object: nil,
                                            userInfo: ["title": str(0), "text": str(1),
                                                       "progress": num(2), "max": num(3)])
        case "notify.stop":
            NotificationCenter.default.post(name: Notification.Name("shydt.notify.stop"), object: nil)
        default:
            break
        }
    }

    // MARK: - 云更新

    private func checkUpdate(_ url: String) {
        guard !url.isEmpty else {
            failUpdate("更新源地址为空")
            return
        }
        ScriptBridge.shared.get(url, timeout: 12) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let r):
                guard r.status >= 200, r.status < 300 else {
                    self.failUpdate("HTTP \(r.status)")
                    return
                }
                let body = self.rewriteManifest(r.text)
                self.delegate?.bridgeCallJS("window.WXS_MANIFEST && WXS_MANIFEST(\(jsLiteral(body)))")
            case .failure(let e):
                self.failUpdate(e.localizedDescription)
            }
        }
    }

    /// iOS 端适配：APK 安装包在 iOS 上无效，优先下发 iosUrl；没有就撤掉 apkUrl，避免强更把 App 卡死
    private func rewriteManifest(_ text: String) -> String {
        guard var obj = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else {
            return text
        }
        if let iosUrl = obj["iosUrl"] as? String, !iosUrl.isEmpty {
            obj["apkUrl"] = iosUrl
        } else if let apk = obj["apkUrl"] as? String, apk.lowercased().hasSuffix(".apk") {
            obj.removeValue(forKey: "apkUrl")
        }
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let out = String(data: data, encoding: .utf8) else { return text }
        return out
    }

    private func failUpdate(_ message: String) {
        delegate?.bridgeCallJS("window.WXS_UPDATE_FAIL && WXS_UPDATE_FAIL(\(jsLiteral(message)))")
    }

    private func downloadUpdate(url: String, md5: String) {
        delegate?.bridgeCallJS("window.WXS_UPDATE_PROGRESS && WXS_UPDATE_PROGRESS(10)")
        if url.lowercased().hasSuffix(".plist") {
            let encoded = url.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? url
            if let u = URL(string: "itms-services://?action=download-manifest&url=\(encoded)") {
                UIApplication.shared.open(u, options: [:], completionHandler: nil)
            }
        } else if let u = URL(string: url) {
            UIApplication.shared.open(u, options: [:], completionHandler: nil)
        }
        delegate?.bridgeCallJS("window.WXS_UPDATE_PROGRESS && WXS_UPDATE_PROGRESS(100)")
        delegate?.bridgeToast("iOS 版请在浏览器 / TestFlight 中完成更新安装")
    }

    // MARK: - 云公告 / 远程开关 / 云端数据包

    private func fetchNotice(_ url: String) {
        ScriptBridge.shared.get(url, timeout: 12) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let r):
                self.delegate?.bridgeCallJS("window.WXS_NOTICE && WXS_NOTICE(\(jsLiteral(r.text)))")
            case .failure(let e):
                self.delegate?.bridgeCallJS("window.WXS_NOTICE_FAIL && WXS_NOTICE_FAIL(\(jsLiteral(e.localizedDescription)))")
            }
        }
    }

    private func fetchControl(_ url: String) {
        ScriptBridge.shared.get(url, timeout: 10) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let r):
                self.delegate?.bridgeCallJS("window.WXS_CONTROL && WXS_CONTROL(\(jsLiteral(r.text)))")
            case .failure(let e):
                self.delegate?.bridgeCallJS("window.WXS_CONTROL_FAIL && WXS_CONTROL_FAIL(\(jsLiteral(e.localizedDescription)))")
            }
        }
    }

    private func fetchCloudData(_ url: String) {
        ScriptBridge.shared.get(url, timeout: 60) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let r):
                let body = r.text
                let units = Array(body.utf16)
                let total = units.count
                let maxUnits = 200 * 1024
                var bounds: [(Int, Int)] = []
                var loc = 0
                while loc < total {
                    var end = min(total, loc + maxUnits)
                    if end < total {
                        let unit = units[end - 1]
                        if unit >= 0xDC00 && unit <= 0xDFFF { end -= 1 }
                    }
                    if end <= loc { end = min(total, loc + maxUnits) }
                    bounds.append((loc, end))
                    loc = end
                }
                let chunkCount = bounds.count
                for (i, b) in bounds.enumerated() {
                    let part = String(decoding: units[b.0..<b.1], as: UTF16.self)
                    self.delegate?.bridgeCallJS("window.WXS_CLOUD_CHUNK && WXS_CLOUD_CHUNK(\(i),\(chunkCount),\(jsLiteral(part)))")
                }
            case .failure(let e):
                self.delegate?.bridgeCallJS("window.WXS_CLOUD_FAIL && WXS_CLOUD_FAIL(\(jsLiteral(e.localizedDescription)))")
            }
        }
    }

    // MARK: - 杂项

    private func copyText(_ text: String) {
        UIPasteboard.general.string = text
        delegate?.bridgeToast("已复制到剪贴板")
    }
}
