import Foundation
import UIKit

enum AppInfo {
    static let versionName = "18.6"
    static let versionCode = 186
    static let defaultBundleId = "com.wb.wxs.shanyitong"
    static let mobileUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    static let desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    static let uaSuffix = " WXSFindAccount/1.0"

    static let localDBFile = "wxs_local_db.json"
    /// v18.1：登录态独立文件（覆盖安装后免重新扫码），对齐安卓 login_state.json
    static let loginStateFile = "login_state.json"
    static let searchCacheFile = "wxs_search_cache.json"
    static let qqAppId = "101478665"
    static let qqRedirectUri = "https://xinyue.qq.com/comm-htdocs/login/qc_redirect.html?parent_domain=https%3A%2F%2Fxinyue.qq.com"
}

/// 输出一个合法的 JS 字符串字面量（含引号）
func jsLiteral(_ s: String) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
          let arr = String(data: data, encoding: .utf8) else { return "\"\"" }
    return String(arr.dropFirst().dropLast())
}

/// URL 百分号解码
func percentDecode(_ s: String) -> String {
    var out = [UInt8]()
    let bytes = Array(s.utf8)
    var i = 0
    while i < bytes.count {
        if bytes[i] == 37, i + 2 < bytes.count, let hi = hexVal(bytes[i+1]), let lo = hexVal(bytes[i+2]) {
            out.append(hi * 16 + lo)
            i += 3
        } else if bytes[i] == 43 {
            out.append(32)
            i += 1
        } else {
            out.append(bytes[i])
            i += 1
        }
    }
    return String(decoding: out, as: UTF8.self)
}

private func hexVal(_ b: UInt8) -> UInt8? {
    switch b {
    case 48...57: return b - 48
    case 97...102: return b - 97 + 10
    case 65...70: return b - 65 + 10
    default: return nil
    }
}

/// 应用私有数据目录（大文件本地库放这里，并排除 iCloud 备份）
func appDataDirectory() -> URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    let dir = base.appendingPathComponent("Shanyitong", isDirectory: true)
    if !FileManager.default.fileExists(atPath: dir.path) {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var mutable = dir
    try? mutable.setResourceValues(values)
    return dir
}
