# dsh-stage — LSPosed module: virtual display survives screen-off / keyguard

Package `com.dshgo.stage`, entry `com.dshgo.stage.StageModule`, built for
**LSPosed 2.2.2 (libxposed API 102)**, scope `system`, injected into `system_server`.

## Why

On Android 17 (ColorOS 17.0.0.107, OnePlus 15T) a virtual display created with
`VIRTUAL_DISPLAY_FLAG_OWN_DISPLAY_GROUP` still lands in the default display group:

```
DisplayDeviceInfo{"dsh-background" ... FLAG_OWN_DISPLAY_GROUP ...}
    displayGroupId 0        <- should be 1
```

`LogicalDisplayMapper.assignDisplayGroupIdLocked(boolean,boolean,String,boolean,Integer,int)`
short-circuits to the layout `decidedGroupId` (0 = primary) when the group name is
empty and `separate_timeouts` is on. Physical panel off → default group asleep →
the virtual display is switched off with it.

## Two builds

| | `lite` (personal) | `release` (publishable) |
|---|---|---|
| mapper `assignDisplayGroupIdLocked` | force `decidedGroupId -1` for **every** own-group / empty-name display | same, but only while `updateDisplayGroupLocked()` is processing a display whose name starts with `dsh` |
| `DisplayContent.shouldSleep()` | `false` for `displayId >= 1` | `false` only for our display ids |
| `PowerManagerService` `sleep/dozePowerGroupLocked` | skip every `groupId >= 1` | skip only the `PowerGroup` that contains one of our displays |
| version adaptation | — | no `PowerGroup` class (Android < 16) ⇒ PMS stage skipped automatically; missing mapper signature ⇒ logged and skipped |
| logging | rate-limited (`skipped for group N`, 30 s) | same + `persist.sys.dshstage.verbose=true` for full logs |

Hook counts on the test device (SDK 37):

```
lite    system_server hooks: functional=5 context=0   (mapper 1, shouldSleep 1, PMS 3)
release system_server hooks: functional=5 context=1   (same + mapper context hook)
```

### Why `lite` is not just mapper + shouldSleep

Measured on the test device: with **only** the mapper fix and `shouldSleep -> false`,
`KEYCODE_SLEEP (223)` still drove power group 1 to `wakefulness 0` and the virtual
display to `state OFF` while the main group was `DOZE_SUSPEND`. The ROM explicitly
sleeps the non-default group, so at least a minimal PMS guard is required.
Adding `skip groupId >= 1` in `sleep/dozePowerGroupLocked` makes group 1 stay
`wakefulness 1`, virtual display `state ON`, frames and taps still working while
the main screen is off.

`goToSleep()` alone only targets `isDefaultOrAdjacentGroup()` groups, but
`goToSleepWithDisplayId(INVALID_DISPLAY)` and `forceSuspendInternal` iterate all
groups — that is why the release build keeps the guard, narrowed to our group.

## Build

No Gradle, cmdline tools only (JDK 17, build-tools 36.0.0):

```sh
./build.sh lite      # -> dist/dsh-stage-lite.apk
./build.sh release   # -> dist/dsh-stage-release.apk
```

`build.sh` generates `src/com/dshgo/stage/BuildConfig.java` (`LITE`, `VARIANT`),
then `javac --release 17` → `d8 --min-api 34` → `aapt2 link` → `jar --update`
(dex + `meta/META-INF`) → `zipalign` → `apksigner` (debug.jks / pass: android).

## Install

```sh
adb push dist/dsh-stage-release.apk /data/local/tmp/
adb shell su -c 'pm install -r /data/local/tmp/dsh-stage-release.apk'
# LSPosed manager -> 模块 -> dsh-stage -> enable, scope: 系统框架
adb reboot
```

如果管理器里不显示 / 勾不上（重装 APK 会清掉 LSPosed 的启用行），见文末「启用 / 排障」。

## Verify

```sh
L=$(ls -t /data/adb/lspd/log/modules_*.log | head -1)
grep -a -E 'module loaded|system_server hooks|mapper candidate' "$L" | tail -3
# module loaded: process=system systemServer=true variant=release
# system_server hooks: functional=5 context=0 sdk=37

dumpsys display | grep -oE 'DisplayInfo\{"dsh-background"[^}]*displayGroupId [0-9]+'
# displayGroupId 1

input keyevent 223 && sleep 5
dumpsys power | grep -A1 'Wakefulness Session Power Group' | grep -E 'Power Group|current wakefulness'
# group 0 -> 3 (DOZE_SUSPEND), group 1 -> 1 (AWAKE)
dumpsys display | grep -E 'DisplayDeviceInfo\{"dsh-background"' | grep -o 'state [A-Z_]*'
# state ON
```

## KSU 模块配套（开机自愈）

同级 `../ksu-module/module/service.sh` 在 late_start 阶段：

1. 继续写 `/data/local/tmp/dsh-screen-power-mode=none`（helper 不再强亮物理屏）；
2. `stage_heal()` 等 `sys.boot_completed=1` 后：
   - `pm path com.dshgo.stage` 不存在时用模块内置的 `dsh-stage.apk` 安装；
   - 用模块内置 `tools/lsql`（NDK 编译，dlopen `/system/lib64/libsqlite.so`）把
     `modules` / `modules_state` / `scope` 三行按当前 `pm path` 写回；
   - 结果写 `/data/adb/dsh-phone/stage-heal.log`（成功为 `stage heal ok apk=...`）。

KSU zip 由同级 `../ksu-module/build.sh` 生成，第一个参数选 LSPosed 模块变体（默认 `release` 保守版），
第二个参数可选 DSH Go APK 路径：

```sh
cd ksu-module
./build.sh release   # 默认；个人激进版可用 lite
# -> build/dsh-go-ksu-1.4.12.zip（含 dsh-stage.apk、tools/lsql、新 service.sh）
```

发布产物（GitHub Releases，不提交进 git）：

| 文件 | sha256 |
| --- | --- |
| `dsh-stage-lite.apk` | `c0c71916e1fd399e0eeca30a3b8cd1d048670c95c7730fb7f244f4aacaca99bd` |
| `dsh-stage-release.apk` | `167ec5bd3af548bd6c5f8e19dc66ad3f8e4665b3a9c036c31c86f87749c9afe3` |
| `dsh-go-ksu-1.4.12.zip`（发布名 `ksu-channel.zip`） | `23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3` |

## 启用 / 排障（LSPosed 2.2.2，无管理器 UI 时）

重装 APK 会让 LSPosed 丢掉模块的启用状态与作用域（`/data/adb/lspd/config/modules_config.db`
里的 `modules_state` / `scope` 行被删），管理器「模块」页也不会再列出它。可手工写回：

```sql
insert or replace into modules_state(module_pkg_name,user_id,enabled,scope_request_blocked)
  values('com.dshgo.stage',0,1,0);
insert or replace into scope(module_pkg_name,app_pkg_name,user_id)
  values('com.dshgo.stage','system',0);
```

手机没有 sqlite3 CLI 时用 `tools/lsql <db> "<sql>"`。改完重启，日志应出现
`system_server hooks: functional=5`。正常走 KSU 开机自愈时无需手工执行。
