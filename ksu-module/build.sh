#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
# 本源码包把 LSPosed 保活模块单独放在 ../lsp-module；旧布局（stage/ 在 KSU 模块内）也兼容。
LSP_DIR="${LSP_DIR:-$ROOT/../lsp-module}"
if [ ! -d "$LSP_DIR" ] && [ -d "$ROOT/stage" ]; then LSP_DIR="$ROOT/stage"; fi
GO_BIN="${GO_BIN:-$(command -v go || true)}"
if [ -z "$GO_BIN" ]; then
  for c in "$HOME/go/bin/go" "$HOME/dev/go/bin/go" /usr/local/go/bin/go /opt/go/bin/go; do
    [ -x "$c" ] && { GO_BIN="$c"; break; }
  done
fi
[ -n "$GO_BIN" ] || { echo "error: go not found — set GO_BIN=/path/to/go" >&2; exit 1; }
NDK_VER=28.2.13676358
if [ -z "${NDK:-}" ]; then
  for c in "${ANDROID_NDK_HOME:-}" \
           "${ANDROID_SDK_ROOT:+$ANDROID_SDK_ROOT/ndk/$NDK_VER}" \
           "$HOME/Android/Sdk/ndk/$NDK_VER" \
           "$HOME/dev/android-sdk/ndk/$NDK_VER" \
           "/opt/android-sdk/ndk/$NDK_VER"; do
    [ -n "$c" ] && [ -x "$c/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang" ] && { NDK="$c"; break; }
  done
fi
[ -n "${NDK:-}" ] || { echo "error: NDK $NDK_VER not found — set ANDROID_NDK_HOME" >&2; exit 1; }
CLANG="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang"
STAGE_VARIANT="${1:-release}"  # 默认 release（保守/发布版）；lite 为个人激进版
# The virtual-display helper dex lives inside the dsh-stage APK. Default to the
# freshly built one; an empty APK silently shipped a module without the helper.
APK="${2:-${APK:-$LSP_DIR/dist/dsh-stage-release.apk}}"
VERSION="${VERSION:-1.2.0}"
VERSION_CODE="${VERSION_CODE:-$(echo "$VERSION" | awk -F. '{print ($1*100+$2)*10+$3}')}"
OUT="$ROOT/build"
STAGE="$OUT/module"

rm -rf "$OUT"
mkdir -p "$STAGE/system/bin" "$STAGE/screen-helper" "$STAGE/adb"

echo "== Go daemon"
cd "$ROOT"
# cgo uses Android's getaddrinfo/netd resolver. A pure-Go resolver has no
# /etc/resolv.conf on Android and fails with "lookup ... on [::1]:53".
CGO_ENABLED=1 GOOS=android GOARCH=arm64 CC="$CLANG" "$GO_BIN" build \
  -trimpath -ldflags="-s -w -X main.version=ksu-$VERSION" \
  -o "$STAGE/system/bin/dsh-bridge" ./cmd/dsh-bridge

echo "== watchdog"
"$CLANG" -Os -fPIE -pie -s -o "$STAGE/system/bin/dsh-watchdog" "$ROOT/watchdog/watchdog.c"

echo "== screen helper dex"
# classes.dex 来自 DSH Go APP（虚拟屏的 input/screen 辅助类）。没有它就跳过，
# 模块其余功能照常工作，只是虚拟屏那一路不可用 —— 不要因此让整个构建失败。
# 仓库里带的是编译好的 dshvd 辅助 dex（lsp-module/screen-helper/classes.dex 是产物，源码在
# lsp-module/src/dshvd/*.java，用 javac + d8 生成）。只有没有时才退回从 APK 抽 —— APK 的
# classes.dex 里根本没有 dshvd 类，抽出来的旧 dex 会让虚拟屏"建了显示但永远没有首帧"。
if [ -s "$LSP_DIR/screen-helper/classes.dex" ]; then
  cp -f "$LSP_DIR/screen-helper/classes.dex" "$STAGE/screen-helper/classes.dex"
elif [ -n "$APK" ] && [ -f "$APK" ]; then
  unzip -p "$APK" classes.dex > "$STAGE/screen-helper/classes.dex"
