# dsh-go-phone

DSH 的「手机桥」插件：电脑上的 DSH 通过自己的网页服务器直连一台安卓手机，
在侧边栏提供连接状态、配对码和设备管理页，并向 agent 暴露七个工具：
`phone_exec` / `phone_adb` / `phone_adb_mode` / `phone_screen` / `phone_tunnel` /
`phone_status` / `phone_send_file`。

> 0.7.0 起移除 `phone_install` 与 `phone_push`：这两件事改用手机侧自己的包管理器、
> `phone_send_file` 和 `phone_exec` 完成。`phone_adb` 是插件内置的真 ADB 协议客户端，
> 直连 KSU 模块拉起的 adbd（默认 `127.0.0.1:5555`）；`phone_adb_mode` 用于切换 KSU
> 模块的「无弹窗 ADB」开关（`ro.adb.secure=0`）。

> 本仓库中插件位于 `plugin/`，与 `ksu-module/`、`lsp-module/`、`app-mod/` 同级，
> 截图：`docs/panel.png`（1.0.6 时的面板长图，含设备连接、KSU 模块、发送文件、虚拟屏、最近命令；1.0.7 新增的「局域网 WS 地址」开关未包含在截图中。设备型号/设备 ID、真实连接地址、应用列表与侧栏工作区已模糊处理）。

配套手机端有两条通道，电脑端自动仲裁、KSU 优先：

- **DSH Go App** 的「远程主机 → 手机桥」：填同一个配对码并打开开关后，
  App 会主动连上 `ws://<host>/dsh-go/phone?token=<配对码>`，支持三档权限。
- **KernelSU 模块**：Android 端 root 常驻通道，不依赖 DSH Go 或 Flutter；
  DSH Go 完全关闭、甚至被 force-stop 后，仍可执行 root 命令和开虚拟屏。
  App 通道会保留为备用，KSU 断开时自动接管。安装与配置见下文。

两条通道可以同时连接；侧边栏「权限档位」会显示当前实际使用的通道
（`ksu` 或 `app`）和它的档位。

> **户外 / 公网使用说明**：本插件不内置公网穿透或中继服务，手机侧始终主动连接电脑侧
> `/dsh-go/phone` WebSocket。**要在户外或公网使用**，电脑需要有公网 IP，或自行配置内网穿透 /
> 反向代理（如 frp、Cloudflare Tunnel、Tailscale / WireGuard、Nginx 等）让手机能访问到电脑的
> WS 地址（公网 HTTPS 反代用 `wss://`）。两者都没有时，**只能在同一个局域网内使用**：在面板
> 「WS 地址」卡片打开「局域网 WS 地址」开关（1.0.7+），把生成的
> `ws://<电脑局域网IP>:33513/dsh-go/phone` 填入手机端「远程主机 → 手机桥 → 自定义 WS 地址」。

## 三档权限

手机端「远程主机 → 手机桥 → 权限档位」可选：

- **Root**：只走 `su -c`。没有 su 时自动降到实际可用的档位，不会假装是 root。
- **Shizuku / ADB**：走 App 已配置好的 Shizuku 或无线 ADB 特权 shell，
  uid 通常是 `shell`。需要在 DSH Go 的「Android Shell」页里授权并连接。
- **普通用户**：只以 DSH Go App 自己的 `untrusted_app` 身份执行，能跑
  `id`、`getprop`、`ls`、`cat` 等普通命令，但受 Android 沙箱与 SELinux 限制。
- **自动**：有 su 用 root，否则 Shizuku/ADB 就绪时用第二档，最后回退普通用户。

结果里的 `mode` 是 `root` / `privileged` / `user`；侧边栏和 `phone_status`
会显示手机实际生效的档位、是否检测到 su、第二档是否就绪。手机端每次切换档位
会重连手机桥，让电脑端拿到新的能力上报。

## 真 ADB：`phone_adb` 与 `phone_adb_mode`

KSU 模块内置 ADB 客户端可直连手机 adbd，不依赖宿主电脑的 adb，也不出现在电脑
`adb devices` 列表里：

