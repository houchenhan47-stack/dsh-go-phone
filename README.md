# DSH Go 手机桥（dsh-go-phone）

把电脑端的 **DeepSeek Harness（DSH）** 与一台安卓手机通过 WebSocket 直连：
在 DSH 里执行手机 shell、看虚拟屏并注入触控、把电脑文件/文件夹拖拽发到手机、
转发 TCP/UDP 端口，以及通过 KernelSU 模块获得不依赖 App 的 root 常驻通道。

> **连接手机有两种通道**：**KernelSU 模块 `dsh_phone`（ksu 通道）** 或 **DSH Go 修改版 App（app 通道）**，两者互相独立，可以任选其一，也可以同时安装。
>
> **户外 / 公网使用**：本插件不内置公网穿透或中继服务，手机侧始终主动连接电脑侧 `/dsh-go/phone` WebSocket。要在户外或公网使用，电脑需要拥有**公网 IP**，或自行配置**内网穿透 / 反向代理**（如 frp、Cloudflare Tunnel、Tailscale / WireGuard、Nginx 等），让手机能访问到电脑的 WS 地址（公网 HTTPS 反代用 `wss://`）。两者都没有时，只能在**同一局域网**内使用：在面板「WS 地址」卡片打开「**局域网 WS 地址**」开关（1.0.7+），把生成的 `ws://<电脑局域网IP>:33513/dsh-go/phone` 填入手机端「远程主机 → 手机桥 → 自定义 WS 地址」。

> **这是一个 DeepSeek Harness（DSH）插件项目**：`plugin/` 就是可直接装进 DSH 的电脑端插件
> `dsh-go-phone`（在 DSH 侧边栏提供「手机桥」面板，并向 agent 暴露 7 个工具）；
> 其余组件都是为这个 DSH 插件服务的手机端配套，围绕 **DSH Go v2.0.0** 修改：
> DSH Go 修改版 App、KernelSU 模块 `dsh_phone`、LSPosed 模块 `dsh-stage`（虚拟屏熄屏保活，可选）。

> ### App 通道与 KSU 通道互相独立
>
> 手机侧的 **DSH Go 修改版 App**（`app` 通道）与 **KernelSU 模块 `dsh_phone`**（`ksu` 通道）
> 是**两条完全独立的连接通道**，共用同一个 `/dsh-go/phone` WebSocket 协议：
>
> - **两条都装**：可同时在线，插件自动发现并优先使用 KSU 通道；KSU 提供 root 常驻通道，
>   App 侧仍保留 Shizuku / ADB / 普通用户档，可随时在两条通道之间切换。
> - **只装其中任意一条**：只装 App 不刷 KSU 也能用（按 App 的权限档执行）；
>   只刷 KSU 模块则**完全不需要安装 App**（KSU 通道固定 root）。
>
> 两条通道互不依赖：不装 App 不影响 KSU 通道，不刷 KSU 不影响 App 通道。
>
> **远程 / 公网使用**：两条通道都是手机主动连接电脑的 `/dsh-go/phone` WebSocket，插件本身不提供公网穿透或中继。户外/公网使用需要**电脑有公网 IP** 或自备**内网穿透 / 反向代理**（frp、Cloudflare Tunnel、Tailscale / WireGuard 等）；否则只能在局域网内使用——开启面板上的「局域网 WS 地址」开关后，把生成的 `ws://<电脑局域网IP>:33513/dsh-go/phone` 填到手机端「远程主机 → 手机桥 → 自定义 WS 地址」即可（同一 Wi-Fi/局域网）。

> **界面截图**：手机桥面板长图（截于 1.0.6，1.0.7 新增的「局域网 WS 地址」开关未包含在图中）—— 从上到下依次是设备连接、连接密码、本机 ws 地址、KSU 模块（无弹窗 ADB / USB 调试 / 无线调试）、发送文件到手机、虚拟屏（虚拟屏输入框与应用列表）、最近命令；设备型号/系统/设备 ID、真实连接地址、文件占位路径、已安装应用列表与侧栏工作区均已模糊处理：
>
> ![手机桥面板](docs/screenshots/panel.png)

## 功能一览

- **手机桥 WebSocket**：`/dsh-go/phone`，手机主动连接电脑（同局域网可用面板一键生成的局域网地址），支持 `app`（DSH Go App）与
  `ksu`（KernelSU 模块）两条通道，自动仲裁、KSU 优先、断线自动切换。
