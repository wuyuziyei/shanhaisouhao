# 山海一点通 iOS 版（v16.0）

把 Android v16.0 的 WebView 混合应用原样搬到 iOS，产出可安装的 **IPA**。

## 一句话说明

- **前端零改动**：`android_app/assets` 里的 index.html / app.js / style.css / 全部数据文件原封不动复用，打包时整目录进 App bundle。
- **原生桥对齐**：app.js 里对 `AndroidUpdate` / `AndroidNotify` / `AndroidMD5` / `AndroidLogin` 的调用，通过注入的 `AssetBridge.js` 垫片在 iOS 上以**同样的名字、同样的语义**继续可用。
- **构建产物**：`ios_app/build/山海一点通_v16.0.ipa`。

## 1. 目录结构

```
ios_app/
├── Shanyitong/                 Swift 源码（12 个文件）
│   ├── AppDelegate.swift          入口 + window
│   ├── AppInfo.swift              常量 / JS 字符串转义 / 百分号解码
│   ├── WebHostController.swift    主 WKWebView 宿主、弹窗、内置浏览器
│   ├── ScriptBridge.swift         AndroidUpdate/Notify/MD5/Login 的原生实现
│   ├── BridgeScript.swift         垫片注入（版本号等运行期配置）
│   ├── LocalServer.swift          内置 HTTP 服务（静态资源 + 代理 + 文件读写）
│   ├── LocalStore.swift           本地账号库 / 结果缓存的沙盒文件存储
│   ├── HTTPClient.swift           URLSession 封装
│   ├── Gzip.swift                 gzip 解压（云端账号数据包）
│   ├── QrLoginController.swift    QQ 扫码登录状态机
│   ├── DetailBrowserController.swift 应用内浏览器（官方详情页）
│   └── ProgressBanner.swift       顶部进度条（对应 Android 前台服务通知）
├── Resources/
│   ├── Info.plist                 应用配置
│   ├── AssetBridge.js             注入页面的 JS 垫片
│   └── AppIcon*.png               图标
├── build_ipa.sh                macOS 一键打包脚本
├── project.yml                 可选：XcodeGen 工程描述（想在 Xcode 里调试时用）
└── README_iOS.md

.github/workflows/ios-ipa.yml     可选：GitHub Actions 在 macOS runner 上出 IPA
```

## 2. Android → iOS 能力对照

| 能力 | Android 实现 | iOS 实现 |
|---|---|---|
| 页面载体 | `file:///android_asset/index.html` | App 内置 HTTP 服务 `http://127.0.0.1:<port>/index.html`（端口固定并存在 UserDefaults，localStorage 有稳定 origin 可持久化） |
| JS 桥 | `addJavascriptInterface` 注入 4 个对象 | `WKUserContentController` 消息桥 + `AssetBridge.js` 垫片补齐同名 API |
| 跨域接口 | `setAllowUniversalAccessFromFileURLs(true)` | 本地服务 `/__proxy` 用 URLSession 原生代发，彻底绕开 CORS |
| 本地账号库 / 结果缓存 | `localDb*` / `searchCache*` 写应用私有文件 | 同名接口 → 本地服务 `/__store/*` → App 沙盒文件（同步 XHR 保持同步语义，不受 localStorage 5MB 限制） |
| MD5 签名 | `AndroidMD5.md5()` 同步 | 复用 app.js 自带的 `md5()` 实现，同步返回 |
| 搜索进度 | 前台服务通知 | 顶部原生进度条 |
| QQ 扫码登录 | 系统悬浮窗（SYSTEM_ALERT_WINDOW） | 模态二维码界面（存图 / 刷新 / 取消），状态机一致：auth → pickframe → grabbing → poll → agree → exchange |
| 登录态 cookie | `CookieManager` 写 `.xinyue.qq.com` | `WKHTTPCookieStore` 写同名 cookie，内置浏览器与主页面共享 |
| 云更新安装 | 下载 APK + FileProvider 调系统安装器 | iOS 不能装 APK：改为打开 Safari / `itms-services` 清单 |
| 退出应用 | `exitApp()` 结束 Activity | iOS 不允许主动退出，改为提示文案 |

## 3. 打包出 IPA

### 3.1 本机 macOS（推荐）

```bash
xcode-select --install          # 只装 Command Line Tools 就够
cd ios_app
./build_ipa.sh                   # 产出 build/山海一点通_v16.0.ipa
```