- `phone_adb({ op: 'shell', command: 'id' })`：执行 adb shell 命令，返回 `exitCode` / `stdout` / `stderr`。
- `phone_adb({ op: 'pull', path: '/sdcard/a.png', dest: '/tmp/a.png' })`：把手机文件拉到电脑。
- `phone_adb({ op: 'push', source: '/tmp/a.apk', path: '/data/local/tmp/a.apk', mode: 420 })`：把电脑文件推到手机（`mode` 为十进制权限，默认 420）。
- `phone_adb({ op: 'info' })` / `op: 'key'` / `op: 'enable'`：查询连接、同步 adb 公钥、拉起 adbd。
- `phone_adb_mode({ value: 'on' | 'off' })`：切换 KSU 模块的「无弹窗 ADB」开关；`on` 关闭 adbd 密钥校验（`ro.adb.secure=0`）并重启 adbd，`off` 恢复原生校验，不传值时仅查询状态。设置写入模块 `adb-mode` 文件，开机自动回放。

> 只有 adbd 监听 TCP 5555、且模块的「无弹窗 ADB」开关打开（或已完成公钥同步）时
> `phone_adb` 才可用；真机不会出现在电脑端 `adb devices` 列表里。

## 传文件与安装 App

`phone_install` / `phone_push` 已移除。

### 发送文件到手机：`phone_send_file`

手机桥现在内置大文件发送功能，不再受命令长度限制：

- `phone_send_file({ path: '/abs/path/on/pc', dest: '/sdcard/Documents/a.apk', target: 'auto' })`
  - `path`：电脑上的文件或文件夹绝对路径（支持 `~` 展开）；
  - `dest`：手机保存路径，可填绝对路径（如 `/sdcard/Documents/a.apk`）或相对 `/sdcard` 的路径（如 `Documents/a.apk`）；以 `/` 结尾视为目录并拼接原文件名；省略时默认 `Download/DSH-Go/<文件名>`；文件夹默认保存到 `Download/DSH-Go/<文件夹名>/...`；
  - `target`：`auto` / `app` / `ksu`。
- 文件夹会递归枚举（跳过符号链接），按相对路径逐个发送其中的文件并保留目录结构；空文件夹会返回 `empty-folder`。
- 流程：插件通过 `GET /dsh-go/phone/download?ticket=…` 临时提供文件（30 分钟有效，支持 Range/206），经手机桥 WebSocket 发 `file-offer`；手机 App 用自己的 HTTP 通道流式下载到临时文件，再调用 `saveToPath` 保存到 `dest`（无 `dest` 时保存到 `Download/DSH-Go`），并回传 `file-progress` / `file-result`。KSU 模块（1.4.8+）直接以 root 权限下载到指定路径。
- 需要 DSH 路由守卫放行下载地址：在 profile 的 `cordis.patch.yml` 中加入
  ```yaml
  - id: dsh-go-bridge
    config:
      openRoutes:
        - exact /dsh-go/phone/download
  ```
- 电脑端手机桥面板里也有「发送文件到手机」卡片（位于 WS 地址卡片下方）：可直接输入电脑路径发送，也可以把文件或整个文件夹拖进卡片，自动识别本地路径并发送。桌面端通过 `window.__DSH_HOST_PATHS__.pathFor(file)` 读取拖入项路径。
- 发送任务改为后台 job：面板在拖放区中央显示白色进度圆圈（按已传字节计算，完成后 100% 全白），传输期间覆盖拖放区并锁定新的拖入/发送。每个文件动态选择可用通道（App/KSU），遇到通道切换或短暂断线会自动等待重连并续传，不再把后续文件一次性判失败。

`phone_send_file` 不可用时，小文件仍可用 `phone_exec` 的 base64 方式：

```bash
# 装应用（APK 先发送到手机上）
phone_send_file({ path: "/path/to/app.apk", dest: "/data/local/tmp/app.apk", target: "auto" })
phone_exec({ command: "pm install -r -d /data/local/tmp/app.apk" })
phone_exec({ command: "pm list packages | grep -i dsh" })

# 推一个小文件（脚本、配置）：base64 分块写进去再解码
#   本机：base64 -w0 run.sh  → 取到的串贴进 printf
phone_exec({ command: "printf '%s' '<BASE64>' | base64 -d > /data/local/tmp/run.sh && chmod 755 /data/local/tmp/run.sh" })
phone_exec({ command: "sh /data/local/tmp/run.sh" })
```

## 端口转发：`phone_tunnel`