fi
if [ -s "$STAGE/screen-helper/classes.dex" ]; then
  echo "   classes.dex $(wc -c <"$STAGE/screen-helper/classes.dex") bytes"
else
  rmdir "$STAGE/screen-helper" 2>/dev/null || true
  echo "warning: 没有 classes.dex（未给 APK）—— 跳过虚拟屏辅助类" >&2
fi

echo "== module files"
# Stamp the version into module.prop so KSU's card and the docs agree; the
# shipped file is the 1.2.0 baseline and must not be edited in place.
sed -e "s/^version=.*/version=$VERSION/" \
    -e "s/^versionCode=.*/versionCode=$VERSION_CODE/" \
    "$ROOT/module/module.prop" > "$STAGE/module.prop"
cp "$ROOT/module/service.sh" "$STAGE/service.sh"
cp "$ROOT/module/uninstall.sh" "$STAGE/uninstall.sh"
cp "$ROOT/module/post-fs-data.sh" "$STAGE/post-fs-data.sh"
cp "$ROOT/module/config.example.json" "$STAGE/config.example.json"
# KernelSU WebUI: the module card's 「打开」 button renders webroot/index.html.
mkdir -p "$STAGE/webroot"
cp -r "$ROOT/module/webroot/." "$STAGE/webroot/"

echo "== dsh-stage LSPosed module payload"
# dsh-stage 是可选的：它给虚拟屏做「熄屏保活」补丁。仓库分开发布时
# （clone 单仓、隔壁没有 dsh-stage）这里就该降级，而不是把构建卡死。
STAGE_DIR="$LSP_DIR"
STAGE_APK="${STAGE_APK:-$STAGE_DIR/dist/dsh-stage-$STAGE_VARIANT.apk}"
HAVE_STAGE=0
if [ -s "$STAGE_APK" ]; then HAVE_STAGE=1; fi
mkdir -p "$STAGE/tools"
if [ "$HAVE_STAGE" = 1 ]; then
  cp "$STAGE_APK" "$STAGE/dsh-stage.apk"
  cp "$STAGE_DIR/tools/lsql" "$STAGE/tools/lsql"
  echo "   dsh-stage.apk $(wc -c <"$STAGE_APK") bytes + lsql"
else
  echo "warning: 找不到 dsh-stage 产物（$STAGE_APK）" >&2
  echo "         先跑 ../lsp-module/build.sh release 生成它（需要 JDK + Android SDK）" >&2
  echo "         本次降级：跳过熄屏保活补丁，虚拟屏仅亮屏可用" >&2
  echo "         需要完整功能时设 STAGE_APK=/path/to/dsh-stage-release.apk 再构建" >&2
fi
cp "$ROOT/module/tools/set_server.sh" "$STAGE/tools/set_server.sh"

chmod 755 "$STAGE/service.sh" "$STAGE/uninstall.sh" "$STAGE/system/bin/dsh-watchdog" "$STAGE/system/bin/dsh-bridge" "$STAGE/tools/set_server.sh"
[ -f "$STAGE/tools/lsql" ] && chmod 755 "$STAGE/tools/lsql"
chmod 644 "$STAGE/module.prop" "$STAGE/config.example.json"
for f in "$STAGE/screen-helper/classes.dex" "$STAGE/dsh-stage.apk"; do [ -f "$f" ] && chmod 644 "$f"; done

python3 - "$STAGE" "$OUT/dsh-go-ksu-$VERSION.zip" <<'PY'
import os, sys, zipfile
stage, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dest, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for base, dirs, files in os.walk(stage):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(base, name)
            arc = os.path.relpath(path, stage)
            info = zipfile.ZipInfo(arc)
            info.external_attr = (os.stat(path).st_mode & 0o777) << 16
            with open(path, 'rb') as f:
                z.writestr(info, f.read(), compress_type=zipfile.ZIP_DEFLATED)
PY

ls -lh "$OUT/dsh-go-ksu-$VERSION.zip" "$STAGE/system/bin/dsh-bridge" "$STAGE/system/bin/dsh-watchdog"
for f in "$STAGE/screen-helper/classes.dex" "$STAGE/dsh-stage.apk" "$STAGE/tools/lsql"; do
  [ -f "$f" ] && ls -lh "$f"
done
sha256sum "$OUT/dsh-go-ksu-$VERSION.zip"
