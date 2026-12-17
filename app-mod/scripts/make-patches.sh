#!/usr/bin/env bash
# 从已应用的 DSH Go 源码树重新生成精简补丁、per_file 补丁和 modified_files 副本。
# 用法：bash scripts/make-patches.sh <DSH_GO_SOURCE_DIR> <BASELINE_REF> [PATCH_STEM]
# 例：  bash scripts/make-patches.sh /path/to/dsh-go-2.0 v2.0.0 dsh-go-2.0.0-phonebridge
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "用法: bash $0 <DSH_GO_SOURCE_DIR> <BASELINE_REF> [PATCH_STEM]" >&2
  exit 2
fi

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC_DIR="$(cd "$1" && pwd)"
BASE="$2"
STEM="${3:-dsh-go-2.0.0-phonebridge}"

cd "$SRC_DIR"
git add -A app
FULL="$KIT_DIR/patches/$STEM-full.patch"
git diff --no-ext-diff --binary "$BASE" -- app > "$FULL"
[ -s "$FULL" ] || { echo "补丁为空（基线是否正确？）: $BASE" >&2; exit 1; }

rm -rf "$KIT_DIR/patches/per_file"
mkdir -p "$KIT_DIR/patches/per_file"
rm -rf "$KIT_DIR/modified_files"
mkdir -p "$KIT_DIR/modified_files"

git diff --name-only "$BASE" -- app | while IFS= read -r path; do
  [ -n "$path" ] || continue
  [ -f "$path" ] || continue
  key="$(printf '%s' "$path" | sed 's#/#__#g')"
  git diff --no-ext-diff --binary "$BASE" -- "$path" > "$KIT_DIR/patches/per_file/$key.patch"
  mkdir -p "$KIT_DIR/modified_files/$(dirname "$path")"
  cp -a "$path" "$KIT_DIR/modified_files/$path"
done

echo "已生成:"
echo "  完整补丁: $FULL"
echo "  per_file: $(find "$KIT_DIR/patches/per_file" -type f | wc -l) 个"
echo "  modified_files: $(find "$KIT_DIR/modified_files" -type f | wc -l) 个"
echo "校验反向应用:"
git apply --reverse --check "$FULL" && echo "  OK: full patch reverses cleanly"
