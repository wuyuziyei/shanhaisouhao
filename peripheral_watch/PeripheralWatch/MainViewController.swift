import UIKit

/// 主界面：状态 + 有线外设 + BLE 外设 + 工具入口
final class MainViewController: UITableViewController {

    private enum Section: Int, CaseIterable {
        case status
        case accessory
        case bluetooth
        case tools
    }

    private let monitor = PeripheralMonitor.shared
    private let accessoryMonitor = AccessoryMonitor.shared
    private let store = EventStore.shared

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "外设哨兵"
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "扫描",
                                                            style: .plain,
                                                            target: self,
                                                            action: #selector(toggleScan))
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 56
        monitor.onUpdate = { [weak self] in
            self?.refresh()
        }
        accessoryMonitor.onUpdate = { [weak self] in
            self?.refresh()
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refresh()
    }

    private func refresh() {
        tableView.reloadData()
        navigationItem.rightBarButtonItem?.title = (monitor.state == .scanning) ? "停止" : "扫描"
    }

    private func section(_ index: Int) -> Section {
        return Section(rawValue: index) ?? .status
    }

    @objc private func toggleScan() {
        if monitor.state == .scanning {
            monitor.stopScanning()
        } else {
            monitor.startScanning()
        }
        refresh()
    }

    // MARK: - 表格

