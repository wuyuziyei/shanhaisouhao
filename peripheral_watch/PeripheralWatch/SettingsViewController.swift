import UIKit

/// 过滤、扫描参数，以及「模拟外设」（对外广播 / 对外提供 GATT 服务）
final class SettingsViewController: UITableViewController {

    private enum Section: Int, CaseIterable {
        case filter
        case advertiser
        case misc
    }

    private enum FilterRow: Int, CaseIterable {
        case nameFilter
        case serviceFilter
        case autoConnect
    }

    private enum AdvRow: Int, CaseIterable {
        case enabled
        case serviceUUID
        case manufacturer
        case charUUID
        case charValue
        case status
    }

    private enum MiscRow: Int, CaseIterable {
        case clearLog
        case about
    }

    private let monitor = PeripheralMonitor.shared
    private let store = EventStore.shared
    private let advertiser = PeripheralAdvertiser.shared

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "过滤与设置"
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 52
        advertiser.onUpdate = { [weak self] in
            self?.tableView.reloadData()
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        tableView.reloadData()
    }

    private func section(_ index: Int) -> Section {
        return Section(rawValue: index) ?? .filter
    }

    override func numberOfSections(in tableView: UITableView) -> Int {
        return Section.allCases.count
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch self.section(section) {
        case .filter:
            return FilterRow.allCases.count
        case .advertiser:
            return AdvRow.allCases.count
        case .misc:
            return MiscRow.allCases.count
        }
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch self.section(section) {
        case .filter: return "扫描过滤"
        case .advertiser: return "模拟外设（把本机伪装成某个 BLE 外设）"
        case .misc: return "其它"
        }
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        switch section(indexPath.section) {
        case .filter:
            switch FilterRow(rawValue: indexPath.row) ?? .nameFilter {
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
            }
        case .advertiser:
            switch AdvRow(rawValue: indexPath.row) ?? .enabled {
            case .enabled:
                cell.textLabel?.text = "开启模拟外设广播"
                cell.detailTextLabel?.text = "以 Peripheral 角色对外广播"
                let toggle = UISwitch()
                toggle.isOn = advertiser.enabled
                toggle.addTarget(self, action: #selector(advertiseChanged(_:)), for: .valueChanged)
                cell.accessoryView = toggle
            case .serviceUUID:
                cell.textLabel?.text = "广播的服务 UUID"
                cell.detailTextLabel?.text = advertiser.serviceUUIDText.isEmpty ? "未设置（必填）" : advertiser.serviceUUIDText
                cell.accessoryType = .disclosureIndicator
            case .manufacturer:
                cell.textLabel?.text = "厂商数据（hex）"
                cell.detailTextLabel?.text = advertiser.manufacturerHex.isEmpty ? "未设置" : advertiser.manufacturerHex
                cell.accessoryType = .disclosureIndicator
            case .charUUID:
                cell.textLabel?.text = "对外特征 UUID（可选）"
                cell.detailTextLabel?.text = advertiser.characteristicUUIDText.isEmpty ? "不提供特征" : advertiser.characteristicUUIDText
                cell.accessoryType = .disclosureIndicator
            case .charValue:
                cell.textLabel?.text = "特征值（hex，可选）"
                cell.detailTextLabel?.text = advertiser.characteristicValueHex.isEmpty ? "空" : advertiser.characteristicValueHex
                cell.accessoryType = .disclosureIndicator
            case .status:
                cell.textLabel?.text = "广播状态"
                cell.detailTextLabel?.text = advertiser.lastError.isEmpty
                    ? advertiser.state.text
                    : advertiser.state.text + "：" + advertiser.lastError
                cell.selectionStyle = .none
            }
        case .misc:
            switch MiscRow(rawValue: indexPath.row) ?? .clearLog {
            case .clearLog:
                cell.textLabel?.text = "清空事件日志"
                cell.detailTextLabel?.text = "当前 \(store.events.count) 条记录"
            case .about:
                cell.textLabel?.text = "使用说明与限制"
                cell.detailTextLabel?.text = "能测什么、测不到什么"
                cell.accessoryType = .disclosureIndicator
            }
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch section(indexPath.section) {
        case .filter:
            switch FilterRow(rawValue: indexPath.row) ?? .nameFilter {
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
            }
        case .advertiser:
            switch AdvRow(rawValue: indexPath.row) ?? .enabled {
            case .enabled:
                break
            case .serviceUUID:
                prompt(title: "广播的服务 UUID",
                       message: "填目标外设广播的服务 UUID，例如 181A、FFF0。开启广播时必填。",
                       current: advertiser.serviceUUIDText) { [weak self] value in
                    self?.advertiser.serviceUUIDText = value
                    self?.tableView.reloadData()
                }
            case .manufacturer:
                prompt(title: "厂商数据",
                       message: "十六进制。前 2 字节是厂商 ID（小端序），后面是自定义负载。留空表示不广播厂商数据。",
                       current: advertiser.manufacturerHex) { [weak self] value in
                    self?.advertiser.manufacturerHex = value
                    self?.tableView.reloadData()
                }
            case .charUUID:
                prompt(title: "对外特征 UUID",
                       message: "可选。填了之后，别人连上来读取该特征时会拿到下面的值。",
                       current: advertiser.characteristicUUIDText) { [weak self] value in
                    self?.advertiser.characteristicUUIDText = value
                    self?.tableView.reloadData()
                }
            case .charValue:
                prompt(title: "特征值",
                       message: "十六进制，被读取时原样返回。",
                       current: advertiser.characteristicValueHex) { [weak self] value in
                    self?.advertiser.characteristicValueHex = value
                    self?.tableView.reloadData()
                }
            case .status:
                break
            }
        case .misc:
            switch MiscRow(rawValue: indexPath.row) ?? .clearLog {
            case .clearLog:
                confirmClear()
            case .about:
                presentAbout()
            }
        }
    }

    @objc private func autoConnectChanged(_ sender: UISwitch) {
        monitor.autoConnectFirstMatch = sender.isOn
    }

    @objc private func advertiseChanged(_ sender: UISwitch) {
        advertiser.enabled = sender.isOn
    }

    private func prompt(title: String, message: String, current: String, onSave: @escaping (String) -> Void) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addTextField { field in
            field.placeholder = "留空表示不设置"
            field.text = current
            field.clearButtonMode = .whileEditing
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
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
        BLE 外设：扫描、列表、插入 / 拔出事件、连接 / 断开；连上后自动发现服务与特征，可复制后照抄去模拟。
        模拟外设：本机以 Peripheral 角色广播指定服务 UUID + 厂商数据，并可对外提供可读写的特征。
        iOS 不允许自定义广播里的「名字」——广告名固定取本机『设置 > 蓝牙』的名称；需要名字一致就改本机蓝牙名称。
        有线外设：只覆盖 MFi / ExternalAccessory 配件的接入与移除，普通 USB 设备系统不会通知 App。
        iOS 未开放经典蓝牙 SPP，串口透传类设备无法被直接感知。
        外设被其它设备独占时可能不广播，会漏报。
        """
        let alert = UIAlertController(title: "使用说明与限制", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
        present(alert, animated: true, completion: nil)
    }
}
