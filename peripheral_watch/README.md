# 外设哨兵 PeripheralWatch（iOS）

只做一件事的 iOS 工具：**检测外设有没有插进手机 / 插上主机**，外加**把本机伪装成某个 BLE 外设**。

| 外设类型 | 覆盖情况 | 依据 |
|---|---|---|
| BLE 外设（耳机、手环、键盘、数位板、灯板…） | ✅ 扫描、列表、插入/拔出事件、连接/断开、服务与特征发现 | CoreBluetooth |
| MFi / ExternalAccessory 配件（车载、底座、手柄） | ✅ 接入 / 移除事件 | ExternalAccessory |
| 模拟外设（对外广播 / 对外提供 GATT 服务） | ✅ 可配置服务 UUID、厂商数据、特征值 | CoreBluetooth Peripheral 角色 |
| 普通 USB 有线外设 | ❌ 系统不通知 App | — |
| 经典蓝牙 SPP / 串口透传 | ❌ iOS 未开放该能力 | — |

## 一句话说明

- **纯 UIKit + CoreBluetooth**，零第三方依赖，不走 SwiftUI；
- **不要 Xcode 工程**：用 `xcrun swiftc` 直接编译 arm64 二进制，脚本一键出 IPA；
- **ad-hoc 签名**，产物直接丢给 Sideloadly / AltStore 重签安装。

## 1. 目录结构

```
peripheral_watch/
├── PeripheralWatch/            Swift 源码（11 个文件）
│   ├── AppDelegate.swift           入口 + window（@main，无 scene manifest）
│   ├── MainViewController.swift    主界面：状态 / 有线外设 / BLE 外设 / 工具
│   ├── EventLogViewController.swift 事件日志 + 导出 CSV
│   ├── SettingsViewController.swift 过滤 / 模拟外设 / 清空日志
│   ├── PeripheralMonitor.swift      BLE 扫描、连接、服务与特征发现
│   ├── PeripheralAdvertiser.swift   模拟外设：对外广播 + 对外提供 GATT 服务
│   ├── AccessoryMonitor.swift       有线（MFi）外设接入监控
│   ├── PeripheralRecord.swift       外设状态快照（含服务、特征、厂商数据）
│   ├── PeripheralEvent.swift        事件模型（可 Codable）
│   ├── EventStore.swift             事件落盘（JSON）+ CSV 导出
│   └── NotificationHelper.swift     本地通知
├── Resources/
│   ├── Info.plist                 应用配置
│   ├── LaunchScreen.storyboard    启动屏
│   └── AppIcon1024.png            图标母图（build 时用 sips 切尺寸）
├── build_ipa.sh                macOS 一键打包脚本
├── project.yml                 可选：XcodeGen 工程描述（想在 Xcode 里调试时用）
└── README.md

.github/workflows/peripheral-watch-ipa.yml   GitHub Actions 在 macOS runner 上出 IPA
```

## 2. 打包出 IPA

### 2.1 macOS 本机

```bash
xcode-select --install          # 只装 Command Line Tools 就够
cd peripheral_watch
./build_ipa.sh                   # 产出 build/PeripheralWatch_v1.1.1.ipa
```

带证书签名（可上 TestFlight / App Store）：

```bash
SIGN_IDENTITY="Apple Distribution: 你的名字 (TEAMID)" \
PROFILE="/path/to/你的.mobileprovision" \
./build_ipa.sh
```

可覆盖的环境变量：`BUNDLE_ID`（默认 `com.local.peripheralwatch`）、`MIN_IOS`（默认 13.4）、
`VERSION_NAME` / `VERSION_CODE`。

### 2.2 没有 Mac：GitHub Actions

把 `peripheral_watch/` 和 `.github/workflows/peripheral-watch-ipa.yml` 一起推到仓库，然后：

- 仓库页 **Actions → Build PeripheralWatch IPA → Run workflow**，或
- 打 `pw-v*` 标签触发（例如 `pw-v1.1.1`）

跑完在 Artifacts 里下载 `peripheralwatch-ipa-macos-latest`（ad-hoc 签名，需再用 Sideloadly / AltStore 重签）。

## 3. 装到 iPhone

1. **侧载（免费、7 天签名）**：Sideloadly / AltStore 打开 IPA → 填自己的 Apple ID → 装到手机。
2. **正式分发**：用 Apple Developer 证书跑一次 `./build_ipa.sh`（带 `SIGN_IDENTITY`），上传 App Store Connect。

## 4. 使用要点

- 主界面顶部两行是 **蓝牙状态** 与 **扫描状态**，右上角「扫描 / 停止」手动控制。
- BLE 外设列表：点一行可 **连接 / 断开**、**服务与特征详情**、**复制标识信息**、**从列表移除**；
  12 秒内不再广播判定为「拔出」。
- 连上设备后会自动发现它全部的 **服务 / 特征 / 属性 / 值**，详情里可以一键复制。
- 列表里还会显示设备的 **厂商数据（manufacturer data，hex）**。
- 「过滤与设置」可设 **名称过滤**、**服务 UUID 过滤**、**自动连接首个匹配设备**。
- 所有事件落盘在 App 内 `Application Support/PeripheralWatch/events.json`；
  「事件日志 → 导出 CSV」可拿到表格，导出的 `peripheral-events.csv` 也在 Documents 目录
  （已开启 `UIFileSharingEnabled`，用数据线连电脑可在「文件」App 里看到）。

## 5. 模拟外设（把本机伪装成某个 BLE 外设）

用途：让别的 App 把你这台手机当成某个外设 —— 例如让某个「改定位」的 App 检测到你需要的那台
「longyou」设备存在；或者反过来测试你自己的 App 能不能发现它。

设置项在 **过滤与设置 → 模拟外设**：

| 项 | 说明 |
|---|---|
| 开启模拟外设广播 | 以 CBPeripheralManager（Peripheral 角色）对外广播 |
| 广播的服务 UUID | 必填。填目标外设广播的服务 UUID，例如 `181A`、`FFF0` |
| 厂商数据（hex） | 可选。前 2 字节是厂商 ID（小端序），后面是自定义负载 |
| 对外特征 UUID（可选） | 填了之后，别人连上来读该特征会拿到下面的值 |
| 特征值（hex，可选） | 被读取时原样返回 |
| 广播状态 | 未广播 / 广播中 / 已关闭 / 未授权 / 广播失败（附原因） |

**照抄流程**：扫描到目标设备 → 点它 → 「服务与特征详情」/「复制标识信息」→ 把服务 UUID 与厂商数据
填进上面的设置项 → 打开广播开关。

**名字的坑**：iOS 不允许在广播里自定义「名字」，广告名固定取本机『设置 → 蓝牙』里的名称。
如果对方是按名字匹配的，把**本机蓝牙名称改成目标名**（例如改成 `longyou`）即可。

## 6. 已知限制

- iOS 未开放经典蓝牙 SPP，串口透传类设备无法被直接感知；本工具检测的是 **BLE 广播 / GATT 连接**。
- 「配件接入 / 移除」只覆盖 MFi / ExternalAccessory，普通 USB 设备系统不会通知 App。
- 外设被另一台设备独占连接时可能完全不广播，会 **漏报**。
- iOS 给 BLE 设备分配隐私 UUID，同一外设每次上电 UUID 可能不同，不能当固定 ID 用。
- 已声明 `bluetooth-central` + `bluetooth-peripheral` 后台模式，App 切后台仍会继续扫描 / 广播；
  但系统强制退出后不再继续。