脚本用 `xcrun swiftc` 直接编译成 `.app` 再打包，**不需要** Xcode 工程、不需要打开 Xcode。

带证书签名（可上 TestFlight / App Store）：

```bash
SIGN_IDENTITY="Apple Distribution: 你的名字 (TEAMID)" \
PROFILE="/path/to/你的.mobileprovision" \
./build_ipa.sh
```

其它可覆盖的环境变量：`BUNDLE_ID`（默认 `com.wb.wxs.shanyitong`）、`MIN_IOS`（默认 14.0）、`SHYDT_WEB_DIR`（前端资源目录，默认 `../android_app/assets`）。

### 3.2 没有 Mac：GitHub Actions

把整个项目目录（包含 `ios_app/` 和 `.github/workflows/ios-ipa.yml`）推到 GitHub，然后：

- 仓库页 **Actions → Build iOS IPA → Run workflow**，或
- 打 `ios-v*` 标签触发

跑完在 Artifacts 里下载 `shanyitong-ipa`（ad-hoc 签名，需再用 Sideloadly / AltStore 重签）。

### 3.3 想在 Xcode 里调试

```bash
brew install xcodegen
cd ios_app
xcodegen generate
open Shanyitong.xcodeproj
```

`project.yml` 里配了 postBuildScript，会把 `../android_app/assets` 同步进 bundle 的 `web/` 目录。

## 4. 装到 iPhone

1. **侧载（免费、7 天签名）**：电脑上装 Sideloadly 或 AltStore，拖入 IPA → 用自己的 Apple ID 签名 → 装到手机。
2. **正式分发**：用 Apple Developer 证书跑一次 `./build_ipa.sh`（带 `SIGN_IDENTITY`），上传 App Store Connect，走 TestFlight 或正式审核。

> iOS 版没有 `CFBundleURLTypes` 深链注册，安卓版的 `shanyi://login` 回调在 iOS 上用不到。

## 5. iOS 版的云更新

App 启动仍会拉 `version.json` 做检查，但 **APK 在 iOS 上装不了**，所以：

- 原生层在转发给前端前会改写清单：优先使用 `iosUrl` 字段；没有 `iosUrl` 且 `apkUrl` 是 `.apk` 时，直接去掉 `apkUrl`。
- 去掉 `apkUrl` 后，前端的强更逻辑会判定「无下载地址 → 不拦截」，**不会出现装了 APK 装不上把 App 卡死**的情况。
- 想在 iOS 上做真正的强更，在 `version.json` 里加一个 `iosUrl`（指向 `itms-services` 清单或你的下载页）即可：

```json
{
  "versionCode": 161,
  "versionName": "16.1",
  "force": true,
  "apkUrl": "https://.../app.apk",
  "iosUrl": "https://.../app.plist",
  "md5": "...",
  "changelog": "..."
}
```

## 6. 与 Android 版的已知差异

| 项 | 说明 |
|---|---|
| APK 自更新 | iOS 不能装 APK，见上一节 |
| 悬浮窗二维码 | iOS 无跨应用悬浮窗权限，改为应用内模态二维码（可存相册后用 QQ 扫一扫） |
| 前台服务通知 | iOS 不允许常驻后台服务，改为应用内顶部进度条（切后台会停） |
| 主动退出 | iOS 不允许 App 自杀，改为提示 |
| 本地库容量 | 受设备剩余存储限制（Android 版理论可达 4.5GB，iPhone/iPad 实际按剩余空间） |
| 端口 | 本地服务固定端口并存 UserDefaults；若端口被占会自动换端口并记住，下次启动沿用 |

## 7. 签名：三条路线（按成本从低到高）

先分清两件事：**在哪台机器上编译**（iOS 只能 macOS 编，本项目用 GitHub Actions 的 macOS runner 或你自己的 Mac）和 **谁来签名**（用谁的证书/账号签）。两者可以不在同一台机器上。

本 App **不需要任何特殊 entitlement**（不用推送、钥匙串共享、后台模式），Info.plist 里的 ATS 配置也不受重签影响，所以任何签名工具都不会破坏功能。

### 路线 A：免费 Apple ID + Sideloadly（零成本，推荐先跑通）

