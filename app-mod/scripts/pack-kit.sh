#!/usr/bin/env bash
# 生成补丁压缩包、MANIFEST.sha256，并同步 full/source 两个交付压缩包。
# 用法：bash scripts/pack-kit.sh [PATCH_STEM]
set -euo pipefail

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(dirname "$KIT_DIR")"
STEM="${1:-dsh-go-2.0.0-phonebridge}"
cd "$KIT_DIR"

echo "[1/4] 生成补丁压缩包 patches/${STEM}-patches.zip ..."
python3 - "$STEM" <<'PY'
import os, sys, zipfile
stem = sys.argv[1]
full = os.path.join('patches', f'{stem}-full.patch')
plugin = os.path.join('patches', 'dsh-go-phone-plugin.patch')
per_dir = os.path.join('patches', 'per_file')
for p in (full, plugin):
    if not os.path.isfile(p):
        raise SystemExit(f'缺少文件: {p}')
out = os.path.join('patches', f'{stem}-patches.zip')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(full, f'{stem}-full.patch')
    z.write(plugin, 'dsh-go-phone-plugin.patch')
    names = sorted(n for n in os.listdir(per_dir) if n.endswith('.patch'))
    for n in names:
        z.write(os.path.join(per_dir, n), f'per_file/{n}')
print(f'  {out}: {len(names)} per_file, {os.path.getsize(out)} bytes')
PY

echo "[2/4] 生成 MANIFEST.sha256 ..."
find . -type f ! -name MANIFEST.sha256 -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > MANIFEST.sha256

echo "[3/4] 同步 full/source 目录 ..."
for name in dsh-go-mod-port-kit-full dsh-go-mod-port-kit-source; do
  stage="$ROOT_DIR/$name/dsh-go-mod-port-kit"
  rm -rf "$stage"
  mkdir -p "$ROOT_DIR/$name"
  cp -a "$KIT_DIR" "$ROOT_DIR/$name/"
  if [ "$name" = "dsh-go-mod-port-kit-source" ]; then
    rm -rf "$stage/release"
  fi
done

echo "[4/4] 重新打包 full/source zip ..."
python3 - "$ROOT_DIR" <<'PY'
import os, sys, stat, zipfile
root = sys.argv[1]
for name in ('dsh-go-mod-port-kit-full', 'dsh-go-mod-port-kit-source'):
    base = os.path.join(root, name)
    out = os.path.join(root, name + '.zip')
    tmp = out + '.tmp'
    count = 0
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames.sort()
            for fn in sorted(filenames):
                fullpath = os.path.join(dirpath, fn)
                arcname = os.path.relpath(fullpath, base)
                info = zipfile.ZipInfo.from_file(fullpath, arcname)
                with open(fullpath, 'rb') as fh:
                    z.writestr(info, fh.read())
                count += 1
    os.replace(tmp, out)
    print(f'  {out}: {count} files, {os.path.getsize(out)} bytes')
PY

echo "打包完成。可用 bash scripts/verify-kit.sh 校验。"
