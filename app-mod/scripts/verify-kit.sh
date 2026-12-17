#!/usr/bin/env bash
# 校验资料包自身完整性（MANIFEST、关键文件、补丁压缩包）。
# 用法：bash scripts/verify-kit.sh
set -euo pipefail

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$KIT_DIR"

[ -f MANIFEST.sha256 ] || { echo "缺少 MANIFEST.sha256" >&2; exit 1; }
sha256sum -c MANIFEST.sha256 --quiet
echo "MANIFEST.sha256 校验通过 ($(wc -l < MANIFEST.sha256) 项)"

APK="$(find release -maxdepth 1 -name 'DSH-Go-*-phonebridge.apk' | sort | tail -1 || true)"
if [ -n "$APK" ]; then
  unzip -l "$APK" | grep -q 'assets/runtime/manifest.json' || { echo "APK 缺少 assets/runtime/manifest.json" >&2; exit 1; }
  unzip -l "$APK" | grep -q 'assets/runtime/rootfs-arm64-v8a.tar.xz' || { echo "APK 缺少 runtime rootfs" >&2; exit 1; }
  echo "APK 基础检查通过: $APK"
  ls -l "$APK"
  sha256sum "$APK"
else
  echo "未找到 release APK（source 包可忽略此项）"
fi

ZIP="patches/$(basename "$(find patches -maxdepth 1 -name 'DSH-go-*-patches.zip' 2>/dev/null | sort | tail -1 || true)")"
# 兼容补丁 zip 命名（dsh-go-...）
for z in patches/*-patches.zip; do
  [ -f "$z" ] && python3 - "$z" <<'PY'
import sys, zipfile
z = sys.argv[1]
with zipfile.ZipFile(z) as f:
    bad = f.testzip()
if bad:
    raise SystemExit(f"{z}: 损坏成员 {bad}")
print("补丁压缩包校验通过:", z)
PY
done

echo "资料包结构检查完成。"