`phone_tunnel` 支持 **TCP 和 UDP** 两种协议：

- `{ action: 'start', localPort: 5555, remotePort: 5555, host: '127.0.0.1', proto: 'tcp', target: 'auto' }`
  - 电脑侧监听 `127.0.0.1:localPort`；
  - 手机侧连接 `host:remotePort`（默认手机回环 `127.0.0.1`）；
  - `proto`：`tcp`（默认）或 `udp`；
  - `target`：`auto` / `app` / `ksu`。App 通道使用普通 Socket，不需要 root；KSU 通道需要模块 1.4.8+。
- `{ action: 'list' }`：列出当前隧道（含 `proto`）。
- `{ action: 'stop', localPort: 5555, proto: 'udp' }`：关闭指定隧道（`proto` 可省略，关闭该端口全部协议）。
- UDP 按本地来源 `address:port` 维护会话，120 秒空闲自动回收；隧道关闭或手机通道断开时会清理本地 Socket。

限制：只做端口级转发，不支持 ICMP、原始 IP、UDP 广播/组播；能否连到手机本地服务取决于所选通道权限（普通 App 无法访问某些系统服务）。

## 虚拟屏

只有 Root 与 Shizuku/ADB 档可用。侧边栏「虚拟屏」卡片可以：

- 输入要启动的包名（默认 `com.android.settings`）并点「启动」：手机在独立的
  虚拟 display 里启动该应用，不是镜像当前主屏。
- 侧边栏以 WebSocket 推流实时查看画面（默认 720 短边、30 fps、JPEG 质量 65）；
  有人观看时手机主动推帧，不再由电脑逐帧轮询，动态画面通常 20–30 fps、约
  1–2 MB/s（真机 720p/质量 65 实测 27–28 fps、1.6 MB/s）。点击画面即向该虚拟屏注入触摸，按住拖动即注入滑动（上下滚动列表、左右翻图/翻页），另提供返回 / 桌面 / 多任务 / 文字输入。
  推流走 DSH 的 connection 服务建立 WebSocket，兼容 `dsh-app://` 桌面应用和普通浏览器。
- 点「放大」在当前应用窗口内全屏铺开虚拟屏（覆盖侧栏和标题栏，不依赖浏览器
  弹窗，桌面应用同样可用）；按 Esc 或「退出全屏」返回。放大不会重建虚拟屏，
  沿用侧栏的 720 短边 / 30 fps / 质量 65 推流，点击、拖动滑动和输入文字仍然有效。
- 「关闭虚拟屏」释放 display；手机端 App 断开或关闭手机桥时也会自动释放。

虚拟屏借用「不打扰模式」的 shell 通道，并会按当前档位把该通道切到
root / Shizuku / ADB；虚拟屏打开期间任务不会占用同一通道。关闭虚拟屏后会
恢复打开前的不打扰模式（如果期间用户又手动改过，则保留用户的新选择）。

### Agent 工具 `phone_screen`

虚拟屏不只有侧边栏和 HTTP 管理接口；插件还注册了 `phone_screen` 工具，agent
可以直接调用，不需要 DSH 浏览器登录 Cookie：

- `{action:'status'}`：查看虚拟屏是否在运行、display id、分辨率、包名、帧序号。
- `{action:'start', packageName:'com.android.settings', shortSide:540, fps:20, quality:60}`：
  新建独立虚拟屏并启动应用。创建后会再次用 `am start -W --display` 唤醒显示、
  建立焦点并等待约 1.5 秒，否则 Android 会丢弃触摸、按键和启动后的第一次滑动。
- `{action:'frame', savePath:'/tmp/phone.jpg'}`：抓一帧 JPEG 写到本机，返回
  `path` / `width` / `height` / `sequence`，可继续用 `read_image` 查看。
- `{action:'tap', x:0.5, y:0.5}`、`long`、`swipe`（`x2`/`y2`/`durationMs`）、
  `key`（如 `ENTER`）、`text`、`back`、`home`、`recents`：操作虚拟屏。坐标是
  0–1 的归一化值；用 `frame` 看到画面后按比例换算。
- `{action:'stop'}`：释放 display。

`phone_screen` 与侧边栏、HTTP 管理接口共用同一个虚拟屏；谁启动的就由谁负责
关闭。HTTP 管理接口仍然要求 DSH 浏览器 Cookie，agent 应优先用这个工具。

