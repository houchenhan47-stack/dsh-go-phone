#!/system/bin/sh
# 改桥的目标服务器：set_server.sh <ws-endpoint> <token>
# 任意一个留空就保持原值。改完杀掉桥进程，watchdog 会用新配置重连。
CFG=/data/adb/dsh-phone/config.json
EP="$1"
TK="$2"

[ -f "$CFG" ] || exit 1

if [ -n "$EP" ]; then
  sed -i -E "s#(\"endpoint\"[[:space:]]*:[[:space:]]*\")[^\"]*#\1$EP#" "$CFG" || exit 2
fi
if [ -n "$TK" ]; then
  sed -i -E "s#(\"token\"[[:space:]]*:[[:space:]]*\")[^\"]*#\1$TK#" "$CFG" || exit 3
fi

# 只在真的改过配置时重启桥；而且延迟一拍，先把结果回给调用方，
# 免得 WebUI 的这次 exec 跟着桥一起消失。
if [ -n "$EP" ] || [ -n "$TK" ]; then
  nohup sh -c 'sleep 1; pkill -f "dsh-bridge -config"' >/dev/null 2>&1 &
fi

echo "endpoint=$(sed -n 's/.*\"endpoint\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p' "$CFG")"
