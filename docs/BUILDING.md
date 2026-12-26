# 构建

## 工具链

| 组件 | 需要 | 版本/位置 |
| --- | --- | --- |
| 插件 | Node.js | ≥ 20（开发环境 v26.14.0） |
| App | Flutter + JDK 17 + Android SDK | `$HOME/dev/flutter`、`$HOME/dev/jdk-17`、`$HOME/dev/android-sdk` |
| LSPosed 模块 | JDK 17 + Android SDK **platform-36** + **build-tools 36.0.0** | 无 Gradle；`aapt2`/`d8`/`apksigner`/`zipalign` |
| KSU 模块 | Go + Android NDK `28.2.13676358` | cgo 以 NDK clang 交叉编译 arm64 |

## 1. 插件

```sh
node --check plugin/lib/index.js
node --check plugin/lib/adb-wire.js
node --check plugin/client/client.js
# 协议回归（mock 手机 + 帧夹具）
npm install --no-save ws@8
DSH_WS_MODULE=$PWD/node_modules/ws/index.js node plugin/tests/test-harness.mjs
```

`test-harness.mjs` 读取 `plugin/tests/fixtures/vdtest.out`（真实 dshvd 录制的帧），
校验 hello/权限仲裁、虚拟屏 start/sync/forward、触摸注入、HTTP tap、resync、pong、stop。

```sh
DSH_WS_MODULE=$PWD/node_modules/ws/index.js node plugin/tests/test-send-file.mjs  # 文件夹 → 手机 job（3 文件）
DSH_WS_MODULE=$PWD/node_modules/ws/index.js node plugin/tests/test-tunnel.mjs     # phone_tunnel 工具：TCP + UDP 环回
DSH_WS_MODULE=$PWD/node_modules/ws/index.js node plugin/tests/test-lan.mjs        # 局域网 WS 开关：代理、鉴权、关闭、持久化恢复
```

## 2. DSH Go 修改版 App

基线：官方 DSH Go `v2.3.3`，commit `da15c4d81b3c56b58c070838898fcb7a3df33d73`。

```sh
git clone <official dsh-go repo> /path/to/dsh-go-2.0
cd /path/to/dsh-go-2.0
git checkout da15c4d81dc13aaec5f3e96c2fbe6e873042e27c
bash /path/to/dsh-go-phone/app-mod/scripts/apply-port.sh /path/to/dsh-go-2.0 /path/to/dsh-go-2.3.3-official.apk
# 编译
cd /path/to/dsh-go-2.0/app
export JAVA_HOME=$HOME/dev/jdk-17
export PATH=$HOME/dev/flutter/bin:$HOME/dev/jdk-17/bin:$PATH
export ANDROID_HOME=$HOME/dev/android-sdk
export ANDROID_SDK_ROOT=$HOME/dev/android-sdk
python3 tool/l10n_merge.py
flutter pub get
flutter build apk --release --flavor arm64 --no-pub
```

- `apply-port.sh` 会校验干净 worktree、`git apply --3way` 完整补丁、补 Gradle
  wrapper、调用 `fix-runtime.sh` 补齐 runtime 资产（从官方 APK 提取 `assets/runtime/*`
  和 4 个 proot `.so`）。
- 官方 APK 校验值见 `app-mod/runtime-fix/official-2.0.0.sha256`。
- 必须用 `flutter build apk --release --flavor arm64 --no-pub`；直接调用 `gradlew`
  会导致 versionName 变成 `1.0`。
- 成功产物的 versionCode 应为 `12270049`；若升级 Flutter 后 versionCode 变化，需更新
  README/Release 记录，并在 Release 校验更新后的 sha256。