## 局域网一键开关（面板）

电脑端侧边栏「手机桥 → WS 地址」卡片下方有一个 **局域网 WS 地址** 开关：

- 打开后插件会在 `0.0.0.0:33513`（被占用时自动尝试后续端口）启动一个只服务手机桥的
  反向代理，只代理 `/dsh-go/phone`（WebSocket）、`/dsh-go/phone/status` 与
  `/dsh-go/phone/download` 三条路径，其余路径一律 404；代理会改写 Host/Origin/Referer
  以通过 DSH Web 的 Host 校验，不需要改 DSH 监听地址、`trustedHosts` 或重启 DSH。
- 开关打开后，卡片里会列出本机所有可用的局域网 IPv4（Wi-Fi / 有线优先，自动跳过
  `lo`、`virbr*`、`docker*`、`veth*`、`tun*`、`wg*`、`clash*` 等虚拟网卡，以及 Linux
  上 `ifindex != iflink` 的 veth 对等网卡——例如容器/虚拟机桥接出来的 `10.177.0.1/30`），每行一个
  `ws://<局域网 IP>:<端口>/dsh-go/phone`，点「复制」直接填到手机端自定义 WS 地址；
  配对码仍通过 `?token=` 附加，与原来一致。
- 开关状态、端口与上游端口会写入 `~/.dsh/dsh-go-phone.json`
  （`lanEnabled` / `lanPort` / `lanTargetPort`）。插件重载/DSH 重启后自动恢复监听；
  若 DSH 换了端口，第一次打开面板时会自动纠正上游端口。
- 手机切到同一 Wi-Fi / 局域网后，把生成的地址粘贴到「远程主机 → 手机桥 → 自定义 WS
  地址」即可；文件下载 URL 也会改用该局域网地址（`http://<IP>:<端口>/dsh-go/phone/download`）。
- 关闭开关会立刻停止监听并断开经该代理连接的手机（手机会按原配置自动重连）。
- 说明：如果主机同时装了 `dsh-go-bridge` 守卫插件（默认只放行 `upgrade /dsh-go/phone`
  与 `exact /dsh-go/phone/download`），那么经代理访问 `/dsh-go/phone/status` 仍会被守卫
  以 401 拒绝；这是守卫策略，不影响手机 WebSocket 建连与文件下载。需要从局域网查询
  `/status` 时，在 profile 的 `dsh-go-bridge.openRoutes` 中加入
  `exact /dsh-go/phone/status`，或带 DSH 网页 Cookie 访问。

## 自定义 WS 地址

手机端「远程主机 → 手机桥 → 自定义 WS 地址」可以填完整地址或只填主机：

- `ws://192.168.1.20:8080/dsh-go/phone`（推荐，路径可自定义）
- `wss://phone.example.com/dsh-go/phone`（反向代理 / HTTPS 域名）
- `dsh.example.com`（自动补 `wss://` 与 `/dsh-go/phone`）

留空时沿用「远程主机 → 自定义 Web UI 地址」的主机，自动把 `http(s)`
换成 `ws(s)` 并拼上 `/dsh-go/phone`。地址保存后手机会重连；电脑端侧边栏
「手机回报连接地址」会显示实际使用的 endpoint，便于排查反向代理路径。
配对码仍然通过 `?token=` 附加，不要在自定义地址里自带 query 或 fragment。

## KernelSU 独立通道

配套的 `dsh-go-ksu-1.4.8.zip`（源码见本仓库 `../ksu-module/`）是 Android 端的 root 常驻模块，
适合“DSH Go 完全关闭也要能连手机”的场景：

1. 在 KernelSU / 兼容 root 管理器的「模块」页刷入 zip，重启手机。
2. 首次启动会生成 `/data/adb/dsh-phone/config.json`。编辑其中的
   `endpoint`（和电脑插件相同的 WS 地址）与 `token`（侧边栏配对码）：
   ```json
   {
     "endpoint": "ws://dsh.example.com/dsh-go/phone",
     "token": "电脑侧边栏显示的配对码",
     "name": "ksu",
     "insecure": false
   }
   ```
   改完执行 `killall dsh-bridge`，watchdog 会在 1 秒内用新配置重启它。
