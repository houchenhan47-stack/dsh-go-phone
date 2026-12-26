# Release v2.0.1-ksu（KSU 模块 1.4.12）

发布日期：2026-12-26


## 下载（按通道选择）

> GitHub 的 Release 资产**文件名**只接受 ASCII 字符，中文会被平台强制去掉（例如上传 `dsh-go通道.zip` 会被存成 `dsh-go.zip`），所以资产名只能用英文。请按下面的中文说明选择你要的包：

| 我要用的通道 | 下载（中文链接） | 里面有什么 |
| --- | --- | --- |
| **DSH Go 通道（修改版 App 直连电脑）** | [DSH Go 通道.zip](https://github.com/houchenhan47-stack/dsh-go-phone/releases/download/v2.0.0-phonebridge/dsh-go-channel.zip) | DSH Go 修改版 App（`DSH-Go-2.0.0-phonebridge.apk`）+ 虚拟屏保活 LSP 模块（`dsh-stage-release.apk`） |
| **KSU 模块通道（KernelSU 模块直连电脑，不需要装 App）** | [KSU 模块通道.zip](https://github.com/houchenhan47-stack/dsh-go-phone/releases/download/v2.0.1-ksu/ksu-channel.zip) | KernelSU 模块包本身（直接在 KernelSU 里刷，不用解压）；`dsh_phone` 1.4.12，内置虚拟屏保活 LSP 模块 `dsh-stage.apk`，刷入后自动安装 |
| 电脑端 DSH 插件（两条通道都要装） | [dsh-go-phone-1.0.7.tgz](https://github.com/houchenhan47-stack/dsh-go-phone/releases/download/v2.0.0-phonebridge/dsh-go-phone-1.0.7.tgz) | 电脑端插件 `dsh-go-phone` 1.0.7 安装包（含局域网 WS 开关） |


## 组件版本

| 组件 | 版本 | 说明 |
| --- | --- | --- |
| DSH Go 修改版 App | 2.0.0（versionCode 12172115） | 基于官方 v2.0.0，含手机桥、自定义 Web 主机、虚拟屏修复、文件下载、TCP/UDP 隧道、runtime r17 |
| 电脑端插件 `dsh-go-phone` | 1.0.7 | 7 个工具、虚拟屏、文件 job、TCP/UDP 隧道、内置 ADB；新增局域网 WS 地址一键开关 |
| KernelSU 模块 `dsh_phone` | 1.4.12 | root 常驻通道、文件保存、TCP/UDP 隧道、H.264 推流、ADB 自愈 |
| LSPosed 模块 `dsh-stage` | 1.0.10 | 虚拟屏熄屏/锁屏保活（发布包为 release 保守版） |

## 通道与适配

- **App 通道（DSH Go 修改版 App）与 KSU 通道（KernelSU 模块 `dsh_phone`）是完全独立的两条通道**：
  可两条都安装（插件自动发现并优先 KSU，可切换），也可只安装其中任意一条；只刷 KSU 模块时
  不需要安装 App，只装 App 时不刷 KSU 也能用。
- `app-mod/` 与 `app-mod/dsh-go-mod-port-kit-source.zip` 是 **DSH Go 修改版资源包**，用户可据此
  把本插件的 App 侧适配到官方 DSH Go 的最新版本（步骤见 README / `app-mod/README.md`）。

## 发布资产（GitHub Release）

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `dsh-go-channel.zip` | 281,643,680 | `8a28da9505687abf80e1226955b7063da0ebf757a7e157f1a3b3a9d183b2b6a3` |
| `ksu-channel.zip` | 2,748,466 | `23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3` |
| `dsh-go-phone-1.0.7.tgz` | 86,875 | `6ba079854e6b57180c958d515b812a2ff1b45d9f8888406dabb6f828d8401a5e` |

压缩包内容：

| 压缩包 | 内容 |
| --- | --- |
| `dsh-go-channel.zip` | `DSH-Go-2.0.0-phonebridge.apk`（283,643,934 字节，SHA-256 `6bcd0dca9a213e2436f31d53f21f55201657b946ccc7b89682e7adce27afa9f8`）+ `dsh-stage-release.apk`（70,764 字节，SHA-256 `167ec5bd3af548bd6c5f8e19dc66ad3f8e4665b3a9c036c31c86f87749c9afe3`） |
| `ksu-channel.zip` | 就是 KernelSU 模块包本身（zip 根目录即 `module.prop`，不再嵌套 `dsh-go-ksu-*.zip`）；`dsh_phone` 1.4.12，2,748,466 字节，SHA-256 `23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3`；内含 release 变体 `dsh-stage.apk`（70,764 字节） |

## 源码（仓库标签）

- `plugin/`：电脑端插件 `dsh-go-phone` 1.0.7 源码（`npm pack` 即得到 Release 中的
  `dsh-go-phone-1.0.7.tgz`）。
- `ksu-module/`：KernelSU 模块 `dsh_phone` 1.4.12 源码。
- `lsp-module/`：LSPosed 模块 `dsh-stage` 1.0.10 源码（含 lite / release 两个变体构建脚本）。
- `app-mod/`：DSH Go 2.0.0 修改版补丁与源码材料（45 个修改文件 + 全量/per-file 补丁 +
  1.6.1 参考源码 + 构建脚本）；不含官方 DSH Go 完整源码。
- `app-mod/dsh-go-mod-port-kit-source.zip`：最新版修改版资源包源码快照压缩包
  （205 文件，sha256 `4a3603a57e911102e2144afb6711eda02e67ad6ae6007c27acb88172e5ec8a3b`）。
- `MANIFEST.sha256`：仓库内全部文件的校验清单。

APK 签名：Android Debug（证书 SHA-256
`e175c6811128a9f6acf3f8a079d3f1dff0c75a54df9c0f058dae347fd20e97f6`）。
正式分发前建议用自己的 release keystore 重新签名。

发布脱敏：Release 中的 APK 在原构建产物基础上，把 `lib/arm64-v8a/libapp.so` 内嵌的构建机
路径字符串替换为等长占位路径（`/home/xyz/...`），并用同一张 Android Debug 证书按
APK Signature Scheme v2 重新签名（versionName `2.0.0` / versionCode `12172115` /
签名证书指纹不变，可直接覆盖安装手机上已装的同版本；除该条目该字符串外其余文件逐字节一致）。
`dsh-go-ksu-1.4.11.zip` 的 `module.prop` 作者改为 `dsh-go-mod`；`dsh-go-mod-port-kit-source.zip`
同步做了路径占位符化/作者匿名化并重建内部 `MANIFEST.sha256`。

## 变更

### 新增

- 电脑端插件 1.0.7 新增「局域网 WS 地址」一键开关：面板「WS 地址」卡片内开启后在 `0.0.0.0:33513` 提供仅限手机桥路径的 WS 代理，自动列出局域网 `ws://<IP>:33513/dsh-go/phone` 地址，状态持久化并在插件重载后恢复；自动跳过 Linux veth 等虚拟网卡。
- 电脑端插件新增 `phone_send_file`（大文件/文件夹发送、后台 job、自定义保存路径、
  ticket + Range 下载、断线续传）、`phone_tunnel` TCP/UDP、`phone_adb` 内置 ADB 协议、
  `phone_adb_mode` 无弹窗 ADB 开关。
- DSH Go App：手机桥大文件下载与 `saveToPath`、TCP/UDP 隧道、触摸注入与虚拟屏修复。
- KSU 模块 1.4.12：`dsh-stage.apk` 虚拟屏保活 LSPosed 模块随模块包自动安装——开机/刷入后不再等 LSPosed 配置库就先装 APK，按 APK 哈希判断是否需要重装/升级，检测到 LSPosed 后再自动写 enable/scope；`ksu-channel.zip` 改为直接可刷的 KernelSU 模块包（去掉多余的一层嵌套）。
- KSU 模块 1.4.11：`file-offer` 任意路径写入、TCP/UDP 隧道、虚拟屏 H.264 推流、
  ADB key/adbd/TCP 5555 自愈、`dsh-stage` 开机自愈。
- LSPosed 模块 `dsh-stage` 1.0.10：修正 `OWN_DISPLAY_GROUP` 虚拟屏的 `displayGroupId`，
  阻止主屏熄屏/锁屏时休眠虚拟屏。

### 修复

- KernelSU 模块 1.4.11 修复部分设备上 `config.json` 权限 / SELinux 标签异常导致 `dsh-bridge` 报 `config: open /data/adb/dsh-phone/config.json: permission denied`、WebUI 保存目标服务器不生效的问题：启动和保存时自动修复目录/配置文件的属主、权限与标签，写配置改为写回原文件 inode，保存后校验写回并在失败时提示原因。1.4.11 进一步改为通过 `sh` 读取并执行 `set_server.sh`（不依赖脚本可执行位），并在开机时补 `chmod 755`，修复 WebUI 报 `set_server.sh: can't execute: Permission denied` 的问题。1.4.11 修复内置 `dsh-stage` LSPosed 模块自愈不安装的问题：不再依赖 `pm path` 的退出码（部分 ROM 包不存在时仍返回 0），改为检查输出是否为空；并改为仅在检测到 `/data/adb/lspd/config/modules_config.db`（已安装 LSPosed）时才安装/启用该模块，安装失败会记录 `stage apk install failed`。
- 虚拟屏长动画卡顿与触摸注入（App 与插件两端需同步更新）。
- 文件发送在通道切换/短暂断线时自动等待重连并续传。
- 测试夹具与 `test-harness.mjs` 相对路径（可直接从仓库根或 `plugin/` 运行）。

## 安装顺序

1. 升级电脑端插件 `dsh-go-phone` 并重启 DSH；在 profile 中放行
   `exact /dsh-go/phone/download`。
2. 从 `dsh-go-channel.zip` 解压并安装 `DSH-Go-2.0.0-phonebridge.apk`（如签名不一致需先卸载旧版，会清数据）。
3. 需要 root 常驻通道：直接把 `ksu-channel.zip` 刷入（它本身就是模块包，不用解压），填写 `/data/adb/dsh-phone/config.json`
   后重启或 `killall dsh-bridge`。
4. 需要虚拟屏熄屏保活：安装 `dsh-go-channel.zip` 内的 `dsh-stage-release.apk`（或直接使用 KSU zip 内置的 release 版），
   在 LSPosed 中启用并勾选系统框架（KSU 模块自愈会自动完成）。

## 已知问题

- 9882 文件级别的大文件夹发送尚未完成真机端到端验证（3 文件/单文件 mock 回归已通过）。
- `phone_screen` 需要手机端为最新 App 或 KSU 模块；旧版 App 仅支持普通用户档。
- `dsh-stage` 依赖 LSPosed 2.2.2（API 102）与系统方法签名，部分 ROM 会跳过个别 hook。
- 隧道仅支持端口级 TCP/UDP，不支持 ICMP/原始 IP/广播组播。
