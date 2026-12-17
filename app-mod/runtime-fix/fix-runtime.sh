#!/usr/bin/env bash
# 修复干净官方源码构建出的 APK 缺少内置运行环境（assets/runtime）导致
# “本机引擎 · 出错了 / reset failed: runtime/manifest.json”的问题。
# 适用于 v2.0.0（以及 1.9.1 等结构相同的版本）。
#
# 用法：
#   bash fix-runtime.sh <DSH_GO_SOURCE_DIR> <OFFICIAL_ARM64_APK>
#
# 例：
#   bash fix-runtime.sh /path/to/dsh-go-2.0 /path/to/dsh-go-2.0.0-official.apk
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "用法: bash $0 <DSH_GO_SOURCE_DIR> <OFFICIAL_ARM64_APK>" >&2
  exit 2
fi

SRC_DIR="$1"
OFFICIAL_APK="$2"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$SRC_DIR/runtime/out/arm64-v8a"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ ! -f "$OFFICIAL_APK" ]; then
  echo "找不到官方 APK: $OFFICIAL_APK" >&2
  exit 1
fi

echo "[1/4] 从官方 APK 提取 runtime 与 jniLibs ..."
unzip -q "$OFFICIAL_APK" \
  'assets/runtime/*' \
  'lib/arm64-v8a/libproot.so' \
  'lib/arm64-v8a/libproot-loader.so' \
  'lib/arm64-v8a/libtalloc.so' \
  'lib/arm64-v8a/libandroid-shmem.so' \
  -d "$TMP"

if [ ! -f "$TMP/assets/runtime/manifest.json" ]; then
  echo "官方 APK 中没有 assets/runtime/manifest.json" >&2
  exit 1
fi
if [ ! -f "$TMP/assets/runtime/rootfs-arm64-v8a.tar.xz" ]; then
  echo "官方 APK 中没有 assets/runtime/rootfs-arm64-v8a.tar.xz" >&2
  exit 1
fi

echo "[2/4] 写入 $OUT/assets/runtime ..."
mkdir -p "$OUT/assets" "$OUT/jniLibs/arm64-v8a"
rm -rf "$OUT/assets/runtime"
cp -a "$TMP/assets/runtime" "$OUT/assets/runtime"

echo "[3/4] 写入 $OUT/jniLibs/arm64-v8a ..."
cp -a "$TMP/lib/arm64-v8a/"*.so "$OUT/jniLibs/arm64-v8a/"

echo "[4/4] 校验 ..."
python3 - "$OUT/assets/runtime/manifest.json" <<'PY'
import json, sys, os
p = sys.argv[1]
d = json.load(open(p, encoding="utf-8"))
rootfs = os.path.join(os.path.dirname(p), d.get("rootfs", "rootfs-arm64-v8a.tar.xz"))
print("runtimeVersion:", d.get("runtimeVersion"))
print("rootfs:", rootfs, os.path.getsize(rootfs) if os.path.exists(rootfs) else "MISSING")
if not os.path.exists(rootfs):
    raise SystemExit(1)
PY

echo "完成。下一步请执行 flutter build apk --release --flavor arm64 --no-pub，"
echo "安装后检查本机引擎日志出现 runtime ready 与 DSH is listening。"