3. 模块由 `service.sh` 开机启动，watchdog 以阻塞 `waitpid` 守护 Go
   daemon（空闲 0 CPU、约 1 MB 内存），DSH Go 不需要安装或打开。
4. 虚拟屏 helper 只在该通道第一次启动虚拟屏时用 `app_process` 拉起，
   关闭虚拟屏即退出并释放 display，不常驻 JVM。

KSU 通道与 App 通道使用同一个 WS 地址和配对码；电脑端优先使用 KSU，
KSU 断开时回退到 App，不需要手动切换。


## 应用列表（虚拟屏启动器）

打开手机面板时会自动读取手机上的应用（真实名称 + 图标），点图标即在该虚拟屏里启动对应应用。

- 数据来源：LSPosed 模块 `com.dshgo.stage` 在 system_server 里枚举并落盘：
  `/data/system/dsh-stage/applist.json`（pkg + 真实名称）与 `/data/system/dsh-stage/icons/<pkg>.png`
  （96x96 PNG）。刷新时机：开机、`PACKAGE_ADDED/REMOVED/CHANGED`、广播 `com.dshgo.stage.REFRESH_APPLIST`。
- 本插件只做 `cat` / `base64` 读文件，因此 **DSH Go App 通道与 KSU 通道共用同一份数据，不需要额外的小程序 / dex**。
- 接口：`GET /dsh-go/phone/manage/apps`（10 分钟缓存，返回 `{ok,count,apps:[{pkg,label}]}`）、
  `GET /dsh-go/phone/manage/apps/icon?pkg=<包名>`（PNG，24 小时内存缓存）。
- 两个接口都走管理鉴权（浏览器 DSH 登录 Cookie），不使用配对码。
- 启动仍复用 `manage/screen/start`，`startScreen(pkg)` 直接传包名，不需要先改输入框。
- 手机侧首次调用会多花 ~1 秒推送 dex；之后命中校验直接复用。

## 安装（DSH profile）

```json
// ~/.dsh/profiles/<profile>/package.json
{
  "dependencies": { "dsh-go-phone": "link:/path/to/dsh-go-phone/plugin" },
  "dsh": { "profile": { "bundles": ["dsh-go-phone"] } }
}
```

插件自带 `cordis.patch.yml`，不需要预先配置配对码。首次启动会在
`~/.dsh/dsh-go-phone.json`（0600）生成一个随机配对码；侧边栏修改后立即写盘。
审计默认写到 `~/.dsh/dsh-go-phone-audit.jsonl`。这两处都可以用 `configFile` /
`auditFile` 覆盖。

插件运行在 DSH 自己的安装环境里，`ws` 模块从宿主入口向上查找，不依赖固定
安装路径；特殊部署可用 `DSH_WS_MODULE=/path/to/ws/index.js` 指定。

## 路由

- `GET /dsh-go/phone/status?token=…`：公开状态（配对码认证）。
- `WS /dsh-go/phone?token=…`：手机连接，JSON 文本帧。
- `GET /dsh-go/phone/screen`：独立虚拟屏页面（浏览器 Cookie 认证）。
- `WS /dsh-go/phone/screen-stream`：向浏览器推送 JPEG 帧（浏览器 Cookie 认证）。
- `GET /dsh-go/phone/manage/status`：侧边栏管理页状态（浏览器 Cookie 认证）。
- `GET /dsh-go/phone/manage/lan`：读取局域网 WS 开关状态与地址列表（浏览器 Cookie 认证）。
- `POST /dsh-go/phone/manage/lan`：`{"enabled":true|false}` 开关局域网 WS 代理（浏览器 Cookie 认证）。
- `POST /dsh-go/phone/manage/token`：修改配对码。
- `POST /dsh-go/phone/manage/disconnect`：断开当前手机。
- `GET /dsh-go/phone/manage/screen/status`：虚拟屏状态。
- `POST /dsh-go/phone/manage/screen/start`：启动虚拟屏（包名、短边）。
- `POST /dsh-go/phone/manage/screen/stop`：关闭虚拟屏。
- `GET /dsh-go/phone/manage/screen/frame?after=…`：单次取最新 JPEG 帧（兼容旧客户端；网页改用推流）。
- `POST /dsh-go/phone/manage/screen/input`：向虚拟屏注入触摸 / 按键 / 文字。
- `POST /dsh-go/phone/manage/send-file`：创建发送电脑文件或文件夹到手机的后台任务，立即返回 `{ ok, jobId, job }`（请求体含 `path`、`dest`、`target`）。
- `GET /dsh-go/phone/manage/send-file/status?id=…`：查询发送任务进度与结果（`percent`、`currentName`、`sent`、`files`、`done`、`result`）。
- `GET /dsh-go/phone/download?ticket=…`：临时文件下载（token 票据，Range/206 支持；需在 `openRoutes` 放行）。

