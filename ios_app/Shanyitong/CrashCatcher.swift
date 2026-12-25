import Foundation
import UIKit
import Darwin

/// 崩溃自诊断：把「闪退」的现场落盘（启动日志 + 异常 / 致命信号 + 栈地址 + ASLR slide），
/// 下次启动时弹窗显示。目的是把「闪退」变成看得见的原因。
enum CrashCatcher {
    static func install() {
        NSSetUncaughtExceptionHandler { exc in
            let name = exc.name.rawValue
            let reason = exc.reason ?? "(no reason)"
            let stack = exc.callStackSymbols.joined(separator: "\n")
            shydtWriteCrashFile("异常：\(name)\n原因：\(reason)\n\n\(stack)")
            _exit(3)
        }
        signal(SIGABRT, shydtSignalHandler)
        signal(SIGILL, shydtSignalHandler)
        signal(SIGTRAP, shydtSignalHandler)
        signal(SIGSEGV, shydtSignalHandler)
        signal(SIGBUS, shydtSignalHandler)
        signal(SIGFPE, shydtSignalHandler)
    }

    /// 读取并清除上次的崩溃报告；没有则返回 nil
    static func takePendingReport() -> String? {
        let path = shydtCrashPath()
        guard FileManager.default.fileExists(atPath: path) else { return nil }
        let text = (try? String(contentsOfFile: path, encoding: .utf8)) ?? ""
        try? FileManager.default.removeItem(atPath: path)
        return text.isEmpty ? nil : text
    }
}

/// 运行期诊断日志：App 内所有关键节点都往 Documents 里追加一行，
/// 崩溃时一起带出来，用来判断「崩之前走到哪一步」。
enum DiagLog {
    static func append(_ line: String) {
        let data = Array((line + "\n").utf8)
        let cpath = Array(shydtLogPath().utf8CString)
        let fd = open(cpath, O_WRONLY | O_CREAT | O_APPEND, 0o644)
        if fd < 0 { return }
        _ = data.withUnsafeBytes { raw -> Int in
            guard let base = raw.baseAddress else { return 0 }
            return write(fd, base, raw.count)
        }
        close(fd)
    }

    static func tail(_ maxLines: Int = 60) -> String {
        guard let text = try? String(contentsOfFile: shydtLogPath(), encoding: .utf8) else { return "" }
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let cut = lines.count > maxLines ? lines.suffix(maxLines) : lines[0...]
        return cut.joined(separator: "\n")
    }
}

private func shydtDocDir() -> String {
    return FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].path
}

private func shydtCrashPath() -> String {
    return shydtDocDir() + "/shydt_last_crash.txt"
}

private func shydtLogPath() -> String {
    return shydtDocDir() + "/shydt_diag.log"
}

private func shydtWriteCrashFile(_ text: String) {
    let full = "=== 启动日志（尾部）===\n" + DiagLog.tail() + "\n\n=== 崩溃现场 ===\n" + text
    let data = Array(full.utf8)
    let cpath = Array(shydtCrashPath().utf8CString)
    let fd = open(cpath, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    if fd < 0 { return }
    _ = data.withUnsafeBytes { raw -> Int in
        guard let base = raw.baseAddress else { return 0 }
        return write(fd, base, raw.count)
    }
    close(fd)
}

/// 取主可执行文件的加载基址（PC 侧用 base 还原符号地址）
private var shydtAnchorByte: UInt8 = 0

private func shydtImageBase() -> UInt64 {
    var info = Dl_info()
    let anchor = withUnsafePointer(to: &shydtAnchorByte) { UnsafeRawPointer($0) }
    if dladdr(anchor, &info) != 0, let base = info.dli_fbase {
        // 指针 -> UInt -> UInt64：UInt64(bitPattern:) 收的是 Int64，不是指针
        return UInt64(UInt(bitPattern: base))
    }
    return 0
}

private func shydtSignalHandler(_ sig: Int32) {
    var frames = [UnsafeMutableRawPointer?](repeating: nil, count: 96)
    let count = backtrace(&frames, Int32(frames.count))
    var text = "致命信号：\(sig)\n"
    text += String(format: "base=0x%llx\n", shydtImageBase())
    for i in 0..<Int(count) {
        text += String(format: "#%d 0x%llx\n", i, UInt(bitPattern: frames[i]))
    }
    shydtWriteCrashFile(text)
    _exit(3)
}

/// 崩溃报告页：只显示文本，方便直接截图回传给 PC 侧做符号化
final class CrashReportViewController: UIViewController {
    private let text: String

    init(text: String) {
        self.text = text
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        return nil
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(white: 0.06, alpha: 1)

        let tv = UITextView()
        tv.text = text
        tv.font = UIFont(name: "Menlo", size: 11) ?? UIFont.systemFont(ofSize: 11)
        tv.textColor = UIColor.white
        tv.backgroundColor = UIColor.clear
        tv.isEditable = false
        tv.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(tv)

        let btn = UIButton(type: .system)
        btn.setTitle("清除并退出（退出后重新打开 App 即可）", for: .normal)
        btn.setTitleColor(UIColor.white, for: .normal)
        btn.backgroundColor = UIColor(red: 0.8, green: 0.22, blue: 0.22, alpha: 1)
        btn.layer.cornerRadius = 8
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.addTarget(self, action: #selector(clearAndExit), for: .touchUpInside)
        view.addSubview(btn)

        NSLayoutConstraint.activate([
            tv.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            tv.bottomAnchor.constraint(equalTo: btn.topAnchor, constant: -8),
            tv.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
            tv.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -8),
            btn.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            btn.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            btn.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            btn.heightAnchor.constraint(equalToConstant: 46)
        ])
    }

    @objc private func clearAndExit() {
        exit(0)
    }
}
