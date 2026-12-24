import Foundation

enum BridgeScript {
    /// 读取随包发布的 JS 垫片，并注入运行期配置
    static func load(role: String) -> String? {
        guard let path = Bundle.main.path(forResource: "AssetBridge", ofType: "js"),
              let js = try? String(contentsOfFile: path, encoding: .utf8) else { return nil }
        let cfg: [String: Any] = [
            "version": AppInfo.versionName,
            "code": AppInfo.versionCode,
            "role": role
        ]
        let data = (try? JSONSerialization.data(withJSONObject: cfg)) ?? Data("{}".utf8)
        let cfgText = String(data: data, encoding: .utf8) ?? "{}"
        return "window.__SHYDT_CONFIG__ = \(cfgText);\n" + js
    }
}