- **远程执行 `phone_exec`**：在手机执行 shell，支持 root / Shizuku / ADB / 普通用户档位。
- **真 ADB `phone_adb`**：插件内置 ADB 协议客户端（RSA 认证、shell、pull/push），
  直连 KSU 模块拉起的 adbd（默认端口 5555）。
- **无弹窗 ADB `phone_adb_mode`**：切换 KSU 模块的 `ro.adb.secure=0` + TCP 5555 模式。
- **虚拟屏 `phone_screen`**：在独立虚拟 display 中启动 App 并推流到网页控制台；
  KSU 通道走 H.264/WebCodecs，App 通道走 JPEG；支持触摸、滑动惯性、按键、文字输入、
  多任务/返回/桌面、应用列表启动器。
- **文件发送 `phone_send_file`**：发送单个文件或整个文件夹（递归、保留目录结构），
  后台 job + 进度圆圈 + 传输锁定，支持自定义手机保存路径，通道切换/短暂断线自动重连续传。
- **隧道 `phone_tunnel`**：TCP / UDP，本机 `127.0.0.1:localPort` → 手机 `host:remotePort`。
- **局域网一键开关**：面板「WS 地址」卡片内一键开启局域网 WS 代理（默认 `0.0.0.0:33513`，仅代理手机桥路径），自动列出本机 Wi-Fi/有线 IPv4 的 `ws://<IP>:<端口>/dsh-go/phone` 地址，状态持久化并在插件重载后自动恢复；不需要改 DSH 监听地址或重启 DSH。
- **状态与审计 `phone_status`**：通道、权限档位、设备信息与最近操作。
- **LSPosed 保活 `dsh-stage`**：让虚拟屏在真机熄屏/锁屏后继续运行（独立 power group）。

## 仓库结构

```
dsh-go-phone/
├── plugin/              # 电脑端 DSH 插件 dsh-go-phone（Node ESM + 浏览器前端）
│   ├── lib/index.js     # 插件后端：WS 手机桥、工具注册、文件 job、虚拟屏、隧道
│   ├── lib/adb-wire.js  # 内置 ADB 协议客户端
│   ├── client/client.js # 网页控制台 UI
│   └── tests/           # mock/协议回归测试（harness / 发送文件 / 隧道 / 局域网 WS 开关）
├── app-mod/             # DSH Go 2.0.0 修改版 App 的补丁与源码材料
│   ├── modified_files/  # 45 个修改/新增的完整源文件
│   ├── patches/         # 完整补丁 + per-file 补丁（基线 v2.0.0）
│   ├── reference_1.6.1/ # 最初的 1.6.1 参考实现
│   ├── scripts/         # apply-port / build-apk / make-patches 等
│   ├── runtime-fix/     # 本地引擎 runtime 资产修复
│   └── dsh-go-mod-port-kit-source.zip  # 最新版修改版资源包源码快照（zip）
├── ksu-module/          # KernelSU 模块 dsh_phone（Go daemon + watchdog + 模块脚本）
├── lsp-module/          # LSPosed 模块 dsh-stage（虚拟屏熄屏保活）
├── docs/                # 架构、协议、构建、排障、安全说明与截图
├── licenses/            # AGPL-3.0 全文（app-mod 适用）
├── NOTICE.md            # 上游来源与许可声明
└── .github/workflows/   # 插件 CI（语法检查 + 协议回归）
```

> `app-mod/dsh-go-mod-port-kit-source.zip`（3,026,120 字节，sha256
> `4a3603a57e911102e2144afb6711eda02e67ad6ae6007c27acb88172e5ec8a3b`）是
> **最新版 DSH Go 修改版资源包**的源码压缩包：与 `app-mod/` 内容同源，共 205 个文件，
> 含 `modified_files/`、`patches/`（含补丁 zip）、`reference_1.6.1/`、`scripts/`、
> `runtime-fix/`、`gradle-wrapper/`、`ksu-module/` 与资源包 README/MANIFEST。
> 包内已将开发机路径替换为占位符、作者字段匿名化为 `dsh-go-mod`，并重建了 `MANIFEST.sha256`。完整版资源包
> `dsh-go-mod-port-kit-full.zip`（约 284MB，另含 `release/` 里的 APK 与 KSU zip）
> 超过 GitHub 单文件 100MB 限制，不提交进 git；可用本压缩包 + Release 资产还原
> （解压后在资源包根目录新建 `release/`，放入 APK 与 KSU zip 即可）。

## 架构

