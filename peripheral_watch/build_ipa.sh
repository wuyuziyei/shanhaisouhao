#!/bin/bash
# =============================================================================
# 外设哨兵 (PeripheralWatch) iOS —— 一键打包 IPA（macOS）
#
#   ./build_ipa.sh                                   # ad-hoc 签名，侧载（Sideloadly / AltStore）用
#   SIGN_IDENTITY="Apple Distribution: Your Name" \
#   PROFILE="/path/to/Your.mobileprovision" \
#   ./build_ipa.sh                                   # 正式证书签名，可上传 TestFlight / App Store
#
# 依赖：macOS + Xcode Command Line Tools（xcode-select --install）
# 产物：peripheral_watch/build/PeripheralWatch_v1.0.0.ipa
# =============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
VERSION_NAME="${VERSION_NAME:-1.0.1}"
VERSION_CODE="${VERSION_CODE:-2}"
BUNDLE_ID="${BUNDLE_ID:-com.local.peripheralwatch}"
MIN_IOS="${MIN_IOS:-13.4}"
SIGN_IDENTITY="${SIGN_IDENTITY:-}"
PROFILE="${PROFILE:-}"
BUILD_DIR="$HERE/build"
# .app 目录名必须是 ASCII：macOS 的 zip 不置 UTF-8 标志位，Windows 侧按 GBK 解码会变乱码
BUNDLE_DIR="PeripheralWatch"
APP="$BUILD_DIR/$BUNDLE_DIR.app"
IPA="$BUILD_DIR/${BUNDLE_DIR}_v${VERSION_NAME}.ipa"

echo "==> [1/6] 检查工具链"
if ! xcrun --sdk iphoneos --show-sdk-path >/dev/null 2>&1; then
  echo "!! 找不到 iOS SDK，请先执行：xcode-select --install" >&2
  exit 1
fi
SDK_PATH="$(xcrun --sdk iphoneos --show-sdk-path)"
SWIFTC="$(xcrun --sdk iphoneos --find swiftc)"
echo "    SDK: $SDK_PATH"
echo "    swiftc: $SWIFTC"

echo "==> [2/6] 清理旧产物"
rm -rf "$BUILD_DIR"
mkdir -p "$APP"

