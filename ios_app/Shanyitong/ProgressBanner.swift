import UIKit

/// 顶部进度条（对应 Android 的前台服务通知）
final class ProgressBanner: UIView {
    private let titleLabel = UILabel()
    private let textLabel = UILabel()
    private let bar = UIProgressView(progressViewStyle: .default)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(white: 0.08, alpha: 0.92)
        layer.cornerRadius = 12

        titleLabel.font = .systemFont(ofSize: 13, weight: .semibold)
        titleLabel.textColor = .white
        textLabel.font = .systemFont(ofSize: 12)
        textLabel.textColor = UIColor(white: 0.85, alpha: 1)
        textLabel.numberOfLines = 2

        let stack = UIStackView(arrangedSubviews: [titleLabel, textLabel])
        stack.axis = .vertical
        stack.spacing = 2
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        addSubview(bar)
        bar.translatesAutoresizingMaskIntoConstraints = false

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            bar.topAnchor.constraint(equalTo: stack.bottomAnchor, constant: 8),
            bar.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            bar.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            bar.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10)
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func show(title: String, text: String, progress: Int, maxValue: Int) {
        titleLabel.text = title
        textLabel.text = text
        if maxValue > 0 {
            bar.isHidden = false
            bar.progress = min(1, Swift.max(0, Float(progress) / Float(maxValue)))
        } else {
            bar.isHidden = true
        }
        if alpha < 1 || isHidden {
            isHidden = false
            UIView.animate(withDuration: 0.2) { self.alpha = 1 }
        }
    }

    func hide() {
        UIView.animate(withDuration: 0.2, animations: { self.alpha = 0 }) { _ in
            self.isHidden = true
        }
    }
}