```
┌────────────────────────────  电脑（PC）  ─────────────────────────────┐
│  DSH Web 服务                                                         │
│   ├── 网页控制台（client/client.js）：虚拟屏 / 拖拽发文件 / 开关 / 审计 │
│   └── 插件后端（lib/index.js）                                          │
│        ├── WS  /dsh-go/phone  ◄──────────── 手机（app 或 ksu 通道）      │
│        ├── HTTP /dsh-go/phone/manage/*    （浏览器 Cookie 鉴权）        │
│        ├── HTTP /dsh-go/phone/download     （ticket + Range，需放行）    │
│        └── 工具：phone_exec / phone_adb / phone_screen /               │
│                  phone_tunnel / phone_status / phone_send_file /       │
│                  phone_adb_mode                                       │
└───────────────────────────────────────────────────────────────────────┘
                 ▲ WebSocket（?token=配对码）
                 │
   ┌─────────────┴──────────────┐        ┌────────────────────────────┐
   │ DSH Go App（app 通道）      │        │ KernelSU 模块（ksu 通道）    │
   │ PhoneBridgeClient/Service  │        │ Go dsh-bridge + watchdog    │
   │ root/Shizuku/ADB/user      │        │ 不依赖 App，开机自启         │
   └────────────────────────────┘        └────────────────────────────┘
```

更详细的数据流与消息见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与
[docs/PROTOCOL.md](docs/PROTOCOL.md)，插件完整参数说明见 [plugin/README.md](plugin/README.md)。

## 安装

电脑端插件必装；手机端 **App 通道** 与 **KSU 通道** 互相独立，可按需任选其一或两条都装
（同时安装时电脑端优先 KSU，可切换）；LSPosed 模块可选。

### 1. 电脑端插件 `dsh-go-phone`

在 DSH profile 的 `package.json` 中挂载插件（路径按本机仓库位置调整）：

```json
{
  "dependencies": { "dsh-go-phone": "link:/path/to/dsh-go-phone/plugin" },
  "dsh": { "profile": { "bundles": ["dsh-go-phone"] } }
}
```

当前 `plugin/` 源码版本为 **1.0.7**（新增局域网 WS 一键开关）；可先在 `plugin/` 执行 `npm pack` 生成
`dsh-go-phone-1.0.7.tgz` 后安装：`"dsh-go-phone": "file:/path/to/dsh-go-phone-1.0.7.tgz"`。
GitHub Release `v2.0.0-phonebridge` 中的 `dsh-go-phone-1.0.7.tgz` 即为当前版本（含局域网开关）。

重启 DSH 后，侧边栏出现「手机桥」。首次启动会在 `~/.dsh/dsh-go-phone.json`（0600）
生成随机配对码，侧边栏可查看/修改。

**必须放行下载路由**，否则 `phone_send_file` 的下载地址会被路由守卫拦截（401，
响应头 `X-Dsh-Go-Guard: reject`）。在 profile 的 `cordis.patch.yml` 中加入：

```yaml
- id: dsh-go-bridge
  config:
    openRoutes:
      - exact /dsh-go/phone/download
```

### 2. 手机通道 A：DSH Go 修改版 App（`app` 通道，可选）

> 只使用 KSU 通道的用户可跳过本节（不安装 App 也能完整使用 KSU 通道）。

从 GitHub Releases 下载 `dsh-go-channel.zip`，解压得到 `DSH-Go-2.0.0-phonebridge.apk`（以及可选的 `dsh-stage-release.apk`），安装 APK（`adb install -r` 或
任意文件传输方式）。打开 App →「远程主机 → 手机桥」→ 打开开关、填电脑侧配对码与
WS 地址（`ws://<host>/dsh-go/phone`，通过反向代理时用 `wss://`）。

> 当前发布的 APK 使用 Android Debug 签名（SHA-256
> `e175c6811128a9f6acf3f8a079d3f1dff0c75a54df9c0f058dae347fd20e97f6`）。
> 正式分发前请用自己的 release keystore 重新签名/构建；签名不一致无法覆盖安装。
> 安装旧版本前需先卸载（会清数据）。

### 3. 手机通道 B：KernelSU 模块 `dsh_phone`（`ksu` 通道，可选；不依赖 App）

> KSU 通道与 App 通道完全独立：**只装 KSU 模块时无需安装 DSH Go App**，两条通道都装时
> 也不需要在手机上做额外配置。

