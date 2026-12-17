#!/usr/bin/env bash
# 下载官方 DSH Go arm64 APK（用于提取内置 runtime / 做基线对照）。
# 用法：bash scripts/fetch-official-apk.sh <TAG> [DEST]
# 例：  bash scripts/fetch-official-apk.sh v2.0.0 /tmp/dsh-go-2.0.0-arm64.apk
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "用法: bash $0 <TAG> [DEST]" >&2
  exit 2
fi
TAG="$1"
VER="${TAG#v}"
DEST="${2:-/tmp/dsh-go-${VER}-arm64.apk}"
URL="https://github.com/ccch1mneyyy/dsh-Go/releases/download/${TAG}/dsh-go-${VER}-arm64.apk"

echo "下载: $URL"
curl -L --fail --retry 2 -o "$DEST" "$URL"
echo "已保存: $DEST"
ls -l "$DEST"
sha256sum "$DEST"