- 更详细移植步骤与文件清单见 [`app-mod/README.md`](../app-mod/README.md)。
- **不要事后改字节做“脱敏”**：Flutter 会把 `-Dflutter.dart_plugin_registrant=<URI>`（路径在开发机 home 下）编进 `libapp.so`，引擎启动时按该 URI 找 Dart 插件注册库。若发布前对 `libapp.so` 做字符串字节替换，会改坏这个 URI，`shared_preferences` 等插件全部 `MissingPluginException`（表现为设置存不上、手机桥开关灰色/点了不生效）。正确做法是**在中性路径下构建**（复制源码到不含用户名的目录后再 `flutter build apk --release --flavor arm64 --no-pub`），产物本来就没有开发机路径。
- `app/pubspec.yaml` 的 `dependency_overrides: shared_preferences_android: 2.5.4` 必须保留（官方 2.3.3 就是 2.5.4；2.5.5 的 native interop 实现与本 App 引擎不兼容，同样会 `MissingPluginException`）。

> 也可以直接使用最新版修改版资源包的源码压缩包
> `app-mod/dsh-go-mod-port-kit-source.zip`（275 文件，已脱敏并重建 MANIFEST）：
> `unzip app-mod/dsh-go-mod-port-kit-source.zip -d /path/to/kit` 后即可得到
> `dsh-go-mod-port-kit/` 目录；完整版 full 包（含 `release/` 二进制）由该目录 +
> Release 中的 APK / KSU zip 组成。

## 3. LSPosed 模块 `dsh-stage`

```sh
cd lsp-module
./build.sh release   # -> dist/dsh-stage-release.apk（默认/发布用，范围收窄）
./build.sh lite      # -> dist/dsh-stage-lite.apk（个人激进版，全量 hook，不发布）
```

`build.sh` 会生成 `src/com/dshgo/stage/BuildConfig.java`，随后
`javac --release 17` → `d8 --min-api 34` → `aapt2 link` → `jar --update` →
`zipalign` → `apksigner`（`debug.jks` / 口令 `android`，该文件不入库）。

`screen-helper/classes.dex` 是 `dshvd` helper（Java 源码在 `src/dshvd/`），构建 KSU
模块时需要它，已随仓库提供。

## 4. KernelSU 模块 `dsh_phone`

先在 `lsp-module` 构建出 `dist/dsh-stage-release.apk`，再：

```sh
cd ksu-module
VERSION=1.4.12 ./build.sh release
# -> build/dsh-go-ksu-1.4.12.zip
```

- `build.sh` 默认读取同级 `../lsp-module/`（旧布局 `stage/` 也兼容）。
- 依赖 Go、NDK（`ANDROID_NDK_ROOT`）与 `lsp-module` 的产物。
- 打包内容：`module/`（`module.prop`、`service.sh`、`post-fs-data.sh`、`uninstall.sh`、
  `webroot/`、`tools/set_server.sh`）、`system/bin/dsh-bridge`、`system/bin/dsh-watchdog`、
  `screen-helper/classes.dex`、`tools/lsql`、`dsh-stage.apk`、`config.example.json`。
- 模块 `version=` 字段必须与 `VERSION` 一致（发布版本 1.4.12）。

## 5. 一次性打包发布物

App APK 不在本仓库构建产物中自动发布；KSU zip 与 LSPosed APK 分别由上述脚本产出。
把手机侧产物按通道打包成两个压缩包，再连同电脑端插件 tgz 一起作为 Release 资产：

```sh
cd release-v2.3.3-phonebridge
zip -6 -j 'dsh-go-channel.zip' DSH-Go-2.3.3-phonebridge.apk dsh-stage-release.apk
cp 'dsh-go-ksu-1.4.12.zip' 'ksu-channel.zip'   # KSU 通道包就是模块包本身，不再套一层
sha256sum 'dsh-go-channel.zip' 'ksu-channel.zip' dsh-go-phone-1.0.7.tgz > SHA256SUMS
```

`dsh-go-channel.zip` 只放 App 通道产物（DSH Go APK + `dsh-stage-release.apk`）；
`ksu-channel.zip` 就是 KSU 模块 zip 本身（模块内已集成 release 版 `dsh-stage.apk` 与 `tools/lsql`，可直接在 KernelSU 中刷入，无需再套一层压缩）。
复制到 GitHub Release 前，用 `sha256sum` 更新 `README.md` 与 `RELEASE_NOTES.md` 中的校验值。