从 Releases 下载 `ksu-channel.zip`，解压得到 `dsh-go-ksu-1.4.8.zip`，在 KernelSU / 兼容 root 管理器的模块页刷入并重启。
首次启动生成 `/data/adb/dsh-phone/config.json`，填入 `endpoint` 与 `token` 后
`killall dsh-bridge`（或使用模块 WebUI 的 `tools/set_server.sh`）。

模块能力：独立 WS 通道、root 执行、虚拟屏 H.264 推流、文件保存、TCP/UDP 隧道、
内置 ADB 客户端；开机自愈 ADB key/adbd/TCP 5555；可选「无弹窗 ADB」模式。

### 4. LSPosed 模块 `dsh-stage`（可选，虚拟屏熄屏保活）

从 Releases 下载 `dsh-go-channel.zip` 并解压出 `dsh-stage-release.apk`（保守/发布版），安装后在 LSPosed 管理器中启用、作用域勾选「系统框架」并重启。
KSU 模块 zip 已内置 **release 变体**并在开机时自动安装/回写 LSPosed 配置（`stage_heal`）。
更激进的 `lite` 变体仅本地保留，暂不发布（源码 `lsp-module/` 仍可自行构建）。

## 手机端权限档位

| 档位 | 通道 | 说明 |
| --- | --- | --- |
| Root | app / ksu | 走 `su -c`；没有 su 时自动降级 |
| Shizuku / ADB | app | 走 App 已配置的 Shizuku 或无线 ADB 特权 shell（uid 通常为 `shell`） |
| 普通用户 | app | App 自身 `untrusted_app` 身份，受沙箱与 SELinux 限制 |

KSU 通道固定为 root。虚拟屏需要 Root 或 Shizuku/ADB 档；常驻触摸注入器（惯性滑动）
仅在 root 档生效，其余档回退为逐事件 `input`。

## 从源码构建

- **插件**：无需构建；`node --check plugin/lib/index.js plugin/client/client.js`，
  回归测试见 [plugin/tests/test-harness.mjs](plugin/tests/test-harness.mjs)。
- **App**：以官方 DSH Go `v2.0.0`（commit `1d00824ab`）为基线应用 `app-mod/patches/`
  补丁，再按 `app-mod/runtime-fix/` 补齐 runtime 资产，最后用 Flutter 构建。
  完整步骤见 [app-mod/README.md](app-mod/README.md) 与 [docs/BUILDING.md](docs/BUILDING.md)。
- **LSPosed 模块**：`cd lsp-module && ./build.sh release`（JDK 17 + Android SDK platform-36 + build-tools 36.0.0；个人激进版可用 `./build.sh lite`）。
- **KernelSU 模块**：先构建 `lsp-module`，再 `cd ksu-module && VERSION=1.4.8 bash build.sh release`
  （Go + Android NDK 28.2.13676358）。

> App 的完整源码不存放在本仓库：本仓库只包含相对官方 `v2.0.0` 的补丁与修改文件。
> 官方源码仓库见 [NOTICE.md](NOTICE.md)。

## 用修改版资源包适配最新官方 DSH Go

`app-mod/` 与 `app-mod/dsh-go-mod-port-kit-source.zip`（最新版 **DSH Go 修改版资源包**源码快照，
205 个文件，sha256 `4a3603a57e911102e2144afb6711eda02e67ad6ae6007c27acb88172e5ec8a3b`）就是给用户
**自己把本插件的 App 侧适配到官方 DSH Go 最新版**用的。资源包内含：

- `modified_files/app/`：相对官方 `v2.0.0` 的 45 个修改/新增完整源文件（Kotlin + Dart + Gradle/Manifest）；
- `patches/`：`dsh-go-2.0.0-phonebridge-full.patch` 全量补丁、`per_file/*.patch` 按文件拆分补丁、
  `legacy-1.9.1/` 历史补丁归档；
- `reference_1.6.1/`：最初从手机提取的 1.6.1 参考实现（功能与界面依据）；
- `scripts/`：`apply-port.sh`、`build-apk.sh`、`make-patches.sh`、`verify-kit.sh`、`pack-kit.sh`、
  `fetch-official-apk.sh`；
- `runtime-fix/`、`gradle-wrapper/`、`ksu-module/` 快照、资源包 README 与内部 `MANIFEST.sha256`。

适配流程（详见 [app-mod/README.md](app-mod/README.md) 与资源包内 README）：

1. 从官方仓库（见 [NOTICE.md](NOTICE.md)）检出最新的 DSH Go 源码（当前基线 `v2.0.0` /
   commit `1d00824ab`；官方发布新版本后改用对应的 tag/commit）。
