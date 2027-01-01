import UIKit

/// 事件日志：插入 / 拔出 / 连接 / 断开 全部留痕，可导出 CSV
final class EventLogViewController: UITableViewController {

    private var events: [PeripheralEvent] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "事件日志"
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "导出 CSV",
                                                            style: .plain,
                                                            target: self,
                                                            action: #selector(exportCSV))
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "清空",
                                                           style: .plain,
                                                           target: self,
                                                           action: #selector(confirmClear))
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 56
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        events = EventStore.shared.events
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        return max(events.count, 1)
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        if events.isEmpty {
            cell.textLabel?.text = "暂无事件"
            cell.detailTextLabel?.text = "外设接入 / 拔出会在这里留痕"
            cell.selectionStyle = .none
            return cell
        }
        let event = events[indexPath.row]
        cell.textLabel?.text = "\(event.kind.label) · \(event.name)"
        var parts: [String] = [event.timeText, event.kind.label]
        if !event.detail.isEmpty { parts.append(event.detail) }
        parts.append(event.identifier)
        cell.detailTextLabel?.text = parts.joined(separator: " · ")
        return cell
    }

    @objc private func exportCSV() {
        guard let url = EventStore.shared.writeCSV() else {
            let alert = UIAlertController(title: "导出失败", message: "无法写入 CSV 文件", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default, handler: nil))
            present(alert, animated: true, completion: nil)
            return
        }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = share.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        }
        present(share, animated: true, completion: nil)
    }

    @objc private func confirmClear() {
        let alert = UIAlertController(title: "清空日志",
                                      message: "将删除全部 \(events.count) 条事件记录，无法恢复。",
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel, handler: nil))
        alert.addAction(UIAlertAction(title: "清空", style: .destructive) { [weak self] _ in
            EventStore.shared.clear()
            self?.events = []
            self?.tableView.reloadData()
        })
        present(alert, animated: true, completion: nil)
    }
}
