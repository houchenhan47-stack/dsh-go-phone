#!/usr/bin/env bash
# 重新合并 l10n、检查并构建 arm64 release APK。
# 用法：bash scripts/build-apk.sh <DSH_GO_SOURCE_DIR>
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "用法: bash $0 <DSH_GO_SOURCE_DIR>" >&2
  exit 2
fi

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$(cd "$1" && pwd)"
APP_DIR="$SRC_DIR/app"
ANDROID_DIR="$APP_DIR/android"

# 查找 Flutter / JDK / Android SDK（可提前 export 覆盖）
if ! command -v flutter >/dev/null 2>&1; then
  for d in $HOME/dev/flutter "$HOME/flutter" /opt/flutter; do
    if [ -x "$d/bin/flutter" ]; then export PATH="$d/bin:$PATH"; break; fi
  done
fi
if [ -z "${JAVA_HOME:-}" ]; then
  for d in $HOME/dev/jdk-17 /usr/lib/jvm/java-17-openjdk-amd64 "$HOME/dev/jdk-17"; do
    if [ -x "$d/bin/java" ]; then export JAVA_HOME="$d"; break; fi
  done
fi
if [ -z "${ANDROID_HOME:-}" ]; then
  for d in $HOME/dev/android-sdk "$HOME/Android/Sdk"; do
    if [ -d "$d/platforms" ]; then export ANDROID_HOME="$d"; break; fi
  done
fi
if [ -z "${ANDROID_SDK_ROOT:-}" ] && [ -n "${ANDROID_HOME:-}" ]; then
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
fi
if ! command -v flutter >/dev/null 2>&1; then echo "找不到 flutter，请加入 PATH" >&2; exit 1; fi
if ! command -v java >/dev/null 2>&1; then echo "找不到 java，请设置 JAVA_HOME" >&2; exit 1; fi
if [ -n "${JAVA_HOME:-}" ]; then export PATH="$JAVA_HOME/bin:$PATH"; fi

# gradle wrapper（2.0 源码树默认被 .gitignore 忽略）
if [ ! -x "$ANDROID_DIR/gradlew" ]; then
  cp "$KIT_DIR/gradle-wrapper/gradlew" "$ANDROID_DIR/gradlew"
  cp "$KIT_DIR/gradle-wrapper/gradlew.bat" "$ANDROID_DIR/gradlew.bat"
  mkdir -p "$ANDROID_DIR/gradle/wrapper"
  cp "$KIT_DIR/gradle-wrapper/gradle-wrapper.jar" "$ANDROID_DIR/gradle/wrapper/gradle-wrapper.jar"
  chmod +x "$ANDROID_DIR/gradlew"
fi

# 运行时资源是否存在
MANIFEST="$SRC_DIR/runtime/out/arm64-v8a/assets/runtime/manifest.json"
if [ ! -f "$MANIFEST" ]; then
  echo "缺少 $MANIFEST，请先运行：bash $KIT_DIR/runtime-fix/fix-runtime.sh \"$SRC_DIR\" <OFFICIAL_APK>" >&2
  exit 1
fi

cd "$APP_DIR"
python3 tool/l10n_merge.py
flutter pub get
flutter analyze lib
flutter build apk --release --flavor arm64 --no-pub

APK="$APP_DIR/build/app/outputs/apk/arm64/release/app-arm64-release.apk"
if [ ! -f "$APK" ]; then
  echo "构建产物未找到: $APK" >&2
  exit 1
fi
echo
echo "APK: $APK"
ls -l "$APK"
sha256sum "$APK"