2. 直接尝试套用补丁：`git apply <资源包>/patches/dsh-go-2.0.0-phonebridge-full.patch`，或把
   `modified_files/app/` 按相对路径覆盖到官方源码树；也可以运行
   `bash scripts/apply-port.sh <DSH_GO_SOURCE_DIR> <OFFICIAL_ARM64_APK>` 一次完成补丁、
   gradle wrapper 与内置 runtime 的移植（官方 APK 可用
   `bash scripts/fetch-official-apk.sh <TAG> [DEST]` 下载）。
3. 若官方新版改动了相关 API 导致补丁冲突：对照 `reference_1.6.1/`、`modified_files/app/` 与
   `app-mod/README.md` 的移植说明手工对齐，再用
   `bash scripts/make-patches.sh <DSH_GO_SOURCE_DIR> <BASELINE_REF> [PATCH_STEM]` 重新生成补丁。
4. 按 `runtime-fix/` 补齐本地引擎 runtime 资产后，运行 `bash scripts/build-apk.sh <DSH_GO_SOURCE_DIR>`
   构建 APK（Flutter + JDK 17 + Android SDK；工具链要求见 [docs/BUILDING.md](docs/BUILDING.md)）。
5. 运行 `bash scripts/verify-kit.sh` 校验资源包完整性；需要重新打包时运行
   `bash scripts/pack-kit.sh [PATCH_STEM]`。

> 资源包只含补丁与修改文件，不含官方 DSH Go 完整源码；按 AGPL-3.0，分发修改版时请同时遵循上游许可
> 并提供对应源码（见 [NOTICE.md](NOTICE.md)）。完整版资源包（含 `release/` 内 APK 与 KSU zip，约 284MB）
> 超过 GitHub 单文件 100MB 限制，可在本地解压 `dsh-go-mod-port-kit-source.zip` 后新建 `release/`
> 放入 Release 中的资产还原。

## 发布物（GitHub Releases，不提交进 git）

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `dsh-go-channel.zip` | 281,643,680 | `8a28da9505687abf80e1226955b7063da0ebf757a7e157f1a3b3a9d183b2b6a3` |
| `ksu-channel.zip` | 2,733,005 | `e772b695b8b23e6225126735d4747e15a5e871b22d084d68ef9147f21d9464c3` |
| `dsh-go-phone-1.0.7.tgz` | 87,102 | `69f1b639a25200f719ab8f686797f27b0e0ae8c1c261f4e0c253257e0ab339fd` |

压缩包内容：

- `dsh-go-channel.zip`（App 通道）：`DSH-Go-2.0.0-phonebridge.apk`（283,643,934 字节，SHA-256
  `6bcd0dca9a213e2436f31d53f21f55201657b946ccc7b89682e7adce27afa9f8`）+
  `dsh-stage-release.apk`（70,764 字节，SHA-256
  `167ec5bd3af548bd6c5f8e19dc66ad3f8e4665b3a9c036c31c86f87749c9afe3`）。
- `ksu-channel.zip`（KSU 通道）：`dsh-go-ksu-1.4.8.zip`（2,746,170 字节，SHA-256
  `eaa2b6eeae1ce28aeabe769f35f87a4e87bf45f70ac195fc70aa306d7e0e252c`）；
  KSU 模块内部已集成 release 变体 `dsh-stage.apk`（70,764 字节）。
- `dsh-go-phone-1.0.7.tgz`：电脑端 DSH 插件安装包（当前 `plugin/` 的 `npm pack` 产物，含局域网 WS 开关）。

> 注：GitHub Release 的资产**文件名**被平台限制为 ASCII（中文会被自动去掉，例如 `dsh-go通道.zip` 会变成 `dsh-go.zip`），所以上面是英文文件名；下载页（Release 说明）里已用中文链接标注每个包对应哪个通道。

APK 为同一 debug 证书重签的脱敏版（仅替换内嵌构建路径字符串），versionName/versionCode 与证书指纹不变，可覆盖安装手机上同版本。

Release 标签：`v2.0.0-phonebridge`（App 2.0.0 / versionCode 12172115 / 插件 1.0.7 /
KSU 1.4.8 / dsh-stage 1.0.10）。Release 资产共 3 个：`dsh-go-channel.zip`、`ksu-channel.zip`
和电脑端插件 `dsh-go-phone-1.0.7.tgz`（`lite` 激进版不发布）。详见 [RELEASE_NOTES.md](RELEASE_NOTES.md)。

