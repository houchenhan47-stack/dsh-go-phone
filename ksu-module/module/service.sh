#!/system/bin/sh
# KernelSU late_start service: start the phone bridge supervisor and keep the
# dsh-stage LSPosed module installed/enabled across reinstalls and ROM updates.
MODDIR=${0%/*}
DATA=/data/adb/dsh-phone
CONFIG="$DATA/config.json"

umask 077
mkdir -p "$DATA" 2>/dev/null
chmod 700 "$DATA" 2>/dev/null
chown 0:0 "$DATA" 2>/dev/null

if [ ! -f "$CONFIG" ]; then
  cp "$MODDIR/config.example.json" "$CONFIG" 2>/dev/null
fi

# ---- config ownership / mode / SELinux label ----------------------------
# The bridge runs from the KSU service domain and opens config.json itself.
# Some devices end up with config.json replaced by another domain (WebUI save,
# file manager, module reinstall) with a label/owner that domain cannot read,
# which shows up as:
#   config: open /data/adb/dsh-phone/config.json: permission denied
# Repair it on every boot and never replace the file with a temp-file rename.
config_repair() {
  [ -d "$DATA" ] || return 0
  chown 0:0 "$DATA" 2>/dev/null
  chmod 700 "$DATA" 2>/dev/null
  restorecon "$DATA" 2>/dev/null || chcon u:object_r:adb_data_file:s0 "$DATA" 2>/dev/null || true
  [ -f "$CONFIG" ] || return 0
  chown 0:0 "$CONFIG" 2>/dev/null
  chmod 600 "$CONFIG" 2>/dev/null
  restorecon "$CONFIG" 2>/dev/null || chcon u:object_r:adb_data_file:s0 "$CONFIG" 2>/dev/null || true
}

# ---- config sanity ------------------------------------------------------
# The example file ships a placeholder host, and an old desktop-side edit left
# some phones on wss:// while the nrtun tunnel only serves plain HTTP. Both
# cases make the bridge dial a host that can never answer, so repair them.
config_heal() {
  [ -f "$CONFIG" ] || return
  # 别在这里代填任何人的域名。占位符就让它留着，由用户在自己那台机器的
  # WebUI「服务器」里填；只有 wss->ws 的降级修补是普适的（nrtun 只服明文）。
  # 写入时经过已有 inode（cat > config），不保留 sed -i 的临时文件 rename，
  # 避免把 config.json 的 SELinux 标签/属主换掉。
  TMP="$DATA/.config.heal.$$"
  if sed 's#^  *"endpoint": *"wss://#  "endpoint": "ws://#' "$CONFIG" > "$TMP" 2>/dev/null; then
    cat "$TMP" > "$CONFIG" 2>/dev/null || true
  fi
  rm -f "$TMP" 2>/dev/null
  config_repair
}

# ---- adb over TCP + key authorization ----------------------------------
# Everything the desktop needs to fall back to plain `adb connect` when the ws
# bridge is down. Runs on every boot so a fresh ROM or a wiped key file heals.
adb_heal() {
  # 不写入任何 key（理由见 post-fs-data.sh）：模块要分发给别人的设备，
  # 打包作者的 adbkey 等于给每台装了它的手机开一道后门。
  # 这里只把 *用户自己的* adb_keys 修成 adbd（uid shell）读得到的样子，
  # 再把 adbd 按 adb-mode 拉起或关掉。
  KEYS=/data/misc/adb/adb_keys
  LOG="$DATA/adb-heal.log"
  if [ -f "$KEYS" ]; then
    chown 1000:2000 /data/misc/adb "$KEYS" 2>/dev/null
    chmod 0640 "$KEYS" 2>/dev/null
    chcon u:object_r:adb_keys_file:s0 "$KEYS" 2>/dev/null
  fi

  MODE=$(cat "$MODDIR/adb-mode" 2>/dev/null || echo off)
  if [ "$MODE" = "on" ]; then
    RESETPROP=/data/adb/ksu/bin/resetprop
    [ -x "$RESETPROP" ] || RESETPROP=resetprop
    "$RESETPROP" ro.adb.secure 0 2>/dev/null
    "$RESETPROP" service.adb.tcp.port 5555 2>/dev/null || setprop service.adb.tcp.port 5555 2>/dev/null
    setprop ctl.restart adbd 2>/dev/null
    echo "$(date) adb_heal: mode=on, adbd restarted with 5555 / secure=0" >>"$LOG"
  else
    echo "$(date) adb_heal: mode=off, 5555 stays closed" >>"$LOG"
  fi
}

# adb_keys permission guard -----------------------------------------------
# When Android's own "允许 USB 调试吗？" dialog accepts a key it rewrites
# /data/misc/adb/adb_keys as system:system, which adbd (uid shell) can no longer
# read. Its in-memory list stays empty, so *every* new connection pops the dialog
# again - the endless-prompt loop. Repair the owner and restart adbd once so the
# list is loaded from a file that is actually readable.
adb_keys_watch() {
  KEYS=/data/misc/adb/adb_keys
  LOG="$DATA/adb-heal.log"
  while true; do
    if [ -f "$KEYS" ]; then
      OWNER=$(stat -c '%U:%G' "$KEYS" 2>/dev/null)
      MODE=$(stat -c '%a' "$KEYS" 2>/dev/null)
      if [ "$OWNER" != "system:shell" ] || [ "$MODE" != "640" ]; then
        chown system:shell "$KEYS" 2>/dev/null
        chmod 640 "$KEYS" 2>/dev/null
        echo "$(date) adb_keys repaired: $OWNER $MODE -> system:shell 640" >>"$LOG"
        # adbd runs as root (service.adb.root=1), so a repaired owner is enough —
        # restarting it here would drop every live session and pop the dialog
        # again, which is exactly the loop this guard exists to break.
      fi
      DOWNER=$(stat -c '%U:%G' /data/misc/adb 2>/dev/null)
      [ "$DOWNER" = "system:shell" ] || chown system:shell /data/misc/adb 2>/dev/null
    fi
    sleep 5
  done
}

config_repair
config_heal
(adb_heal) &
(adb_keys_watch) &

chmod 755 "$MODDIR/system/bin/dsh-watchdog" "$MODDIR/system/bin/dsh-bridge" 2>/dev/null
chmod 755 "$MODDIR/tools/lsql" "$MODDIR/tools/set_server.sh" 2>/dev/null
chmod 644 "$MODDIR/screen-helper/classes.dex" "$MODDIR/dsh-stage.apk" 2>/dev/null

# The virtual display now gets its own power group (LSPosed module dsh-stage),
# so the helper must not force-wake the physical panel: keep "none" across boots.
# full | lockonly | wakeonly | none - see ScreenHelperMain.ensureDisplayPowerOn.
echo none > /data/local/tmp/dsh-screen-power-mode
chmod 644 /data/local/tmp/dsh-screen-power-mode 2>/dev/null

export DSH_KSU_DIR="$MODDIR"
export DSH_KSU_CONFIG="$CONFIG"
export DSH_KSU_WATCHDOG_LOG="$DATA/watchdog.log"

# ---- dsh-stage self-heal ------------------------------------------------
# The module ships dsh-stage.apk (the LSPosed module that keeps the virtual
# display alive). It is installed on every boot whenever the phone's copy is
# missing or differs from the bundled one - this runs even when LSPosed is not
# installed, so flashing the KSU module always installs the LSP module. When
# LSPosed's DB exists the enable/scope rows are repaired too.
stage_heal() {
  LOG="$DATA/stage-heal.log"
  STAGE_PKG=com.dshgo.stage
  DB=/data/adb/lspd/config/modules_config.db
  LSQL="$MODDIR/tools/lsql"
  APK="$MODDIR/dsh-stage.apk"

  i=0
  while [ "$(getprop sys.boot_completed 2>/dev/null)" != "1" ] && [ "$i" -lt 150 ]; do
    sleep 2
    i=$((i + 1))
  done
  sleep 5

  # 1) 安装 dsh-stage.apk，不依赖 LSPosed 是否已装（普通 APK 先落地，LSPosed
  #    装上后即可识别）。部分 ROM 的 `pm path` 在包不存在时也返回 0，所以
  #    判断输出是否为空，不能看退出码。
  if [ ! -f "$APK" ]; then
    echo "$(date) $APK missing" >>"$LOG"
    return
  fi
  apk_hash() {
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum "$1" 2>/dev/null | cut -d' ' -f1
    else
      echo "size:$(stat -c %s "$1" 2>/dev/null)"
    fi
  }
  SRC_HASH=$(apk_hash "$APK")
  APKPATH=$(pm path "$STAGE_PKG" 2>/dev/null | sed -n 's/^package://p' | head -1)
  NEED_INSTALL=1
  if [ -n "$APKPATH" ] && [ -f "$APKPATH" ]; then
    DST_HASH=$(apk_hash "$APKPATH")
    [ -n "$SRC_HASH" ] && [ "$SRC_HASH" = "$DST_HASH" ] && NEED_INSTALL=0
  fi
  if [ "$NEED_INSTALL" = "1" ]; then
    n=0
    while [ "$n" -lt 5 ]; do
      echo "$(date) installing $STAGE_PKG (try $((n + 1)))" >>"$LOG"
      pm install -r -d "$APK" >>"$LOG" 2>&1
      sleep 2
      APKPATH=$(pm path "$STAGE_PKG" 2>/dev/null | sed -n 's/^package://p' | head -1)
      if [ -n "$APKPATH" ] && [ -f "$APKPATH" ] && [ "$(apk_hash "$APKPATH")" = "$SRC_HASH" ]; then
        break
      fi
      n=$((n + 1))
      sleep 5
    done
    if [ -n "$APKPATH" ] && [ "$(apk_hash "$APKPATH")" != "$SRC_HASH" ]; then
      echo "$(date) stage apk hash still differs after install" >>"$LOG"
    fi
  fi
  if [ -z "$APKPATH" ]; then
    echo "$(date) stage apk install failed; skip" >>"$LOG"
    return
  fi

  # 2) 没装 LSPosed（DB 不存在）就到此为止，APK 已装但不会被启用。
  j=0
  while [ ! -f "$DB" ] && [ "$j" -lt 90 ]; do
    sleep 2
    j=$((j + 1))
  done
  if [ ! -f "$DB" ]; then
    echo "$(date) lsposed db missing; apk installed at $APKPATH" >>"$LOG"
    return
  fi

  # 3) enable + scope rows (LSPosed 2.2.x schema)
  [ -x "$LSQL" ] || { echo "$(date) lsql missing" >>"$LOG"; return; }
  k=0
  while [ "$k" -lt 10 ]; do
    "$LSQL" "$DB" "insert or replace into modules(module_pkg_name,apk_path) values('$STAGE_PKG','$APKPATH');" >>"$LOG" 2>&1
    "$LSQL" "$DB" "insert or replace into modules_state(module_pkg_name,user_id,enabled,scope_request_blocked) values('$STAGE_PKG',0,1,0);" >>"$LOG" 2>&1
    "$LSQL" "$DB" "insert or replace into scope(module_pkg_name,app_pkg_name,user_id) values('$STAGE_PKG','system',0);" >>"$LOG" 2>&1
    if "$LSQL" "$DB" "select enabled from modules_state where module_pkg_name='$STAGE_PKG' and user_id=0;" 2>/dev/null | grep -q '^1'; then
      echo "$(date) stage heal ok apk=$APKPATH" >>"$LOG"
      return
    fi
    k=$((k + 1))
    sleep 3
  done
  echo "$(date) stage heal failed after retries" >>"$LOG"
}

(stage_heal) &

# adbd runs with ro.adb.secure=0 (see post-fs-data.sh), so anyone who reaches
# port 5555 gets a root shell. Keep it on loopback only.
if command -v iptables >/dev/null 2>&1; then
  iptables -C INPUT -p tcp --dport 5555 ! -i lo -j DROP 2>/dev/null || \
    iptables -I INPUT -p tcp --dport 5555 ! -i lo -j DROP 2>/dev/null
fi

# The C supervisor holds a flock, so a second invocation exits immediately.
if ! pidof dsh-watchdog >/dev/null 2>&1; then
  nohup "$MODDIR/system/bin/dsh-watchdog" >>"$DATA/watchdog.out" 2>&1 &
fi
