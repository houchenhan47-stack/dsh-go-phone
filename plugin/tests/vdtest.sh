#!/system/bin/sh
export CLASSPATH=/data/adb/modules/dsh_phone/screen-helper/classes.dex
(
 printf '{"req":1,"op":"start","pkg":"com.android.settings","shortSide":720,"fps":60,"quality":65}\n'
 sleep 3
 printf '{"req":2,"op":"frame"}\n'
 sleep 1
 printf '{"op":"input","input":"down","x":0.5,"y":0.7}\n'
 sleep 0.08
 printf '{"op":"input","input":"move","x":0.5,"y":0.5}\n'
 sleep 0.08
 printf '{"op":"input","input":"move","x":0.5,"y":0.3}\n'
 sleep 0.08
 printf '{"op":"input","input":"up","x":0.5,"y":0.3}\n'
 sleep 1
 printf '{"req":3,"op":"frame"}\n'
 sleep 1
 printf '{"req":4,"op":"stop"}\n'
 sleep 1
) | /system/bin/app_process /system/bin dshvd.DshVdMain > /data/local/tmp/vdtest.out 2>/data/local/tmp/vdtest.err
