#!/system/bin/sh
# Best-effort cleanup; the module directory itself is removed by the manager.
pkill -f dsh-watchdog 2>/dev/null
pkill -f dsh-bridge 2>/dev/null
pkill -f ScreenHelperMain 2>/dev/null
rm -rf /data/adb/dsh-phone