## 协议

服务端 → 手机：`welcome`、`hello-ack`、`ping`、`exec`、
`screen`（`start` / `stop` / `frame` / `input` / `sync`）、
`touch`（`input`: `down`/`move`/`up`/`cancel`，归一化 `x`/`y`）、
`tunnel`（`open`/`close`/`open-ok`，`proto` 为 `tcp`/`udp`）、
`file-offer`（`id`/`name`/`size`/`mime`/`url`/`dest`/`downloadUrl`）。
手机 → 服务端：`hello`（设备信息与 `link` 档位能力）、`pong`、
`result`（`exitCode` / `stdout` / `stderr` / `mode`）、
`screen-result`（JPEG 以 base64 回传）、`screen-frame`（base64 JPEG 推送）、
`tunnel`（`open-ok`/`closed` 等）、`file-progress`、`file-result`。

空闲时只有每 25 秒一次的 `ping` 心跳，不会周期性执行 shell 命令；只有
`phone_exec` 调用才会发送 `exec`。

## 安全

- 配对码即认证，比较使用 SHA-256 + timingSafeEqual。
- 策略 B：默认免确认，靠配对码与手机端开关表达同意；每次执行写电脑端
  JSONL 审计和手机端本地审计。
- 关闭手机端开关会立即断开；电脑端 `manage/disconnect` 也会断开，手机会
  自动重连（除非在手机上关掉开关）。

## 本地回归测试

需要 Node 18+ 与 `ws`（或 DSH 运行时自带的 `ws`）：

```sh
DSH_WS_MODULE=/path/to/ws/index.js node tests/test-harness.mjs    # 虚拟屏/触控协议（夹具 vdtest.out）
DSH_WS_MODULE=/path/to/ws/index.js node tests/test-send-file.mjs  # 文件夹 → 手机 job（3 文件）
DSH_WS_MODULE=/path/to/ws/index.js node tests/test-tunnel.mjs     # phone_tunnel 工具：TCP + UDP 环回
DSH_WS_MODULE=/path/to/ws/index.js node tests/test-lan.mjs       # 局域网 WS 开关：代理、鉴权、关闭、持久化恢复
```

## 排错

| 现象 / 错误码 | 含义与处理 |
| --- | --- |
| `tierUnsupported` / `tier-unsupported` | 当前档位不能开虚拟屏。切到 Root 或 Shizuku/ADB，或先完成第二档授权。 |
| `taskActive` | 手机上有正在运行的不打扰模式任务。先在手机端结束任务，再开虚拟屏。 |
| `channelUnavailable` | 特权 shell 没连上。到 DSH Go「Android Shell / 不打扰模式」完成 Shizuku 授权或无线 ADB 配对。 |
| `rootUnavailable` | 选了 Root 但手机没有可用的 `su`；换 Shizuku/ADB 档或装好 KernelSU/Magisk。 |
| `locked` | 手机处于锁屏，虚拟屏引擎拒绝启动；解锁后重试。 |
| `identityChanged` / `releasePending` | 上一次虚拟屏还没完全释放；关闭后等一两秒再启动。 |
| 画面一直「等待首帧」 | 应用可能没有窗口；换一个包名（如 `com.android.settings`）或稍等后关闭重开。 |
| 手机端显示「重连中」 | 检查自定义 WS 地址、反向代理是否转发 Upgrade、电脑端 token 是否一致。 |

要求 DSH Go App 为带三档权限与虚拟屏的 1.6.1+ 构建；完整功能（虚拟屏 60fps、文件下载、TCP/UDP 隧道、权限档位引导）对应本资料包修改版 2.0.0（versionCode 12172115+）。旧 App 仍可连接，但只会以普通用户档执行，也没有虚拟屏能力。