## 已知限制

- 文件发送已通过 3 文件/单文件 mock 回归，**9882 文件级别的大文件夹尚未完成真机端到端验证**。
- 虚拟屏 `phone_screen` 依赖手机端 App 或 KSU 模块实际安装最新版；旧 App 只能以普通用户档连接。
- 旧版 `dsh-go-phone-1.0.5.tgz`、资源包快照（`app-mod/dsh-go-mod-port-kit-source.zip`）内的 `plugin/` 都是历史快照（不含 `phone_send_file` 文件夹 job 与 UDP 隧道）；本仓库 `plugin/` 已升为 **1.0.7**，以这里为准。
- `dsh-stage` 依赖 LSPosed 与系统版本（Android 16/17 的 `PowerGroup`/`LogicalDisplayMapper`
  方法签名）；不同 ROM 可能跳过部分 hook，状态页可查看生效情况。
- 隧道仅支持端口级 TCP/UDP，不支持 ICMP、原始 IP、UDP 广播/组播。

## 安全提示

- 配对码即认证；请使用随机码，不要使用示例值，不要泄露到公网仓库/截图。
- KSU 模块默认只允许转发回环地址；「无弹窗 ADB」会关闭 adbd 密钥验证（`ro.adb.secure=0`）
  并开放 TCP 5555（仅回环访问），请只在可信设备上开启。
- 插件默认「策略 B」免确认执行，每次调用写入电脑端 JSONL 审计与手机端审计。
- root 守护进程、端口转发与隧道会把手机能力暴露给 DSH；请只在个人可信环境使用。

## 项目由来与特别致谢

本项目的起点很简单：最开始只是想做**通过 DSH Go 让电脑端远程控制手机**——在 DSH 里执行
手机 shell、操作手机屏幕。后来根据实际使用不断补齐功能：KernelSU 常驻通道、虚拟屏与触摸
注入、文件/文件夹发送、TCP/UDP 隧道、内置 ADB、LSPosed 虚拟屏熄屏保活、修改版 App 与插件
联动……一步一步才有了现在这个项目。也正因为这个起点，这个手机桥插件的名字从一开始就带着
**DSH Go**：`dsh-go-phone`。

**特别感谢 DSH Go 官方项目**（[ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)）：
本项目的修改版 App 完全基于官方 DSH Go v2.0.0 源码制作，App 的架构、界面与绝大多数能力都
来自官方；本仓库只包含相对官方基线的修改文件与补丁（见 `app-mod/` 与 [NOTICE.md](NOTICE.md)）。
没有官方 DSH Go，就没有这个项目。

**特别感谢 VirtualStage 项目**（[Linoleic/VirtualStage](https://github.com/Linoleic/VirtualStage)）：
本项目的虚拟屏息屏/锁屏保活（LSPosed 模块 `dsh-stage`）参考了 VirtualStage 的思路与实现——
在主屏锁屏/熄屏时让隔离虚拟屏中的应用继续渲染与运行。感谢作者的开源分享。

> **AI 生成说明**：本模块（插件、KernelSU 模块、LSPosed 模块及 DSH Go 修改版补丁）使用 AI
> 「许愿式」生成，过程中花费了大量 token。由于是许愿式生成，项目可能存在不少不够完善、
> 甚至隐藏问题的地方；发布者已尽自己最大能力去完善和测试，如遇到不足或问题，还请见谅勿怪。

## 许可

- `plugin/`、`ksu-module/`、`lsp-module/`、`docs/`：MIT（见 [LICENSE](LICENSE)）。
- `app-mod/`（DSH Go 修改版补丁与源码材料）基于上游 DSH Go（AGPL-3.0）：
  **以 AGPL-3.0 发布**，见 [licenses/AGPL-3.0.txt](licenses/AGPL-3.0.txt) 与 [NOTICE.md](NOTICE.md)。
- 上游项目：[ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go)（DSH Go），
  参考实现来自 1.6.1 修改版（见 NOTICE）。

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 组件与数据流
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — WebSocket / HTTP / 文件传输协议
- [docs/BUILDING.md](docs/BUILDING.md) — 四套组件的构建步骤与工具链
- [docs/SECURITY.md](docs/SECURITY.md) — 权限模型、风险与加固建议
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — 常见问题与排障
- [docs/PUBLISHING.md](docs/PUBLISHING.md) — GitHub 发布清单与命令
