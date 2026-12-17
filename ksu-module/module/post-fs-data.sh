#!/system/bin/sh
# Runs at the post-fs-data stage, i.e. BEFORE adbd starts. This ordering is the
# whole point: adbd reads /data/misc/adb/adb_keys exactly once, at start-up, so
# a key written later (service.sh / late_start) is only picked up after the next
# restart, and every client in between gets "允许 USB 调试吗？".
MODDIR=${0%/*}
DATA="$MODDIR"
KEYS=/data/misc/adb/adb_keys
LOG="$DATA/adb-heal.log"
MODE_FILE="$MODDIR/adb-mode"

log() { echo "$(date) post-fs-data: $*" >>"$LOG" 2>/dev/null; }

# ── adb_keys hygiene（不写入任何密钥）──────────────────────────────────────
# 这里刻意 **不** 打包、也不写入任何 adb 公钥：模块要分发给别人的设备，
# 带上作者的 key 等于给每台装了它的手机开一道后门。
# 所以只做一件事——把 *用户自己的* adb_keys 修成 adbd 能读的样子：
# adbd 以 uid shell 运行，system:system 0640 它读不到，key 列表为空，
# 每次连接都会弹「允许 USB 调试吗」。owner/mode/SELinux label 三者必须都对。
KEYS=/data/misc/adb/adb_keys
if [ -f "$KEYS" ]; then
	chown 1000:2000 /data/misc/adb "$KEYS" 2>/dev/null
	chmod 0770 /data/misc/adb 2>/dev/null
	chmod 0640 "$KEYS" 2>/dev/null
	chcon u:object_r:adb_keys_file:s0 "$KEYS" 2>/dev/null
	chcon u:object_r:adb_keys_file:s0 /data/misc/adb 2>/dev/null
	log "adb_keys kept ($(wc -l <"$KEYS" 2>/dev/null) lines, $(stat -c '%U:%G %a' "$KEYS" 2>/dev/null))"
fi

# ── adbd: the switch decides how much is exposed ─────────────────────────────
# off (default) is the shipped state: no TCP listener at all, so nothing off the
# device can reach adbd and the prompt question never arises. on opens 5555 and
# turns the key check off, which is the mode that must not prompt.
# service.adb.root is deliberately not forced: a root adbd is what made the key
# list unreadable for system_server, and the secured path does not need it.

# ── the experimental switch ───────────────────────────────────────────────────
# adb-mode is "on" only when the user explicitly turned on the no-prompt mode
# from the desktop plugin. Default (missing / "off") keeps adbd's key check on,
# so the phone behaves like stock: known keys pass, unknown keys prompt.
MODE=$(tr -d '\r\n' <"$MODE_FILE" 2>/dev/null)
case "$MODE" in
on)
	# 5555 open + key check off: any client that can reach the port is accepted,
	# so the prompt can never appear. Reachability is the boundary, which is why
	# the switch defaults to off and is meant to be turned on only while needed.
	/data/adb/ksu/bin/resetprop ro.adb.secure 0 2>/dev/null || resetprop ro.adb.secure 0 2>/dev/null
	setprop service.adb.tcp.port 5555
	log "adb-mode=on (5555 open, ro.adb.secure=0, no key check)"
	;;
*)
	# Closed by default: no TCP listener means no exposure and no prompt. The
	# bridge's real-adb channel is unavailable until the switch is turned on.
	/data/adb/ksu/bin/resetprop ro.adb.secure 1 2>/dev/null || resetprop ro.adb.secure 1 2>/dev/null
	setprop service.adb.tcp.port ""
	log "adb-mode=off (5555 closed, ro.adb.secure=1)"
	;;
esac
