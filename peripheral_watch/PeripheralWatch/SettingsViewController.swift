import UIKit

/// 过滤与设置：名称过滤 / 服务 UUID 过滤 / 自动连接
final class SettingsViewController: UITableViewController {

    private enum Row: Int, CaseIterable {
        case nameFilter
        case serviceFilter
        case autoConnect
        case clearLog
        case about
    }

    private let monitor = PeripheralMonitor.shared
    private let store = EventStore.shared

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "过滤与设置"
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 52
    }

    private func row(_ index: Int) -> Row {
        return Row(rawValue: index) ?? .nameFilter
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        return Row.allCases.count
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        switch row(indexPath.row) {
        case .nameFilter:
            cell.textLabel?.text = "名称过滤"
            cell.detailTextLabel?.text = monitor.nameFilter.isEmpty ? "不过滤" : monitor.nameFilter
            cell.accessoryType = .disclosureIndicator
        case .serviceFilter:
            cell.textLabel?.text = "服务 UUID 过滤"
            cell.detailTextLabel?.text = monitor.serviceUUIDFilter.isEmpty ? "扫描全部服务" : monitor.serviceUUIDFilter
            cell.accessoryType = .disclosureIndicator
        case .autoConnect:
            cell.textLabel?.text = "自动连接首个匹配设备"
            cell.detailTextLabel?.text = "扫描到符合条件的设备后自动发起连接"
            let toggle = UISwitch()
            toggle.isOn = monitor.autoConnectFirstMatch
            toggle.addTarget(self, action: #selector(autoConnectChanged(_:)), for: .valueChanged)
            cell.accessoryView = toggle
        case .clearLog:
            cell.textLabel?.text = "清空事件日志"
            cell.detailTextLabel?.text = "当前 \(store.events.count) 条记录"
        case .about:
            cell.textLabel?.text = "使用说明与限制"
            cell.detailTextLabel?.text = "能测什么、测不到什么"
            cell.accessoryType = .disclosureIndicator
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch row(indexPath.row) {
        case .nameFilter:
            prompt(title: "名称过滤",
                   message: "只显示名称包含关键字的 BLE 外设，留空表示不过滤。",
                   current: monitor.nameFilter) { [weak self] value in
                self?.monitor.nameFilter = value
                self?.tableView.reloadData()
            }
        case .serviceFilter:
            prompt(title: "服务 UUID 过滤",
                   message: "只扫描指定的服务 UUID，多个用英文逗号分隔，例如 181A。留空表示扫描全部。",
                   current: monitor.serviceUUIDFilter) { [weak self] value in
                self?.monitor.serviceUUIDFilter = value
                self?.tableView.reloadData()
            }
        case .autoConnect:
            break
        case .clearLog:
            confirmClear()
        case .about:
            presentAbout()
        }
    }

    @objc private func autoConnectChanged(_ sender: UISwitch) {
        monitor.autoConnectFirstMatch = sender.isOn
    }

    private func prompt(title: String, message: String, current: String, onSave: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addTextField { field in
            field.placeholder = "留空表示不过滤"
            field.text = current
            field.clearButtonMode = .whileEditing
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel, handler: nil))
        alert.addAction(UIAlertAction(title: "保存", style: .default) { _ in
            let value = (alert.textFields?.first?.text ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            onSave(value)
        })
        present(alert, animated: true, completion: nil)
    }

    private func confirmClear() {
        let alert = UIAlertController(title: "清空日志",
                                      message: "将删除全部 \(store.events.count) 条事件记录，无法恢复。",
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel, handler: nil))
        alert.addAction(UIAlertAction(title: "清空", style: .destructive) { [weak self] _ in
            EventStore.shared.clear()
            self?.tableView.reloadData()
        })
        present(alert, animated: true, completion: nil)
    }

    private func presentAbout() {
        let message = """
        BLE 外设：扫描、列表、插入 / 拔出事件、连接 / 断开。
        有线外设：只覆盖 MFi / ExternalAccessory 配件的接入与移除，普通 USB 设备系统不会通知 App。
        iOS 未开放经典蓝牙 SPP，串口透传类设备无法被直接感知。
        外设被其它设备独占时可能不广播，会漏报。
        """
        let alert = UIAlertController(title: "使用说明与限制", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
        present(alert, animated: true, completion: nil)
    }
}
