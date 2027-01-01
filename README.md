# 外设哨兵 PeripheralWatch（iOS 外设接入检测）

一个独立的 iOS 小工具：**检测外设有没有插进手机 / 插上主机**。
纯 UIKit + CoreBluetooth + ExternalAccessory，零第三方依赖。

## 这个包里有什么

```
peripheral_watch/                      完整 iOS 工程（源码 + 资源 + 一键打包脚本）
.github/workflows/peripheral-watch-ipa.yml   GitHub Actions：macOS runner 上出 IPA
```

> `Sources/`、`project.yml`、`.github/workflows/build-ipa.yml` 是早期的 SwiftUI 原型，已被
> `peripheral_watch/`（UIKit 版）取代，不再维护。以 `peripheral_watch/` 为准。

## 怎么变成能装的 IPA

1. 把 `peripheral_watch/` 整个目录放到仓库根目录（同级的 `.github/workflows/` 里放
   `peripheral-watch-ipa.yml`）。
2. 推一个 `pw-v*` 标签，或者在 Actions 页手动跑 `Build PeripheralWatch IPA`。
3. 跑完下载 artifact `peripheralwatch-ipa-macos-latest`（约几百 KB），得到
   `PeripheralWatch_v1.0.0.ipa`（ad-hoc 签名）。
4. Sideloadly / AltStore 打开 IPA，用自己的 Apple ID 重签后装到手机。

详细的原理、限制与使用说明见 `peripheral_watch/README.md`。

## 一句话原理

- BLE 外设：CoreBluetooth 扫描 → 12 秒内不再广播即判定「拔出」，可连接/断开；
- 有线 MFi 外设：ExternalAccessory 的接入/移除通知；
- 所有事件落盘为 JSON，可导出 CSV。
