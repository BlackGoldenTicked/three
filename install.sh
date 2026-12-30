#!/bin/bash
# 打包 THREE 并装进 /Applications。默认打本机架构的包；也可以指定架构：
#
#   ./install.sh              # 本机架构
#   ./install.sh universal    # 苹果芯片 + 英特尔
set -euo pipefail
cd "$(dirname "$0")"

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

./scripts/package-macos.sh "$ARCH" dist

pkill -f "THREE.app/Contents/MacOS/THREE" 2>/dev/null || true
sleep 1
ditto "dist/$ARCH/THREE.app" /Applications/THREE.app
echo "installed: /Applications/THREE.app"