    override func numberOfSections(in tableView: UITableView) -> Int {
        return Section.allCases.count
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch self.section(section) {
        case .status:
            return 2
        case .accessory:
            return max(accessoryMonitor.accessories.count, 1)
        case .bluetooth:
            return max(monitor.records.count, 1)
        case .tools:
            return 3
        }
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        // 每次新建 .subtitle 样式的 cell：dequeue 出来的 cell 默认没有 detailTextLabel
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        switch section(indexPath.section) {
        case .status:
            if indexPath.row == 0 {
                cell.textLabel?.text = "蓝牙状态"
                cell.detailTextLabel?.text = monitor.statusText
            } else {
                cell.textLabel?.text = "扫描状态"
                cell.detailTextLabel?.text = monitor.state.text
            }
            cell.selectionStyle = .none
        case .accessory:
            let list = accessoryMonitor.accessories
            if list.isEmpty {
                cell.textLabel?.text = "暂无已接入的有线外设"
                cell.detailTextLabel?.text = "MFi 外设接入时会出现在这里"
                cell.selectionStyle = .none
            } else {
                let item = list[indexPath.row]
                cell.textLabel?.text = item.name
                var parts: [String] = []
                if !item.detailText.isEmpty { parts.append(item.detailText) }
                if !item.protocols.isEmpty { parts.append(item.protocols.joined(separator: ",")) }
                cell.detailTextLabel?.text = parts.joined(separator: " · ")
            }
        case .bluetooth:
            let list = monitor.records
            if list.isEmpty {
                cell.textLabel?.text = "未扫描到 BLE 外设"
                cell.detailTextLabel?.text = "点右上角「扫描」开始扫描"
                cell.selectionStyle = .none
            } else {
                let item = list[indexPath.row]
                cell.textLabel?.text = item.name
                var parts: [String] = []
                parts.append("RSSI \(item.rssi) · \(item.rssiDescription)")
                parts.append(item.ageText)
                if item.isConnected { parts.append("已连接") }
                if !item.serviceUUIDs.isEmpty {
                    parts.append(item.serviceUUIDs.joined(separator: ","))
                }
                if !item.manufacturerHex.isEmpty {
                    parts.append("厂商:" + item.manufacturerHex)
                }
                cell.detailTextLabel?.text = parts.joined(separator: " · ")
                cell.accessoryType = item.isConnected ? .checkmark : .none
            }
        case .tools:
            switch indexPath.row {
            case 0:
                cell.textLabel?.text = "事件日志"
                cell.detailTextLabel?.text = "\(store.events.count) 条记录"
                cell.accessoryType = .disclosureIndicator
            case 1:
                cell.textLabel?.text = "过滤与设置"
                cell.detailTextLabel?.text = "名称 / 服务 UUID / 自动连接"
                cell.accessoryType = .disclosureIndicator
            default:
                cell.textLabel?.text = "使用说明与限制"
                cell.detailTextLabel?.text = nil
                cell.accessoryType = .disclosureIndicator
            }
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch section(indexPath.section) {
        case .status:
            break
        case .accessory:
            let list = accessoryMonitor.accessories
            guard list.isEmpty == false else { return }
            showAccessoryDetail(list[indexPath.row])
        case .bluetooth:
            let list = monitor.records
            guard list.isEmpty == false else { return }
            showActions(for: list[indexPath.row])
        case .tools:
            switch indexPath.row {
            case 0:
                navigationController?.pushViewController(EventLogViewController(style: .insetGrouped), animated: true)
            case 1:
                navigationController?.pushViewController(SettingsViewController(style: .insetGrouped), animated: true)
            default:
                presentAbout()
            }
        }
    }

    // MARK: - 交互

    private func showAccessoryDetail(_ item: AccessoryMonitor.AccessoryInfo) {
        var lines: [String] = [item.name]
        if !item.manufacturer.isEmpty { lines.append("厂商：\(item.manufacturer)") }
        if !item.modelNumber.isEmpty { lines.append("型号：\(item.modelNumber)") }
        if !item.serialNumber.isEmpty { lines.append("序列号：\(item.serialNumber)") }
        if !item.protocols.isEmpty { lines.append("协议：\(item.protocols.joined(separator: ", "))") }
        let alert = UIAlertController(title: "有线外设", message: lines.joined(separator: "\n"), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
        present(alert, animated: true, completion: nil)
    }

    private func showActions(for record: PeripheralRecord) {
        let sheet = UIAlertController(title: record.name,
                                      message: record.id,
                                      preferredStyle: .actionSheet)
        let connectTitle = record.isConnected ? "断开连接" : "连接"
        sheet.addAction(UIAlertAction(title: connectTitle, style: .default) { [weak self] _ in
            self?.monitor.toggleConnection(record.id)
        })
        if !record.services.isEmpty {
            sheet.addAction(UIAlertAction(title: "服务与特征详情", style: .default) { [weak self] _ in
                self?.showServiceDetail(record)
            })
        }
        sheet.addAction(UIAlertAction(title: "复制标识信息", style: .default) { [weak self] _ in
            self?.copyIdentity(record)
        })
        sheet.addAction(UIAlertAction(title: "从列表移除", style: .destructive) { [weak self] _ in
            self?.monitor.forget(record.id)
        })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel, handler: nil))
        if let pop = sheet.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        }
        present(sheet, animated: true, completion: nil)
    }

    /// 连接后把服务 / 特征 / 厂商数据摊开给用户看（用于照抄去模拟外设）
    private func showServiceDetail(_ record: PeripheralRecord) {
        var lines: [String] = []
        if !record.serviceUUIDs.isEmpty {
            lines.append("广播服务 UUID：")
            lines.append(record.serviceUUIDs.joined(separator: "\n"))
        }
        if !record.manufacturerHex.isEmpty {
            lines.append("厂商数据：\(record.manufacturerHex)")
        }
        for svc in record.services {
            lines.append("服务 \(svc.uuid)")
            for ch in svc.characteristics {
                lines.append("  · \(ch.uuid)  [\(ch.properties)]  值=\(ch.valueHex)")
            }
        }
        if lines.isEmpty {
            lines.append("还没有服务信息：先点「连接」，连上后会自动发现服务与特征。")
        }
        let text = lines.joined(separator: "\n")
        let alert = UIAlertController(title: "服务与特征", message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "复制", style: .default) { _ in
            UIPasteboard.general.string = text
        })
        alert.addAction(UIAlertAction(title: "关闭", style: .cancel, handler: nil))
        present(alert, animated: true, completion: nil)
    }

    private func copyIdentity(_ record: PeripheralRecord) {
        var text = "name=\(record.name)\nid=\(record.id)"
        if !record.serviceUUIDs.isEmpty {
            text += "\nservices=" + record.serviceUUIDs.joined(separator: ",")
        }
        if !record.manufacturerHex.isEmpty {
            text += "\nmanufacturer=" + record.manufacturerHex
        }
        UIPasteboard.general.string = text
        let alert = UIAlertController(title: "已复制到剪贴板", message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
        present(alert, animated: true, completion: nil)
    }

    private func presentAbout() {
        let message = """
        1. iOS 从未向第三方 App 开放经典蓝牙 SPP（串口透传），所以本工具检测的是 BLE 广播与 GATT 连接，蓝牙音箱、串口模块这类设备能否被看到取决于它有没有在广播。
        2. 「配件接入 / 移除」来自系统 ExternalAccessory（MFi）框架，只有声明了协议并被系统认可的配件才会有事件；普通 USB 外设不会出现在这里。
        3. 12 秒内不再广播的设备会被判定为「拔出」；被另一台设备独占连接的外设可能完全不广播，会漏报。
        4. iOS 会给 BLE 设备分配隐私 UUID，同一台外设每次上电的 UUID 可能不同，不能当固定 ID 用。
        5. 已在 Info.plist 声明 bluetooth-central 后台模式，App 切到后台仍会继续扫描。
        """
        let alert = UIAlertController(title: "使用说明与限制", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
        present(alert, animated: true, completion: nil)
    }
}
