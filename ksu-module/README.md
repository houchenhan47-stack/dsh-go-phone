# dsh-go-ksu 模块源码快照（1.4.12）

本目录是手机桥 KSU 独立通道模块的源码，对应 GitHub Releases 中的
`dsh-go-ksu-1.4.12.zip`（sha256 `23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3`，同时以 `ksu-channel.zip` 名字发布，可直接在 KernelSU 刷入）。
虚拟屏 helper 与 LSPosed 保活模块位于同级目录 `../lsp-module/`（旧布局 `stage/` 仍兼容）。

## 主要功能

- `cmd/dsh-bridge/main.go`：手机桥 WebSocket 客户端、命令执行、虚拟屏控制。
- `cmd/dsh-bridge/file.go`：处理 `file-offer`，通过插件下载地址把文件流式写入
  手机上的 `dest`（支持自定义任意路径，默认 `Download/DSH-Go/<name>`）。
- `cmd/dsh-bridge/tunnel.go`：`phone_tunnel` TCP/UDP 隧道；`main.go` 的
  `handleTunnel` 读取并传递 `proto`（`tcp` / `udp`），UDP 使用 65535 字节缓冲。
- `internal/screen/helper.go`：虚拟屏 H.264 推流辅助进程管理。
- `../lsp-module/src/dshvd/DshVdMain.java`：虚拟屏 helper（MediaCodec H.264 + 触摸注入），构建时打包进模块。
- `module/`：KSU 模块脚本与配置示例；`watchdog/watchdog.c`：进程守护。
- `build.sh`：构建模块包；构建时用环境变量指定版本，例如：

```bash
cd ksu-module
VERSION=1.4.12 ./build.sh release   # 先构建 ../lsp-module 生成 dist/dsh-stage-release.apk
```

前置：Go 工具链、Android NDK（`ANDROID_NDK_ROOT`），以及已构建好的
`lsp-module/dist/dsh-stage-release.apk` 与 `lsp-module/screen-helper/classes.dex`。

模块内置的是 **release（保守/发布）版** `dsh-stage`；个人激进版 `lite` 不随发布包分发。

## 与 App 修改版的配合

- 插件端：支持 `phone_send_file`（需在 DSH profile 的 `cordis.patch.yml`
  中将 `exact /dsh-go/phone/download` 加入 `dsh-go-bridge` 的 `openRoutes`）
  与 `phone_tunnel`（`proto: 'tcp' | 'udp'`）。
- App 端：对应 `DSH-Go-2.0.0-phonebridge.apk`（versionCode 12172115+），
  App 通道也实现了文件下载与 TCP/UDP 隧道，不需要 root。
- 完整安装包与配置示例见模块 zip 内的 `config.example.json`、`module.prop` 和
  `service.sh`；安装后模块版本显示为 `1.4.12`。
