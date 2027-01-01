# 配件探针（Android）· KKLbs 安卓侧第一步

把 iOS 版 KKLbs 需要的「外设协议」在安卓侧抓出来。

## 为什么需要这个

iOS 版 KKLbs（com.lbs.KKlbs 3.7）的二进制是 FairPlay 加密的（cryptid=1），无法反编译，
所以「转安卓」不是代码移植，而是按行为重做。而它依赖的物理防丢器配件的通信协议目前是未知的：

- KKLbs 的 Info.plist 写明「使用蓝牙连接和调试硬件设备的参数」；
- PPLBS（Triangle）的未加密文案显示与配件之间有两阶段认证（认证1 / 认证2），
  认证不过就没有「模拟地址」（改定位）功能。

安卓侧能做的事比 iOS 多：可以自己连上去，把配件的广播、服务、特征、读写时序全部录下来。

## 功能

1. **扫描**：列出附近 BLE 设备，含名称、MAC、RSSI、广播的服务 UUID、厂商数据、TX 功率；
   第一次看到某台设备时会把完整广播指纹写进协议日志。
2. **过滤**：按服务 UUID 或名称前缀过滤扫描。
3. **连接并发现**：连上后自动发现完整 GATT 树（服务 + 特征 + 属性）。
4. **读 / 写 / 订阅**：点任一特征可以读取、写十六进制、开关通知订阅，
   响应值与所有交互都进协议日志 —— 这就是还原认证握手的现场。
5. **导出**：一键把协议日志（JSON）复制到剪贴板并分享出来。

## 怎么用

1. 装上 APK，打开，允许「附近设备/蓝牙」权限（Android 12+ 会要 BLUETOOTH_SCAN / BLUETOOTH_CONNECT）。
2. 点「扫描」，找到配件（名字像 longyou 的那台）。
3. 点它进入「服务与特征」，等「服务已发现」。
4. 从上往下把每个特征点一遍：**读取**看它的值；如果是可写特征，**写入**试几个值看反应。
5. 把「导出」的日志发给我 —— 我按里面的 UUID/特征/时序把安卓版的认证逻辑复刻出来。

## 目标设备与工具

| 项 | 值 |
|---|---|
| 最低系统 | Android 7.0（API 24）|
| 目标系统 | Android 14（API 34）|
| 语言 | Java 17，零第三方依赖（只用 Android SDK 自带的 BLE API）|
| 包名 | com.local.kkble |
| 签名 | debug 签名（adb install 可装；侧载需要用你自己的 keystore 重签）|

## 构建

    # 本机
    cd android_kklbs && gradle assembleDebug
    # 产物：app/build/outputs/apk/debug/app-debug.apk

或用 GitHub Actions（推荐，环境一致）：打标签 ak-v* 触发，
artifact 名 android-kklbs-apk-ubuntu-latest。