echo "==> [3/6] 编译 Swift 源码"
# 纯 UIKit + CoreBluetooth + ExternalAccessory，不依赖任何第三方框架
"$SWIFTC" \
  -sdk "$SDK_PATH" \
  -target "arm64-apple-ios$MIN_IOS" \
  -swift-version 5 \
  -O -wmo \
  -Xlinker -rpath -Xlinker "@executable_path/Frameworks" \
  -o "$APP/$BUNDLE_DIR" \
  "$HERE"/PeripheralWatch/*.swift \
  -framework UIKit \
  -framework Foundation \
  -framework CoreBluetooth \
  -framework ExternalAccessory \
  -framework UserNotifications

# 新版 Xcode 已移除 -static-stdlib。先用 otool 看二进制是否真的依赖 Swift 运行时 dylib，
# 需要的话把运行时内嵌到 App/Frameworks 并逐个签名，否则真机上启动即崩
NEEDS_RUNTIME=0
if otool -L "$APP/$BUNDLE_DIR" 2>/dev/null | grep -q "@rpath/libswift"; then
  NEEDS_RUNTIME=1
fi
if [ "$NEEDS_RUNTIME" -eq 1 ]; then
  echo "    二进制依赖 Swift 运行时，开始内嵌"
  mkdir -p "$APP/Frameworks"
  RUNTIME_CANDIDATES="$SDK_PATH/usr/lib/swift/iphoneos $(dirname "$(dirname "$SWIFTC")")/lib/swift/iphoneos /usr/lib/swift/iphoneos"
  RUNTIME_FOUND=""
  for d in $RUNTIME_CANDIDATES; do
    if [ -d "$d" ] && ls "$d"/libswift*.dylib >/dev/null 2>&1; then
      cp "$d"/libswift*.dylib "$APP/Frameworks/"
      RUNTIME_FOUND="$d"
      break
    fi
  done
  if [ -z "$RUNTIME_FOUND" ]; then
    echo "    候选目录未命中，扩大搜索范围"
    FOUND="$(find "$(xcode-select -p)/Toolchains" "$(xcode-select -p)/Platforms/iPhoneOS.platform" -name "libswift*.dylib" -type f 2>/dev/null | grep -i iphoneos | head -80)"
    for f in $FOUND; do cp "$f" "$APP/Frameworks/"; done
    if [ -n "$FOUND" ]; then RUNTIME_FOUND="deep-search"; fi
  fi
  if [ -z "$RUNTIME_FOUND" ]; then
    echo "!! 找不到 Swift 运行时 dylib，App 启动会失败" >&2
    otool -L "$APP/$BUNDLE_DIR" >&2 || true
    exit 1
  fi
  echo "    已内嵌 Swift 运行时：$RUNTIME_FOUND"
  for lib in "$APP"/Frameworks/libswift*.dylib; do
    [ -e "$lib" ] || continue
    codesign --force --sign - "$lib"
  done
else
  echo "    Swift 运行时已静态链接，无需内嵌"
fi
lipo -info "$APP/$BUNDLE_DIR"

echo "==> [4/6] 组装 .app"
cp "$HERE/Resources/Info.plist" "$APP/Info.plist"

# iOS 13 没有启动屏会被强制跑兼容模式（整屏缩小+黑边），必须带启动屏
# 优先用 ibtool 编译成 .storyboardc（UIKit 认编译产物），失败再退回原始 XML
if [ -f "$HERE/Resources/LaunchScreen.storyboard" ]; then
  SB_SRC="$HERE/Resources/LaunchScreen.storyboard"
  SB_TMP="$(mktemp -d)/LaunchScreen.storyboardc"
  SB_OK=0
  if command -v ibtool >/dev/null 2>&1; then
    ibtool --errors --warnings --notices --output-format human-readable-text \
      --minimum-deployment-target "$MIN_IOS" --compile "$SB_TMP" "$SB_SRC" >/dev/null 2>&1 &
    IB_PID=$!
    ( sleep 120; kill -9 "$IB_PID" 2>/dev/null ) &
    IB_WATCH=$!
    wait "$IB_PID" || true
    kill "$IB_WATCH" 2>/dev/null || true
    if [ -d "$SB_TMP" ]; then
      cp -R "$SB_TMP" "$APP/LaunchScreen.storyboardc"
      SB_OK=1
      echo "    启动屏已用 ibtool 编译"
    fi
  fi
  if [ "$SB_OK" -eq 0 ]; then
    cp "$SB_SRC" "$APP/LaunchScreen.storyboard"
    echo "    启动屏使用原始 storyboard（ibtool 不可用或超时）"
  fi
fi

# 图标：仓库里只放一张 1024 母图，sips 现场切出各尺寸
ICON_SRC="$HERE/Resources/AppIcon1024.png"
if [ -f "$ICON_SRC" ]; then
  sips -z 120 120 "$ICON_SRC" --out "$APP/AppIcon60x60@2x.png" >/dev/null
  sips -z 180 180 "$ICON_SRC" --out "$APP/AppIcon60x60@3x.png" >/dev/null
  sips -z 120 120 "$ICON_SRC" --out "$APP/AppIcon60x60.png" >/dev/null
  sips -z 76 76 "$ICON_SRC" --out "$APP/AppIcon76x76~ipad.png" >/dev/null
  sips -z 152 152 "$ICON_SRC" --out "$APP/AppIcon76x76~ipad@2x.png" >/dev/null
  sips -z 152 152 "$ICON_SRC" --out "$APP/AppIcon76x76@2x.png" >/dev/null
  sips -z 167 167 "$ICON_SRC" --out "$APP/AppIcon83.5x83.5~ipad@2x.png" >/dev/null
  echo "    已用 sips 生成 iOS 图标"
else
  echo "    没有图标资源，App 将使用系统默认图标"
fi

PLIST_BUDDY="/usr/libexec/PlistBuddy"
if [ -x "$PLIST_BUDDY" ]; then
  "$PLIST_BUDDY" -c "Set :CFBundleIdentifier $BUNDLE_ID" "$APP/Info.plist" >/dev/null
  "$PLIST_BUDDY" -c "Set :CFBundleShortVersionString $VERSION_NAME" "$APP/Info.plist" >/dev/null
  "$PLIST_BUDDY" -c "Set :CFBundleVersion $VERSION_CODE" "$APP/Info.plist" >/dev/null
fi

echo "==> [5/6] 签名"
if [ -n "$SIGN_IDENTITY" ]; then
  ENTITLEMENTS="$HERE/Resources/PeripheralWatch.entitlements"
  if [ ! -f "$ENTITLEMENTS" ]; then
    cat > "$ENTITLEMENTS" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>get-task-allow</key>
	<false/>
</dict>
</plist>
PLIST
  fi
  if [ -n "$PROFILE" ]; then
    cp "$PROFILE" "$APP/embedded.mobileprovision"
  fi
  codesign --force --sign "$SIGN_IDENTITY" --entitlements "$ENTITLEMENTS" --timestamp "$APP"
else
  echo "    未提供 SIGN_IDENTITY，使用 ad-hoc 签名（可被 Sideloadly / AltStore 重新签名）"
  codesign --force --sign - "$APP"
fi
codesign --verify "$APP" || echo "    (警告: codesign --verify 未通过，Sideloadly 重新签名时会覆盖)"

echo "==> [6/6] 打包 IPA"
rm -rf "$BUILD_DIR/Payload"
mkdir -p "$BUILD_DIR/Payload"
cp -R "$APP" "$BUILD_DIR/Payload/"
cd "$BUILD_DIR"
rm -f "$IPA"
zip -qry "$IPA" Payload
echo
echo "打包完成：$IPA"
ls -lh "$IPA"
echo
echo "安装方式："
echo "  侧载安装：Sideloadly / AltStore 打开该 ipa 重新签名后安装"
echo "  正式分发：带 Apple Developer 证书重新打包后上传 App Store Connect / TestFlight"