- 限制（Apple 官方）：签名 **7 天**有效；一台设备同时最多 3 个免费签 App；7 天内最多 10 个 App ID。改证书、改描述文件、改系统时间都不能合法延长。
- Sideloadly：<https://sideloadly.io>，Windows / macOS / Linux 都有独立版，选 IPA + 填自己的 Apple ID 即可装到手机（走 USB）。它带**后台自动续签**，PC 常开就能一直可用；否则每 7 天手动重签一次。
- AltStore / SideStore：同样的 7 天限制；SideStore 不用电脑常驻（Windows 用 iLoader 配对刷新）。
- 操作：
  1. 用 GitHub Actions 或 Mac 打出 `山海一点通_v16.0.ipa`（默认就是 ad-hoc 签名，正是 Sideloadly 的输入）。
  2. Sideloadly 选该 IPA，填 Apple ID，点 Start。
  3. **保持同一份 IPA + 同一个 Apple ID 重签**，否则 bundle id 变了 → 本地账号库和设置会丢（45MB 本地库要重新拉一遍）。

### 路线 B：TrollStore（零成本，永久签名）

- 官方支持版本：**iOS 14.0 beta 2 – 16.6.1、16.7 RC (20H18)、17.0**；16.7.x 正式版与 17.0.1+ 不支持（官方 README 明确说明，除非再出现第三个 CoreTrust 漏洞）。
- 装好后 TrollStore 直接安装 IPA，**永久签名、不需要 Apple ID、不需要电脑**。
- 适合：设备系统版本在支持范围内、且不想每 7 天折腾一次的人。

### 路线 C：付费 Apple Developer Program（99 美元/年，一年有效）

1. <https://developer.apple.com> 注册，加入 Apple Developer Program。
2. 登记 App Identifier，Bundle ID 用 **`com.wb.wxs.shanyitong`**（要和描述文件里完全一致）。
3. 创建证书：用仓库外已备好的 CSR 申请
   - `E:\WorkBuddy\signing\AppleDistribution.csr`（上传到 Apple 门户）
   - `E:\WorkBuddy\signing\apple_distribution_key.pem`（**私钥，务必保密、不要提交到仓库**）
   - Apple 签发后下载 `Apple Distribution.cer`，在有 openssl 的机器上转成 p12：
     ```bash
     openssl x509 -inform DER -in "Apple Distribution.cer" -out AppleDistribution.pem
     openssl pkcs12 -export -out AppleDistribution.p12 \
       -inkey apple_distribution_key.pem -in AppleDistribution.pem -passout pass:你的密码
     ```
4. 登记设备 UDID（Finder 里看，或 Apple 账号页「My Devices」），创建 **Ad Hoc** 描述文件，下载 `.mobileprovision`。
5. 签名打包（macOS）：
   ```bash
   SIGN_IDENTITY="Apple Distribution: 你的名字 (TEAMID)" \
   PROFILE="/path/to/你的.mobileprovision" \
   ./build_ipa.sh
   ```
   不想在 Mac 上签的话：让 Actions 出 ad-hoc 包，再用 **ios-app-signer**（Windows/Java，吃 p12 + mobileprovision + ipa）或 **zsign**（WSL）重签。

### 不要用

- 共享企业证书 / 网上代签服务：证书随时被 Apple 吊销，吊销瞬间所有装它的 App 一起打不开；还有把 p12 交给第三方的泄露风险。
- 改设备时间绕过 7 天：无效。

## 8. 校验情况

**已验证（真实浏览器 + 模拟服务端跑的自动化用例）**

- 垫片注入后 `AndroidUpdate / AndroidNotify / AndroidMD5 / AndroidLogin` 四个对象与全部 24 个方法齐备；
- `appVersion()` 返回 `16.0|160`；MD5 同步返回；通知与登录桥的 `postMessage` 参数正确；
- 本地库 / 结果缓存的 URL、请求方法、UTF-16 偏移读写、分块流式读、清理语义全部符合契约；
- `fetch` 跨域被正确改写到 `/__proxy`，方法 / 请求头 / body / URL 原样送达；
- 非本地源（如 file://）下自动降级、不暴露本地库接口，前端自动回退 localStorage。

**未验证（受限于当前没有 macOS / Xcode）**

- Swift 源码没有经过真实编译（Windows 环境无 iOS SDK）；
- 打包脚本未在 macOS 上实跑；
- QQ 扫码登录依赖 QQ 授权页 DOM（`ptlogin_iframe` / `qrlogin_img`），与安卓版同一套注入脚本，但未在真机 QQ 登录页上跑通。

建议在 macOS 上先跑一次 `./build_ipa.sh` 出包，再在真机验证：登录 → 搜索 → 本地库落盘 → 云端包 → 官方详情页这五条主链路。
