#!/system/bin/sh
# 改桥的目标服务器：set_server.sh <ws-endpoint> <token>
# 任意一个留空就保持原值。改完杀掉桥进程，watchdog 会用新配置重连。
#
# 注意：
#   - 不要用 sed -i 直接改 config.json：toybox 的 sed -i 会新建临时文件再
#     rename，可能把 config.json 的 SELinux 标签换掉，桥进程随后报
#     "config: open /data/adb/dsh-phone/config.json: permission denied"。
#   - 这里先把内容写到临时文件，再经已有 inode 写回 config.json（保持
#     属主/权限/标签），最后统一 chown/chmod/restorecon。
#   - 失败时向 stderr 打印原因并返回非 0，WebUI 会据此提示失败。
DATA=/data/adb/dsh-phone
CFG="$DATA/config.json"
EP="$1"
TK="$2"
MODDIR="${0%/*}/.."
[ -d "$MODDIR" ] || MODDIR=/data/adb/modules/dsh_phone

fail() { echo "set_server: $*" >&2; exit 1; }

mkdir -p "$DATA" 2>/dev/null || fail "mkdir $DATA"
chmod 700 "$DATA" 2>/dev/null
chown 0:0 "$DATA" 2>/dev/null
restorecon "$DATA" 2>/dev/null || chcon u:object_r:adb_data_file:s0 "$DATA" 2>/dev/null || true

if [ ! -f "$CFG" ]; then
  cp "$MODDIR/config.example.json" "$CFG" 2>/dev/null || fail "config missing: $CFG"
fi

# 先修复旧配置的属主/权限/标签，桥已经因为标签不可读而卡住时也能救回来。
chown 0:0 "$CFG" 2>/dev/null
chmod 600 "$CFG" 2>/dev/null
restorecon "$CFG" 2>/dev/null || chcon u:object_r:adb_data_file:s0 "$CFG" 2>/dev/null || true

TMP="/data/local/tmp/dsh-phone-cfg.$$"
if ! cp -f "$CFG" "$TMP" 2>/dev/null; then
  TMP="$DATA/.config.$$"
  cp -f "$CFG" "$TMP" 2>/dev/null || fail "cannot read $CFG"
fi
trap 'rm -f "$TMP" "$TMP.n" 2>/dev/null' 0 1 2 15

# sed 替换串里 # 和 & 需要转义。
esc() { printf '%s' "$1" | sed 's/[#&\\]/\\&/g'; }

if [ -n "$EP" ]; then
  E=$(esc "$EP")
  sed -E "s#(\"endpoint\"[[:space:]]*:[[:space:]]*\")[^\"]*#\1$E#" "$TMP" > "$TMP.n" 2>/dev/null || fail "update endpoint failed"
  mv "$TMP.n" "$TMP" || fail "update endpoint failed"
fi
if [ -n "$TK" ]; then
  T=$(esc "$TK")
  sed -E "s#(\"token\"[[:space:]]*:[[:space:]]*\")[^\"]*#\1$T#" "$TMP" > "$TMP.n" 2>/dev/null || fail "update token failed"
  mv "$TMP.n" "$TMP" || fail "update token failed"
fi

# 通过已有 inode 写回，避免替换 inode/标签。
cat "$TMP" > "$CFG" 2>/dev/null || fail "write $CFG failed"
chown 0:0 "$CFG" 2>/dev/null
chmod 600 "$CFG" 2>/dev/null
restorecon "$CFG" 2>/dev/null || chcon u:object_r:adb_data_file:s0 "$CFG" 2>/dev/null || true

# 只在真的改过配置时重启桥；而且延迟一拍，先把结果回给调用方，
# 免得 WebUI 的这次 exec 跟着桥一起消失。
if [ -n "$EP" ] || [ -n "$TK" ]; then
  nohup sh -c 'sleep 1; pkill -f "dsh-bridge -config"' >/dev/null 2>&1 &
fi

sed -n 's/.*"endpoint"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$CFG"
exit 0
