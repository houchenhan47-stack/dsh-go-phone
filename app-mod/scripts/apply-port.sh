#!/usr/bin/env bash
# 把本资料包的 App 补丁 + gradle wrapper + 内置 runtime 应用到一份干净的 DSH Go 源码树。
# 用法：bash scripts/apply-port.sh <DSH_GO_SOURCE_DIR> <OFFICIAL_ARM64_APK>
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "用法: bash $0 <DSH_GO_SOURCE_DIR> <OFFICIAL_ARM64_APK>" >&2
  exit 2
fi

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$(cd "$1" && pwd)"
OFFICIAL_APK="$2"
PATCH="$KIT_DIR/patches/dsh-go-2.0.0-phonebridge-full.patch"

[ -f "$OFFICIAL_APK" ] || { echo "找不到官方 APK: $OFFICIAL_APK" >&2; exit 1; }
[ -f "$PATCH" ] || { echo "找不到补丁: $PATCH" >&2; exit 1; }

if ! git -C "$SRC_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "目标目录不是 git 仓库: $SRC_DIR" >&2
  exit 1
fi
if [ -n "$(git -C "$SRC_DIR" status --porcelain)" ]; then
  echo "目标源码树不干净，请先 commit/stash/clean 后再应用：" >&2
  git -C "$SRC_DIR" status --short >&2
  exit 1
fi

echo "[1/3] 应用 App 补丁（基线 v2.0.0）..."
git -C "$SRC_DIR" apply --3way "$PATCH"
echo "补丁应用完成。请检查 git status（如有冲突请对照 modified_files/ 手工合并）。"

echo "[2/3] 补齐 gradle wrapper（官方 2.0 仓库 .gitignore 忽略了 gradlew）..."
ANDROID_DIR="$SRC_DIR/app/android"
if [ ! -x "$ANDROID_DIR/gradlew" ]; then
  cp "$KIT_DIR/gradle-wrapper/gradlew" "$ANDROID_DIR/gradlew"
  cp "$KIT_DIR/gradle-wrapper/gradlew.bat" "$ANDROID_DIR/gradlew.bat"
  mkdir -p "$ANDROID_DIR/gradle/wrapper"
  cp "$KIT_DIR/gradle-wrapper/gradle-wrapper.jar" "$ANDROID_DIR/gradle/wrapper/gradle-wrapper.jar"
  chmod +x "$ANDROID_DIR/gradlew"
  echo "已复制 gradle wrapper。"
fi

echo "[3/3] 从官方 APK 提取内置 runtime ..."
bash "$KIT_DIR/runtime-fix/fix-runtime.sh" "$SRC_DIR" "$OFFICIAL_APK"

echo
echo "完成。下一步：bash \"$KIT_DIR/scripts/build-apk.sh\" \"$SRC_DIR\""
