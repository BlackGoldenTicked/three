#!/bin/bash
# 打包 THREE 的 macOS 应用。
#
#   scripts/package-macos.sh [arm64|x86_64|universal] [输出目录]
#
# 产物：<输出目录>/<arch>/THREE.app 和 <输出目录>/THREE-<arch>.zip
#
# nsh 生成的 Info.plist 里没有日历的用途说明，而 EventKit 申请权限时缺了它会被系统
# 直接杀掉，所以这里补上两条说明再重签名。CI 和本地安装走的是同一个脚本。
set -euo pipefail
cd "$(dirname "$0")/.."

ARCH="${1:-$(uname -m)}"
case "$ARCH" in
  arm64 | aarch64) ARCH=arm64 ;;
  x86_64 | amd64) ARCH=x86_64 ;;
  universal) ;;
  *)
    echo "未知架构：$ARCH（可选 arm64 / x86_64 / universal）" >&2
    exit 1
    ;;
esac

OUT="${2:-dist}"
NSH="${NSH:-$(command -v nsh || echo "$HOME/.local/bin/nsh")}"
USAGE="THREE 用截止时间把待办写进你的日历，并在面板里显示最近的日程。"

"$NSH" build
"$NSH" package --target macos --arch "$ARCH" -o "$OUT/$ARCH"

APP="$OUT/$ARCH/THREE.app"
PLIST="$APP/Contents/Info.plist"
for key in NSCalendarsUsageDescription NSCalendarsFullAccessUsageDescription; do
  /usr/libexec/PlistBuddy -c "Delete :$key" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :$key string $USAGE" "$PLIST"
done
codesign --force --sign - --deep "$APP"

rm -f "$OUT/THREE-$ARCH.zip"
ditto -c -k --keepParent "$APP" "$OUT/THREE-$ARCH.zip"
echo "packaged: $OUT/THREE-$ARCH.zip ($(lipo -archs "$APP/Contents/MacOS/THREE"))"
