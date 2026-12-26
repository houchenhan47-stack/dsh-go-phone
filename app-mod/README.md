# DSH Go 修改版移植资料包（手机桥 + 自定义 Web 主机 + 虚拟屏修复）

本文件夹用于把一个会话中的全部修改交接给另一个会话，让后者可以照着本文件和补丁，把我们的修改适配到 **DSH Go 官方最新版**。

---

## 1. 基线版本与来源

- **官方基线源码**：官方仓库 tag `v2.3.3`，commit `da15c4d81b3c56b58c070838898fcb7a3df33d73`（`feat(skydive): 保存操控权限并加入后台屏悬浮预览，发布 2.3.3 (#4315)`）；本次适配使用干净 worktree `/path/to/dsh-go-2.3.3`。历史 2.0.0 基线为 `1d00824ab`、1.9.1 基线为 `74436c785`，旧补丁保留在 `patches/legacy-2.0.0/` 与 `patches/legacy-1.9.1/`。
- **1.6.1 参考源码**：`/path/to/dsh-go-1.6.1-src`（本仓库归档见 `app-mod/reference_1.6.1/`），版本 `1.6.1+1`。这是最初从手机提取的 1.6.1 修改版源码，也是本次移植的功能和界面结构依据。
- **最终修改版 APK**：GitHub Releases 中的 `DSH-Go-2.3.3-phonebridge.apk`（不提交进 git）（arm64 release，versionName `2.3.3`，versionCode `12270049`，288,329,424 字节 / 约 270 MiB，sha256 `ee36800e514589caea3c8c562029503b04b279e700016c91d5c268611136d401`，在中性构建路径下直接编译、同一 debug 证书签名（无字节改写），适配官方 v2.3.3，含 touch5、手机桥大文件下载（自定义保存路径）与 TCP/UDP `phone_tunnel`，并内置 2.0.0 runtime r17）。
- **KSU 模块包**：GitHub Releases 中的 `dsh-go-ksu-1.4.8.zip`（sha256 `3ad35194c7bd842b71e28153137a77962be77c1430a2a022cb1d44323432677c`，支持 `file-offer` 流式下载到任意路径、`phone_tunnel` TCP/UDP 双协议、虚拟屏 H.264 推流）。
- **桌面端插件**：本仓库 `plugin/` 已更新到 **1.0.7**（7 个工具、文件夹发送、TCP/UDP 隧道、局域网 WS 开关等）；本资源包快照内的 `plugin/dsh-go-phone/` 与 `patches/dsh-go-phone-plugin.patch` 停在 1.0.5，仅作为当时资源包的存档。
- **资源包压缩包**：本目录下的 `dsh-go-mod-port-kit-source.zip` 是**最新版修改版资源包**的源码压缩包（275 个文件；在交付的资源包基础上将开发机示例路径替换为占位符、`ksu-module/module/module.prop` 作者改为 `dsh-go-mod`，并按 `scripts/pack-kit.sh` 的规则重建了 MANIFEST，不含 `release/` 二进制；sha256 `eeb6e2c9c75841a7722cb8b8d4fccc009ce96b192f163e2002c0096ebc4e8053`）。
- **适配原则**：
  1. 手机桥、自定义 Web 主机的**界面结构、交互、协议**以 1.6.1 为准。
  2. 不沿用早期 1.8.x / 1.9.x 实验性改法（例如 1.8.2 的 `phone_bridge_settings.dart` 结构、1.9.1 临时改法）。
  3. 适配官方最新版时，只把本资料包中的功能移植过去，**不要覆盖官方更新的其它功能**；以官方最新版源码为底，应用补丁并处理编译冲突。
  4. 虚拟屏的触控、长动画卡顿修复由 **App 端 APK + 桌面端 `dsh-go-phone` 插件**两端共同生效：装完 App 后必须同步更新插件并重启 DSH 服务，再刷新查看器页面。

---

## 2. 文件夹结构

```
dsh-go-phone/                          # 本仓库根目录
├── plugin/                           # 桌面端 dsh-go-phone 插件（最新工作树，含 tests/）
├── app-mod/                          # 本目录：DSH Go 2.3.3 补丁与移植资料
│   ├── README.md                     # 本说明文档
│   ├── modified_files/               # App 端修改/新增的完整源文件（73 个，保留相对仓库根路径）
│   ├── patches/
│   │   ├── dsh-go-2.3.3-phonebridge-full.patch   # 对干净 v2.3.3 的完整 App 补丁
│   │   ├── dsh-go-phone-plugin.patch             # 桌面端插件补丁（基于 dsh-go-phone git 1.0.0→1.0.5）
│   │   ├── per_file/*.patch                      # 按文件拆分的 73 个 App 补丁
│   │   └── legacy-1.9.1/                         # 旧 1.9.1 基线补丁与 per_file（归档，备用）
│   ├── runtime-fix/                  # 本地引擎 runtime 修复脚本 + 2.0 manifest + jniLibs
│   ├── gradle-wrapper/               # 官方 2.0 仓库 .gitignore 忽略的 gradlew / wrapper jar
│   ├── scripts/                      # apply-port / build-apk / make-patches / verify-kit / fetch-official-apk / pack-kit
│   └── reference_1.6.1/              # 1.6.1 原版参考文件（功能/界面结构依据）
├── ksu-module/                       # KSU 模块 1.4.8 源码（Go daemon + 文件接收 + TCP/UDP 隧道）
├── lsp-module/                       # LSPosed 保活模块 dsh-stage（虚拟屏熄屏保活）
└── docs/                             # 架构、协议、构建、排障、发布说明
```

构建产物（APK、KSU zip）不提交进 git，见 GitHub Releases；`plugin/`、`ksu-module/`、
`lsp-module/` 与 `app-mod/` 的源码分别在仓库对应目录。

补丁基线是干净的官方 `v2.3.3`。如果目标是更新的官方源码，先尝试 `git apply --3way`，再把冲突处对照 `modified_files/` 和 `reference_1.6.1/` 手工合并。

---

## 3. 总体新增功能

### 3.1 手机桥（电脑 DSH 通过 WebSocket 控制手机）

目标：电脑上的 `dsh-go-phone` 插件可以通过手机自身暴露的 Web 接口，与手机通信、执行命令、操作虚拟屏，**不依赖 KSU 模块**。

功能点：

1. **远程主机页设置项**（`app/lib/ui/remote/remote_screen.dart`）
   - “手机桥”开关：关闭立即断开，开启即连接电脑端 `/dsh-go/phone` WebSocket。
   - “配对码”：保存与电脑端 `dsh-go-phone` 插件一致的 token。
   - “权限档位”：`自动 / root / Shizuku·ADB / 普通用户`。
     - `auto`：有 `su` 用 root，否则 Shizuku/ADB 就绪则用 privileged，最后回退应用自身用户。
     - root / privileged 档位才允许虚拟屏。
     - 选择 `Shizuku / ADB` 时，如果 Shizuku 未运行/未授权且无线 ADB 未配对，会保持原档位不变，直接跳转 Android Shell 页面并在底部弹出灰色提示“需授权 ADB / Shizuku 权限”；从该页返回后再次检测，只有已获得 Shizuku 授权或已完成 ADB 配对时才自动切换到该档位并触发连接，否则保持原配置不变。
   - “自定义 WS 地址”：留空时从“网页版链接”推导 `ws(s)://host/dsh-go/phone`；也可手填完整 `ws(s)://` 地址。
   - “已连接/连接中/重试/失败”状态行，点击进入手机桥详情与审计页。
2. **手机桥协议客户端**（`app/lib/remote/phone/phone_bridge.dart`）
   - 连接 `ws(s)://host/dsh-go/phone?token=<配对码>`，支持握手超时、自动重连退避。
   - WebSocket 消息协议：`hello` / `hello-ack`、`ping` / `pong`、`exec` / `exec-result`、`audit`、`screen` 相关（`screen-start` / `screen-stop` / `screen-frame` / `screen-input` / `screen-watch` 等）。
   - 命令执行优先级：`su`（root）→ Shizuku/ADB shell（privileged）→ 普通进程（user）。
   - 执行结果带 stdout/stderr/exitCode/超时/截断标记，并写入本地审计（最近 20 条）。
   - 设备信息（设备 id、型号、系统版本、App 版本、su 是否可用）随 `hello` 发送；设备 id 持久化在 `phone_bridge_device_id`。
3. **Riverpod 状态管理**（`app/lib/state/phone_bridge_state.dart`）
   - `phoneBridgeProvider`：应用启动时初始化，监听设置加载完成后自动启动已启用的手机桥。
   - 设置改变（token/档位/WS 地址）会重启连接。
4. **原生 MethodChannel 扩展**（`app/lib/phone/android_shell_channel.dart` + Kotlin `PhonePlugin.kt`）
   - 新增 `AndroidShellExecResult`、`prepareBridgeShell`、`execute`。
   - Kotlin 新增 channel 方法：`phoneBridgePrepareShell`、`androidShellExecute`、`phoneBridgeScreenStatus/Start/Stop/Frame/Input/Touch`。
   - root 命令走 App 自身 `su`，不依赖 KSU 模块；privileged 走现有 Shizuku/ADB shell。
5. **常驻前台服务**（`PhoneBridgeHeadlessService.kt`）
   - 独立于 Flutter UI 保持手机桥连接；OkHttp WebSocket 连接电脑端。
   - 从 `FlutterSharedPreferences` 读取 `flutter.phone_bridge_ws_url` / `flutter.custom_web_url`、token、tier、backend。
   - 处理 `hello`/`exec`/`screen`/`touch` 等消息并驱动 `PhoneBridgeScreen`；同时处理 `screen` 的 `sync` 动作。
   - Manifest 注册为 `exported=true`、`permission=android.permission.DUMP`、`foregroundServiceType=specialUse`。
6. **手机桥详情/审计页**（`app/lib/ui/remote/phone_bridge_page.dart`）
   - 显示状态、当前执行档位、root/su 检查、设备名、执行次数。
   - 最近命令审计列表：命令文本、时间、耗时、模式、退出码。
7. **手机桥文件下载（2026-12-16 新增）**
   - 桌面插件新增 `POST /dsh-go/phone/manage/send-file`、`GET /dsh-go/phone/download`（token 校验、30 分钟 ticket、`Content-Disposition`、Range/206 支持）以及工具 `phone_send_file`；通过手机桥 WebSocket 发送 `{type:'file-offer', id, name, size, mime, url}`。
   - App `PhoneBridgeClient` 收到 `file-offer` 后把 `ws(s)` 地址转为 `http(s)`，用 `HttpClient` 流式下载到临时文件，每约 300ms 上报 `file-progress`。有 `dest` 时调用 `dsh/files` 的 `saveToPath` 保存到模型指定的手机路径，无 `dest` 时沿用 `saveToDownloads` 保存到 `Download/DSH-Go`，完成后回传 `file-result`。大文件走 App 自己的 HTTP 下载通道，不依赖 ADB 分片或插件中转。
   - **自定义保存路径**：`phone_send_file` 工具新增 `dest`（绝对路径或相对 `/sdcard` 的路径；以 `/` 结尾视为目录并拼接文件名）与 `target`（`auto`/`app`/`ksu`）。App 端 `FilesPlugin.saveToPath` 支持共享存储（有全文件访问权限时直接写入，否则 Android 10+ 走 MediaStore）及 App 可访问的其他绝对路径；KSU 端按 root 权限直接写入并创建父目录。
   - **KSU 模块文件接收**：`dsh-go-ksu` 的 `cmd/dsh-bridge/file.go` 新增 `file-offer` 处理，使用插件附带的 `downloadUrl` 流式下载到 `dest`（默认 `Download/DSH-Go/name`）后回传 `file-result`。更新后的模块包为 `dsh-go-ksu-1.4.8.zip`（GitHub Releases），完整源码快照在 `ksu-module/`（含 `cmd/dsh-bridge/main.go` 的 `case "file-offer": go handleFileOffer(client, message)` 与 `file.go`）。
   - 电脑端「手机桥」面板新增「发送文件到手机」卡片：输入电脑上的文件绝对路径后点击按钮（或回车），直接调用 `send-file` 接口；发送成功/失败会显示在卡片和最近命令审计中。
8. **TCP/UDP 端口转发（`phone_tunnel`，2026-12-17 新增）**
   - 桌面端插件 `lib/index.js`：`phone_tunnel` 新增 `proto: 'tcp' | 'udp'`（默认 `tcp`）；`start` 按协议分别用 `net.createServer` 或 `dgram.createSocket('udp4')` 监听 `127.0.0.1:localPort`；UDP 按 `rinfo.address:rinfo.port` 维护会话、120 秒空闲回收；`list` 返回 `proto`，`stop` 可按 `proto` 精确关闭。新增 `createUdpSocket`、`tunnelServers['proto:port']`、`sendTunnelFrame`、`closeTunnelSocket`。
   - App 端 Dart `phone_bridge.dart`：`_tunnels` 支持 TCP `Socket` 与 UDP `RawDatagramSocket`（150 秒空闲），处理文本控制帧与二进制隧道帧（`[1 字节 idLen][id][payload]`）；`PhoneBridgeHeadlessService.kt` 同步新增 Kotlin `DatagramSocket` 转发、`openTunnel(..., proto)`、`drainUdpTunnel` / `pumpUdpTunnel` 等。App 通道仅使用普通 Socket，**不需要 root / Shizuku**。
   - KSU 模块 `cmd/dsh-bridge/tunnel.go`：`open(id, proto, host, port, timeoutMs)` 按 `proto` 调 `net.DialTimeout`，UDP 缓冲 65535；`main.go` 的 `handleTunnel` 解析并传递 `proto`。
   - 限制：仅端口级 TCP/UDP 转发，不支持 ICMP、原始 IP、UDP 广播/组播；App 通道受应用权限限制，无法访问部分系统本地服务。

**DSH Go 远程主机放行下载路由（必须）**：`dsh-go-bridge` 的默认路由守卫只放行 `upgrade /dsh-go/phone`，会拦截普通 HTTP 下载请求（返回 401，响应头 `X-Dsh-Go-Guard: reject`）。需要在 DSH profile 的 `cordis.patch.yml` 中加入：

```yaml
- id: dsh-go-bridge
  config:
    openRoutes:
      - exact /dsh-go/phone/download
```

加入后配置热重载即可生效，无需重装 APK；随后手机端可正常接收文件（默认 `Download/DSH-Go`，也可由 `dest` 指定任意保存路径）。若走 KSU 通道，另需安装 `dsh-go-ksu-1.4.8.zip`（GitHub Releases） 并保持 KSU 通道在线。

### 3.2 虚拟屏（App 内直接拉起）

功能点：

1. **`PhoneBridgeScreen.kt`**（来自 1.6.1，并补充至 touch5）
   - 通过 `BackgroundControl` 申请特权虚拟屏通道，启动指定包名的虚拟显示。
   - `start(pkg, shortSide, tier, backend, fps, previewShortSide, quality)`，`stop()`，`frame(after)`，`input(action, x, y, x2, y2, durationMs, key, text)`，`touch(input, x, y)`。
   - 支持 `tap / long / swipe / keyevent / text`；`keyevent` 支持返回、桌面、多任务。
   - root 档位使用常驻 `TouchInjectorMain` 连续触摸注入；非 root 或注入器启动失败时回退到 `input -d <displayId> motionevent`。
   - 手机桥协议支持 `{"type":"touch","input":"down|move|up|cancel","x":...,"y":...}`，以及 `{"type":"screen","action":"sync"}`。
2. **`BackgroundControl.kt` 扩展**
   - 新增 `hasTask()`：检测当前是否被后台任务占用。
   - 新增 `virtualScreenChannel()` / `markVirtualScreenActive()`：给手机桥虚拟屏借用已有通道，期间阻止普通后台任务抢占（`screenActive` 守卫）。
3. **预览/帧率优化（60fps）**
   - `PrivilegedProtocol.kt` 新增协议字段：`allowLocked`、`previewFps`、`previewShortSide`、`previewQuality`。
   - `PrivilegedDisplayCore.kt`：
     - `ALLOW_LOCKED` 时锁屏也允许创建/维持预览；Android 14+ 增加 `OWN_DISPLAY_GROUP` + 反射 `VIRTUAL_DISPLAY_FLAG_ALWAYS_UNLOCKED`。
     - 预览按请求的 fps/shortSide/quality 配置编码。
     - 720p 预览最长边放宽到 1800；帧上限 1MB（短边 ≥720）或 512KB。
     - 使用 `previewSignature` 采样哈希（48×96 采样）代替全像素比较，并计算黑帧比例，避免每帧大数组分配。
     - **长动画内存卡顿修复**：`renderPreview` 复用 `previewPixels` ByteBuffer 与 `previewSourceBitmap` / `previewScaledBitmap`，不再每帧分配约 9MB 的 ARGB 缓冲和位图，避免长时间动画下 GC 抖动不断累积直至画面冻住。
   - `BackgroundPreviewState.kt`：
     - 新增 `Tuning(intervalMs, shortSide, quality, maxBytes)`、`configureTuning()`、`tuning()`。
     - Frame 不再保留完整 `IntArray`，只存 `pixelHash` + JPEG。
     - 取消 `lastPublished` 双重限速（原实现把 30fps 卡成约 15fps）；只限制采集开始间隔。
     - `observationUnavailable` 不再被 `blocked` 无条件吞掉。
4. **触摸注入（touch2–touch5）**
   - 手机桥新增 `type:"touch"` 连续触摸消息与 `phoneBridgeScreenTouch` channel 方法，网页查看器的按下/移动/抬起/取消现在会真正注入虚拟屏（旧版 `HeadlessService` 与 Flutter 客户端都没有处理 `touch`，导致“虚拟屏能拉起但无法点击”）。
   - 新增 `TouchInjectorMain.kt`（root 档位）：常驻 `app_process` 进程，从 stdin 读取 `down/move/up/cancel x y`，用反射构造 15 参 `MotionEvent.obtain` 并调用 `InputManagerGlobal.injectInputEvent(ev, 0)` 连续注入，保留时间戳让系统 VelocityTracker 计算甩动惯性，不再每个事件 spawn 一次 `su` / `input`。
   - `PhoneBridgeScreen.start` 会预热注入器；注入器失败自动回退 `input -d <id> motionevent`；ADB/Shizuku 档位直接走 shell `input`（可用，但连续拖拽手感较硬）。
   - `proguard-rules.pro` 保留 `TouchInjectorMain` 类，避免 release 混淆/裁剪。

5. **长动画卡死修复（三端必修）**
   - **App**：上述 `PrivilegedDisplayCore.kt` 预览缓冲/位图复用。
   - **插件**（`lib/index.js`，1.0.5）：`sendViewer` 对 `type:'frame'` 在 `socket.bufferedAmount > 1MB` 时丢帧背压，避免浏览器消费不过来时 Node `ws` 无限缓存。
   - **前端**（`client/client.js`）：JPEG 快照路径改为单个可复用 `Image` + “只保留最新一帧”加载队列（不再每帧 `new Image` 堆积），并移除每帧 `setStatus` 更新触发的 React 重渲染；H.264/WebCodecs 实时路径保留，另有 4MB `bufferedAmount` 检查与关键帧等待。

6. **Kotlin 依赖**
   - `app/android/app/build.gradle.kts` 增加 `implementation("com.squareup.okhttp3:okhttp:4.12.0")`。

7. **实测结果**
   - App 通道 `tier=root` 下启动虚拟屏成功：`display=78 720x1564 com.android.settings seq=128`，可正常取帧。
   - touch2 实测用户确认“触控没问题”；touch3 常驻注入器解决甩动生硬；touch4 修复长动画逐渐卡死；touch5 增加权限档位未授权引导；1.9.1 时期的最终 APK 为 `DSH-Go-1.9.1-phonebridge.apk`（versionCode `12162009`，sha256 `c87322c3…bd68`，已由 2.0.0 版替换）。
   - App 通道虚拟屏走 JPEG 推流（30fps `screen-frame` JSON + base64）；KSU 模块路径才是 MediaCodec H.264 + WebCodecs，两者不要混淆。

### 3.3 自定义 Web 主机（把网页版 DSH 地址作为独立主机）

功能点：

1. **主机模型扩展**
   - `HostKind` 从 `{local, ssh, relay}` 扩展为 `{local, ssh, web, relay}`。
   - `HostRef.web`（kind=`web`, id=`web`）。
   - 所有 HostKind switch 分支补齐 `web`：连接、主机名、状态图标、主机切换器、通知、读取列表身份、岛屿页面、网页打开逻辑等。
2. **地址解析**
   - `WebHostTarget.parse(raw)`：解析 `http(s)://host/?token=...`，得到 `baseUri` 与 `token`；非 http(s) 返回 null；`launchUrl` 保留 token。
   - `normalizeCustomWebUrl` / `openCustomWebLink`：设置项弹窗、URL 规范化、保存后切换/打开 Web 主机。
3. **WebHostLink**
   - 实现 `HostLink` 接口，用 `DshClient` 连接自定义 Web 地址（带 token 与 Host 头、健康检查、自动重连/退避），让 app 能把它作为正常远程主机进行会话列表、聊天等操作。
4. **设置持久化**
   - `AppSettings.customWebUrl`，SharedPreferences key：`custom_web_url`（空值时 remove）。
   - 远程主机页“自定义 Web 地址”区：未设置显示添加入口；已设置显示 `_WebHostRow`（主机名、连接状态、编辑按钮）。
   - 主机切换器显示自定义 Web 主机行。
5. **WebView 打开**
   - `dsh_web_launcher.dart` 新增 `WebUrlDshWeb(Uri url)`；`web_home.dart` 支持直接渲染自定义 Web 地址页面。
6. **岛屿/状态**
   - `islandHostAllowed` 对 `HostKind.web` 返回 true；`islandHostUrlProvider` 用自定义 Web 地址与 token 构造岛屿地址。
   - `hostKindIcon/hostKindTint` 增加 web 分支。

### 3.4 其它基础改动

- `app/lib/app.dart`：启动时 `ref.read(phoneBridgeProvider)`，让手机桥连接随 App 存活。
- 多语言：新增 `lib/l10n/parts/phone_bridge_zh.arb`、`phone_bridge_en.arb`，补充 `state_*`、`web_*` 里的文案 key，并重新生成 `lib/l10n/app_*.arb` 与 `lib/l10n/gen/*`。
- `app/android/gradle.properties`：构建环境适配（当前值）：
  - `org.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m -XX:ReservedCodeCacheSize=192m`
  - `org.gradle.parallel=false`、`org.gradle.workers.max=2`
  - `kotlin.daemon.jvmargs=-Xmx1792m`
  （可按机器情况调整，不影响功能；堆开得过大反而可能被系统 OOM 杀守护进程。）

---

### 3.5 1.9.1 基线时期修复记录（2026-12-16，最终版 touch5；该补丁已适配到 2.0.0）

1. **本地引擎 bug 修复**
   - 问题：干净 1.9.1 源码构建的 APK 缺少 `assets/runtime/`，本机引擎报 `runtime failed; system service recreation disabled` 与 `reset failed: runtime/manifest.json`；运行时 rootfs 与 proot 库未被计入 APK。
   - 修复：从官方 1.9.1 ARM64 APK 提取 `assets/runtime/*` 与 `lib/arm64-v8a/lib{proot,proot-loader,talloc,android-shmem}.so`，放入源码树 `runtime/out/arm64-v8a/assets/runtime/` 与 `runtime/out/arm64-v8a/jniLibs/arm64-v8a/` 后重新构建。
   - 验证：安装后 `runtime ready in 19s`、`launch method: proot`、`DSH is listening at http://127.0.0.1:3080`。
   - 资料包提供 `runtime-fix/fix-runtime.sh` 一键复现该修复，并附 manifest 与 jniLibs 参考副本。
2. **虚拟屏点击无效修复**
   - 手机桥新增 `touch` 消息与 `phoneBridgeScreenTouch` MethodChannel；修复 `PhoneBridgeHeadlessService` 与 Flutter `PhoneBridgeClient` 都未处理 `type:"touch"` 的问题。
   - 新增 `TouchInjectorMain.kt` 常驻注入器（root 档位）并接入 `PhoneBridgeScreen.touch()`。
3. **虚拟屏长动画逐渐卡死修复**
   - App 预览复用缓冲/位图；插件 `sendViewer` 1MB 背压；前端单 `Image` + 最新帧队列、取消每帧 React 状态更新。
4. **桌面端插件更新**
   - `plugin/dsh-go-phone/`（package version `1.0.5`）与 `patches/dsh-go-phone-plugin.patch` 同步包含上述插件/前端修复、触摸转发、H.264/WebCodecs 查看器与 `sync` 请求处理。
5. **权限档位未授权引导（2026-12-16 晚，touch5）**
   - `remote_screen.dart` 的 `_editPhoneBridgeTier`：选择 Shizuku/ADB 档位时先查 `AndroidShellChannel().status()`；若 `shizuku.running && shizuku.granted` 与 `adb.paired` 均不满足，不调用 `setTier`（保持原配置），跳转 `AndroidShellPage(notice: l10n.phoneBridgeShellPermissionNotice)`；从 Android Shell 页面返回后再次检测，只有满足任一授权来源时才 `setTier(PhoneBridgeTier.privileged)` 并自动连接，否则不改变原配置。
   - `android_shell_page.dart`：`AndroidShellPage` 新增可选 `notice` 参数，在首帧后通过 `ScaffoldMessenger` 于底部显示灰色浮动 SnackBar（白色文字，4 秒），文案为“需授权 ADB / Shizuku 权限”；中英文新增 key `phoneBridgeShellPermissionNotice`。

---

### 3.6 v2.0.0 适配更新与资源包补充（2026-12-16）

**适配结果**
- 官方基线：v2.0.0（commit `da15c4d81dc13aaec5f3e96c2fbe6e873042e27c`）。v2.0.0 完整补丁（44 文件）在原版 v2.0.0 上 `git apply --3way` **零冲突**；`flutter pub get` 与 `flutter analyze lib` 通过；`l10n_merge.py` 重新生成 104 parts / 10960 keys。
- 2.0 变化核对：`remote_screen.dart`、`hosts_state.dart` 与 1.9.1 相比无变更；`connection_state.dart` 新增仅 SSH 使用的 `agentHostProvider`，不影响 `HostKind.web`；所有 `HostKind` 引用处与其他文件做差异检查后无需额外补 switch 分支；Kotlin `PhonePlugin` / `BackgroundControl` / `Preview` / `PrivilegedDisplayCore` 的旧补丁全部干净叠加，`PrivilegedDisplayCore.kt` 按 2.0 基线保留 CRLF 行尾，实际差异仅 91 插入 / 18 删除（不是整文件重写）。
- 2.0 官方 APK：`dsh-go-2.0.0-arm64.apk`，287,809,158 字节，sha256 `38833f7310f538d1f66153f068a3588721a00c4072f8b698a1729b462913ca2a`。
- 2.0 runtime：`r17-dsh0.3.0-rc.2-node24.22.3-ubuntu24.04.5-3909bb1ea8f6`，rootfs `rootfs-arm64-v8a.tar.xz` 201,216,924 字节，sha256 `3ae6340afc6c794aa813fcf78ad45a4210a4269731338b6cc9fa28101589515d`；已用 `fix-runtime.sh` 从官方 2.0 APK 提取并打入本资料包 APK。
- 最终 APK：`DSH-Go-2.3.3-phonebridge.apk`（GitHub Releases），versionName `2.3.3`，versionCode `12270049`，288,329,424 字节，sha256 `ee36800e514589caea3c8c562029503b04b279e700016c91d5c268611136d401`，签名证书 SHA-256 仍为 `e175c6811128a9f6acf3f8a079d3f1dff0c75a54df9c0f058dae347fd20e97f6`（可直接覆盖安装保留数据）。已确认 APK 内含 `assets/runtime/manifest.json`、rootfs、4 个 proot 库与 `TouchInjectorMain` / `phoneBridgeScreenTouch` / `dsh-bridge-touch`。

**本次资源包补充项**
1. **补全桌面端插件文件**：此前 `plugin/dsh-go-phone/` 只放了 3 个文件，缺少 `package.json` 引用的 `assets/icon.svg`、`cordis.patch.yml`、`README.md`，以及 `lib/adb-wire.js`、`docs/panel.png`；现已全部补齐，并附带 `plugin/test-harness.mjs`（独立插件协议回归/冒烟测试）。
2. **gradle wrapper**：官方 2.0 仓库的 `.gitignore` 忽略 `gradlew`、`gradlew.bat`、`gradle/wrapper/gradle-wrapper.jar`，干净源码树直接构建会报 wrapper 缺失。资料包新增 `gradle-wrapper/`（Gradle 9.3.1，来自 1.9.1 同款 wrapper），`apply-port.sh` 与 `build-apk.sh` 会自动补齐。
3. **自动化脚本 `scripts/`**：
   - `apply-port.sh <源码目录> <官方同版本 APK>`：校验干净 git 树 → 应用 v2.0.0 完整补丁 → 补 gradle wrapper → 提取 runtime。
   - `build-apk.sh <源码目录>`：自动定位 Flutter/JDK/Android SDK，重跑 l10n 合并、`pub get`、`analyze`、`flutter build apk --release --flavor arm64 --no-pub` 并打印 APK 与 sha256。
   - `make-patches.sh <源码目录> <基线 ref> [补丁前缀]`：重新生成完整 patch、`per_file/`、`modified_files/` 并做反向应用校验。
   - `verify-kit.sh`：校验 `MANIFEST.sha256`、APK 内 runtime、补丁压缩包。
   - `fetch-official-apk.sh <tag> [目标路径]`：从 GitHub Release 下载对应版本官方 arm64 APK。
   - `pack-kit.sh [补丁前缀]`：生成补丁 zip、MANIFEST.sha256，并同步/重打包 full 与 source 交付 zip。
4. **runtime-fix 更新**：`runtime-fix/assets/runtime/manifest.json` 与 `jniLibs/arm64-v8a/` 更新为 2.0.0 参考文件，新增 `runtime-fix/official-2.0.0.sha256`；README 更新了 r17 runtime 参数与版本匹配警告。
5. **旧补丁归档**：1.9.1 的完整补丁、per_file 与补丁 zip 移入 `patches/legacy-1.9.1/`；`patches/` 根目录现为 v2.0.0 补丁（`per_file/` 71 个，反向校验通过）。
6. **文档更新**：本 README 增补 2.0 基线、构建注意事项（必须用 `flutter build` 才会写入 `local.properties` 的 `flutter.versionName`，直接 `gradlew` 会得到 versionName `1.0`）、脚本用法与校验信息。

**构建踩坑记录**
- 直接 `./gradlew :app:assembleArm64Release` 虽然能成功编译并生成 APK，但 `versionName` 会是 `1.0`（Flutter Gradle 插件在 `flutter build` 时才写入 `local.properties`）；请用 `flutter build apk --release --flavor arm64 --no-pub` 或 `scripts/build-apk.sh`。
- 2.0 基线 `PrivilegedDisplayCore.kt` 为 CRLF，应用旧 LF 版补丁后差异会被放大成整文件变更；维护补丁时需保持基线行尾（本次已还原为 CRLF，diff 91/18）。
- 内存紧张的构建机沿用 `gradle.properties` 的 `-Xmx2048m` / `kotlin.daemon.jvmargs=-Xmx1792m` / `parallel=false` / `workers.max=2`，2.0 构建实测成功（约 207 秒）。
- **`shared_preferences_android` 必须钉在 2.5.4（`app/pubspec.yaml` 的 `dependency_overrides`）**：2.5.5 把原生实现换成了 native interop，本 App 的引擎里 Dart 侧插件注册找不到对应实现，`MissingPluginException` 会让设置读不出来（自定义 Web UI 地址存不上、手机桥开关灰色）；官方 2.3.3 用的就是 2.5.4。
- **不要对 `libapp.so` 做字节级“路径脱敏”**：Flutter 把 Dart 插件注册库 URI（`-Dflutter.dart_plugin_registrant=`，默认在开发机 home 下）编进该文件；替换字符串会改坏 URI，导致所有插件失效。要在中性路径（不含用户名的目录，如 `/var/tmp/...`）下 `flutter build`，产物天然不含开发机路径。

---

### 3.7 2026-12-17 资源包整理：大文件下载 + TCP/UDP 隧道

**本次更新内容**

1. **手机桥大文件下载（`phone_send_file`）**
   - 插件新增 `phone_send_file` 工具、`POST /dsh-go/phone/manage/send-file` 与 `GET /dsh-go/phone/download`（ticket、Range/206、`Content-Disposition`）；通过手机桥 WS 发送 `file-offer`，App 用自身 HTTP 通道流式下载，支持 `file-progress` / `file-result`。
   - 保存路径可由模型指定：`dest` 支持绝对路径或相对 `/sdcard` 的路径，以 `/` 结尾视为目录；无 `dest` 时默认 `Download/DSH-Go/<文件名>`。
   - App 端 `FilesPlugin.kt` 增加 `saveToPath`（共享存储优先直写，否则 Android 10+ MediaStore；也支持 App 可访问的非共享绝对路径）；KSU 端 `cmd/dsh-bridge/file.go` 以 root 直接创建父目录并写入 `dest`。
   - `dsh-go-bridge` 路由守卫必须在 profile `cordis.patch.yml` 的 `openRoutes` 中放行 `exact /dsh-go/phone/download`，否则下载请求会得到 401（`X-Dsh-Go-Guard: reject`）。
   - 电脑端手机桥面板新增「发送文件到手机」卡片，直接调用 `send-file`。
2. **`phone_tunnel` 支持 TCP 与 UDP**
   - 插件：`phone_tunnel` 新增 `proto` 参数，UDP 监听 `127.0.0.1:localPort`，按来源地址维护会话（120 秒空闲回收）；`stop` 可按协议精确关闭，`list` 显示协议。
   - App：Dart `PhoneBridgeClient` 与 Kotlin `PhoneBridgeHeadlessService` 均实现 TCP/UDP 隧道；App 通道只使用普通 Socket，不需要 root/Shizuku。
   - KSU 模块：`cmd/dsh-bridge/tunnel.go` 和 `main.go` 支持 `proto`，模块版本升到 `1.4.8`。
   - 新增单元/冒烟验证已记录：mock phone 的 TCP/UDP 回显、`list`、`stop`；真机 KSU 通道 UDP/TCP 回显均通过。
3. **发布物与资料同步**
   - GitHub Releases 的 `DSH-Go-2.3.3-phonebridge.apk` 更新为包含全部功能的最终 APK：versionCode `12270049`，288,329,424 字节，sha256 `ee36800e514589caea3c8c562029503b04b279e700016c91d5c268611136d401`。
   - GitHub Releases 的 `dsh-go-ksu-1.4.8.zip`（sha256 `3ad35194c7bd842b71e28153137a77962be77c1430a2a022cb1d44323432677c`）替换 1.4.7。
   - 本仓库 `plugin/` 同步最新 `client/client.js`、`lib/index.js`、`package.json`、`README.md` 等全部文件；插件 README 补充 `phone_send_file`、`phone_tunnel` TCP/UDP、相关路由与协议说明。
   - `ksu-module/` 从仅含 `file.go` 扩展为完整源码快照：`build.sh`、`go.mod/go.sum`、`cmd/dsh-bridge/{main.go,tunnel.go,file.go,status.go}`、`internal/screen/helper.go`、`stage/src/dshvd/DshVdMain.java`、`stage/AndroidManifest.xml`、`stage/screen-helper/classes.dex`、`watchdog/watchdog.c`、`module/`、`README.md`。
   - `patches/` 重新生成：73 个 `modified_files/`、73 个 `per_file` 补丁、完整补丁和 `dsh-go-phone-plugin.patch`；反向校验通过。

---

## 4. 文件级改动清单

### 4.1 修改的已有文件（33 个）

| 文件（相对仓库根） | 修改内容 |
|---|---|
| `app/android/app/build.gradle.kts` | 增加 `com.squareup.okhttp3:okhttp:4.12.0` 依赖，供 headless service 使用 |
| `app/android/app/proguard-rules.pro` | 保留 `TouchInjectorMain`（`-keep class ...phone.bridge.TouchInjectorMain { *; }`），防止 release 裁剪/混淆常驻注入器 |
| `app/android/app/src/main/AndroidManifest.xml` | 注册 `.phone.bridge.PhoneBridgeHeadlessService`（exported、DUMP 权限、specialUse 前台服务） |
| `app/android/app/src/main/kotlin/.../files/FilesPlugin.kt` | 新增 `saveToDownloads { path, name, mime }` 与 `saveToPath`（自定义保存路径；共享存储/MediaStore/App 可访问绝对路径） |
| `app/android/app/src/main/kotlin/.../phone/PhonePlugin.kt` | 新增 `bridgeOwner`、`bridgeScreen`；新增 7 个手机桥 MethodChannel 方法（含 `phoneBridgeScreenTouch`） |
| `.../phone/background/BackgroundControl.kt` | 新增 `screenActive`、`hasTask()`、`virtualScreenChannel()`、`markVirtualScreenActive()`；任务抢占保护 |
| `.../phone/background/BackgroundPreviewState.kt` | 预览调参、hash 去重、取消双限速、Frame 结构精简 |
| `.../phone/background/PrivilegedDisplayCore.kt` | 锁屏豁免、预览 fps/尺寸/质量、采样 hash、黑帧检测、预览缓冲与位图复用（修复长动画逐帧 9MB 分配造成的卡死） |
| `.../phone/background/PrivilegedProtocol.kt` | 新增 `ALLOW_LOCKED`/`PREVIEW_FPS`/`PREVIEW_SHORT_SIDE`/`PREVIEW_QUALITY` 常量 |
| `app/android/gradle.properties` | 调整 Gradle/Kotlin 编译堆内存与并行度（当前 `-Xmx2048m` / `-Xmx1792m` / `workers.max=2`，见构建注意） |
| `app/lib/app.dart` | import 并初始化 `phoneBridgeProvider` |
| `app/lib/l10n/app_en.arb` / `app_zh.arb` | 合并后的主 ARB（由 l10n_merge 生成） |
| `app/lib/l10n/gen/app_localizations*.dart` | 生成的本地化代码（3 个） |
| `app/lib/l10n/parts/state_en.arb` / `state_zh.arb` | 增加 `stateHostWebLabel` 等 web 主机文案 |
| `app/lib/l10n/parts/web_en.arb` / `web_zh.arb` | 增加自定义 Web 主机相关文案 |
| `app/lib/phone/android_shell_channel.dart` | 新增 `AndroidShellExecResult`、`prepareBridgeShell()`、`execute()` |
| `app/lib/state/connection_state.dart` | 新增 `WebHostLinkFactory`、`webHostLinkFactoryProvider`；`hostLinkProvider`/`hostNameProvider`/连接逻辑支持 `HostKind.web` |
| `app/lib/state/hosts_state.dart` | `HostKind.web`、`HostRef.web`、解析/标签支持 web |
| `app/lib/state/notify_state.dart` | 通知相关 HostKind switch 补 `web` |
| `app/lib/state/read_list_identity.dart` | web 主机的 ReadListIdentity（baseUri + token hash + epoch） |
| `app/lib/state/settings_state.dart` | `AppSettings`/`SettingsController` 增加 `customWebUrl` 与四个手机桥设置字段及持久化 setter |
| `app/lib/ui/plugins/islands/island_gate.dart` | web 主机允许岛屿路由，并生成岛屿 URL |
| `app/lib/ui/remote/host_status.dart` | web 主机图标/色调 |
| `app/lib/ui/remote/host_switcher.dart` | 主机切换器显示自定义 Web 主机行 |
| `app/lib/ui/remote/remote_screen.dart` | 新增手机桥设置区（开关/配对码/档位/WS 地址/状态）与自定义 Web 区；三个编辑弹窗；`_WebHostRow`；未授权选择 Shizuku/ADB 时跳转 Android Shell 并仅授权后自动切换 |
| `app/lib/ui/phone/android_shell_page.dart` | `AndroidShellPage` 新增可选 `notice` 参数，用于首帧后底部灰色 SnackBar 提示“需授权 ADB / Shizuku 权限” |
| `app/lib/ui/web/dsh_web_launcher.dart` | 新增 `WebUrlDshWeb`，按自定义 URL 打开 WebView |
| `app/lib/ui/web/web_home.dart` | 支持 `WebUrlDshWeb` 渲染；自定义 Web 入口 |
| `app/lib/l10n/parts/*` 等 | 见上 |

### 4.2 新增文件（12 个）

| 文件（相对仓库根） | 作用 |
|---|---|
| `app/android/app/src/main/kotlin/.../phone/bridge/PhoneBridgeHeadlessService.kt` | 前台常驻手机桥服务（OkHttp WebSocket，含 `screen-frame` 推流、`touch`、`sync`、文件下载、TCP/UDP 隧道，1028 行） |
| `app/android/app/src/main/kotlin/.../phone/bridge/PhoneBridgeScreen.kt` | 原生虚拟屏控制（含 `touch()` 与常驻注入器管理、回退 `input`，500 行） |
| `app/android/app/src/main/kotlin/.../phone/bridge/TouchInjectorMain.kt` | root 档位常驻触摸注入器：反射 15 参 `MotionEvent.obtain` + `InputManagerGlobal.injectInputEvent`（160 行） |
| `app/lib/remote/phone/phone_bridge.dart` | 手机桥协议客户端、命令执行、审计、`touch` 队列、文件下载、TCP/UDP 隧道（1249 行） |
| `app/lib/remote/phone/phone_bridge_native.dart` | MethodChannel 封装（屏幕状态/帧/输入/`touch` 等，186 行） |
| `app/lib/remote/web/web_host_link.dart` | 自定义 Web 主机的 HostLink 实现（223 行） |
| `app/lib/remote/web/web_host_target.dart` | 网页版 URL 解析模型（38 行） |
| `app/lib/state/phone_bridge_state.dart` | 手机桥 Riverpod 状态与设置联动（200 行） |
| `app/lib/ui/remote/phone_bridge_page.dart` | 手机桥状态/审计详情页（154 行） |
| `app/lib/ui/web/custom_web_link.dart` | 自定义 Web 地址编辑弹窗与打开逻辑（103 行） |
| `app/lib/l10n/parts/phone_bridge_zh.arb` | 手机桥中文字符串（54 行） |
| `app/lib/l10n/parts/phone_bridge_en.arb` | 手机桥英文字符串（54 行） |

> 注：`modified_files/` 里包含了 `lib/l10n/app_*.arb` 和 `lib/l10n/gen/*` 这些生成文件，便于对照；移植到新版时建议用 `parts` 重新生成而不是直接整文件覆盖。
>
> 桌面端插件修复文件在 `plugin/dsh-go-phone/`（完整包文件：`package.json`、`cordis.patch.yml`、`README.md`、`assets/icon.svg`、`client/client.js`、`lib/index.js`、`lib/adb-wire.js`、`docs/panel.png`）；更新并重启 DSH 服务后才会加载新的插件逻辑。此前只打包了 `client.js`/`index.js`/`package.json` 三个文件，直接覆盖安装会导致 `cordis.patch.yml`、`adb-wire.js`、图标等缺失。

### 4.3 关键持久化 key（兼容 1.6.1 旧数据）

- `custom_web_url`
- `phone_bridge_enabled`
- `phone_bridge_token`
- `phone_bridge_tier`（`auto/root/privileged/user`）
- `phone_bridge_ws_url`
- `phone_bridge_device_id`（SharedPreferences 中由 controller 生成/读取）

Kotlin HeadlessService 读取 Flutter 前缀后的 key：`flutter.phone_bridge_ws_url`、`flutter.custom_web_url`、`flutter.phone_bridge_token`、`flutter.phone_bridge_tier`，以及原生读到的 backend 信息。

---

## 5. 适配官方最新版 DSH Go 的步骤

以目标版本源码目录（下称 `<NEW_DSH>`）为例：

### 步骤 1：准备干净源码

```bash
git clone https://github.com/ccch1mneyyy/dsh-Go.git <NEW_DSH>
cd <NEW_DSH>
git checkout <最新官方 tag/commit>
```

确认这是干净树，不要混入旧版本构建产物。官方 2.0 仓库 `.gitignore` 忽略 `gradlew` / `gradle-wrapper.jar` / `local.properties`，资料包已提供 `gradle-wrapper/`，使用 `scripts/apply-port.sh` 会自动补齐。

### 步骤 2：应用补丁或复制文件

优先使用脚本一键完成（基线是 v2.0.0，需要同版本官方 APK 提取 runtime）：

```bash
bash /path/to/dsh-go-phone/app-mod/scripts/apply-port.sh <NEW_DSH> /path/to/dsh-go-2.0.0-arm64.apk
```

或手动应用完整补丁（基线是 v2.0.0）：

```bash
git apply --3way /path/to/dsh-go-phone/app-mod/patches/dsh-go-2.3.3-phonebridge-full.patch
# 手动补齐 gradle wrapper（若 <NEW_DSH>/app/android/gradlew 不存在）
cp -a /path/to/dsh-go-phone/app-mod/gradle-wrapper/* <NEW_DSH>/app/android/
```

桌面端插件（另一个仓库 `dsh-go-phone`）单独应用补丁，或直接以 `plugin/dsh-go-phone/` 中对应文件覆盖：

```bash
git -C /path/to/dsh-go-phone apply --3way /path/to/dsh-go-phone/app-mod/patches/dsh-go-phone-plugin.patch
```

或者按文件逐个应用：

```bash
for p in /path/to/dsh-go-phone/app-mod/patches/per_file/*.patch; do
  git apply --3way "$p" || echo "需要手工合并: $p"
done
```

也可以直接把 `modified_files/app/...` 对应文件复制到 `<NEW_DSH>/app/...`，但**新版已修改的同一文件不要盲覆盖**，要对照补丁手工合并。

重点检查/合并的位置：

1. `HostKind` 枚举 switch：`app/lib/state/hosts_state.dart`、`connection_state.dart`、`notify_state.dart`、`read_list_identity.dart`、`island_gate.dart`、`host_status.dart`、`host_switcher.dart`、`dsh_web_launcher.dart`、`web_home.dart`、`remote_screen.dart` 等。Dart 编译器会帮助找全。
2. `settings_state.dart`：只新增字段、key 和 setter，保留新版原有的凭据加载/新设置逻辑。
3. `app/lib/app.dart`：加入 `phoneBridgeProvider` 初始化 import 与 `ref.read`。
4. Kotlin `PhonePlugin.kt`：新增方法并保留新版已有方法；确认 `control.shell.execute` 签名是否变化。
5. Kotlin `background/`：把 `PhoneBridgeScreen` 需要的 `BackgroundControl` 扩展、协议字段、预览调参移植过去；保留官方新版对 `PrivilegedDisplayCore` 的任何安全/释放逻辑修改（对照补丁合并，不要整文件回退到 1.9.1）。
6. `AndroidManifest.xml`：在 `<application>` 内追加 `PhoneBridgeHeadlessService` 的 `<service>` 声明。
7. `build.gradle.kts`：确认 OkHttp 依赖是否存在，没有再加。

### 步骤 3：处理 l10n

不要手写改 `lib/l10n/gen/*`。把新增/修改的 `lib/l10n/parts/*.arb` 复制过去后按仓库脚本重新生成：

```bash
cd <NEW_DSH>/app
# 仓库原有的 l10n 合并工具（路径以新版为准）
python3 tool/l10n_merge.py
flutter gen-l10n
```

生成后再编译检查 `app_localizations*.dart`。

### 步骤 4：处理运行时资源（极重要）

**干净源码树通常没有 `runtime/out` 目录**，直接 `flutter build apk` 会得到缺 `assets/runtime/manifest.json` 的 APK。安装后本机引擎会报：

```
[dsh-app] runtime failed; system service recreation disabled
[dsh-app] reset failed: runtime/manifest.json
```

修复方法（任选其一）：

**方案 A（最快）：从同版本官方 release APK 提取运行时**

```bash
# 下载官方最新版 arm64 APK 到 /path/dsh-go-official.apk
mkdir -p /tmp/dsh-runtime
unzip -q /path/dsh-go-official.apk \
  'assets/runtime/*' \
  'lib/arm64-v8a/libproot.so' \
  'lib/arm64-v8a/libproot-loader.so' \
  'lib/arm64-v8a/libtalloc.so' \
  'lib/arm64-v8a/libandroid-shmem.so' \
  -d /tmp/dsh-runtime

OUT=<NEW_DSH>/runtime/out/arm64-v8a
mkdir -p "$OUT/assets" "$OUT/jniLibs/arm64-v8a"
cp -a /tmp/dsh-runtime/assets/runtime "$OUT/assets/runtime"
cp -a /tmp/dsh-runtime/lib/arm64-v8a/*.so "$OUT/jniLibs/arm64-v8a/"
```

**方案 B：本地构建 runtime**

```bash
cd <NEW_DSH>
runtime/build-runtime.sh arm64-v8a
```

（脚本会下载/构建 Ubuntu rootfs + Node + DSH，耗时较长，需网络/大量磁盘；产出的路径同样是 `runtime/out/arm64-v8a/assets` 与 `jniLibs`。）

**方案 C：使用本资料包脚本**

```bash
bash /path/to/dsh-go-phone/app-mod/runtime-fix/fix-runtime.sh <NEW_DSH> /path/to/official-2.0.0-arm64.apk
```

脚本会提取 `assets/runtime/*`（含 manifest 与 `rootfs-arm64-v8a.tar.xz`）和 4 个 proot 相关 `.so` 到 `runtime/out/arm64-v8a/`，并校验 manifest 与 rootfs；`runtime-fix/assets/runtime/manifest.json` 和 `runtime-fix/jniLibs/` 是参考副本。

### 步骤 5：编译

```bash
# 推荐：资料包脚本（自动定位工具链 + 补 wrapper + 校验 runtime + 重跑 l10n）
bash /path/to/dsh-go-phone/app-mod/scripts/build-apk.sh <NEW_DSH>

# 或手动执行
cd <NEW_DSH>/app
export JAVA_HOME=$HOME/dev/jdk-17
export PATH=$HOME/dev/flutter/bin:$HOME/dev/jdk-17/bin:$PATH
export ANDROID_HOME=$HOME/dev/android-sdk
export ANDROID_SDK_ROOT=$HOME/dev/android-sdk
python3 tool/l10n_merge.py
flutter pub get
flutter analyze lib
flutter build apk --release --flavor arm64 --no-pub
```

产物：`<NEW_DSH>/app/build/app/outputs/apk/arm64/release/app-arm64-release.apk`（或 `flutter-apk/app-arm64-release.apk`）。

构建注意：

- 当前 `app/android/gradle.properties` 采用 `org.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m -XX:ReservedCodeCacheSize=192m`、`org.gradle.parallel=false`、`kotlin.daemon.jvmargs=-Xmx1792m`、`org.gradle.workers.max=2`。此前用更大的堆（如 `-Xmx3072m` / `-Xmx3g`）在部分机器上会导致 Gradle daemon 被系统 OOM 杀掉（报 `Gradle build daemon disappeared unexpectedly`）；如确实 Kotlin 编译 OOM，再按可用内存小幅调高并先 `./gradlew --stop` 释放旧守护进程。
- 也可直接执行 `cd app/android && ./gradlew :app:assembleArm64Release`；产物位置在 `app/build/app/outputs/apk/arm64/release/app-arm64-release.apk`。**但直接 `gradlew` 不会写入 `flutter.versionName`，APK 的 versionName 会变成 `1.0`**；要得到正确版本号必须用 `flutter build apk --release --flavor arm64 --no-pub`。`flutter build apk` 偶发在最后打印 “Gradle build failed to produce an .apk file”，但 APK 实际已生成，检查文件时间和内容即可。
- 如果覆盖安装要求保留数据，需保持签名一致；我们测试 APK 的 DEBUG 签名 SHA-256 为 `e175c6811128a9f6acf3f8a079d3f1dff0c75a54df9c0f058dae347fd20e97f6`。
- 安装：`adb install -r <apk>`（或使用已验证的 root/ADB 传输方式推到手机后 `pm install -r /data/local/tmp/xxx.apk`）。

### 步骤 6：验证清单

安装后逐项确认：

1. App 关于版本 → 显示目标版本。
2. 远程主机页 → 出现“手机桥”区（开关、配对码、权限档位、自定义 WS 地址、状态行）以及自定义 Web 地址区，结构与 `reference_1.6.1/app/lib/ui/remote/remote_screen.dart` 一致。
3. 主机切换器 → 设置自定义 Web 地址后出现该主机并可连接；进入 Web 页面正常。
4. 启用手机桥、配置 token → 电脑端 `phone_status` 看到 `channel: app`、`tier: root`（若手机已授予 su），`appVersion` 为新版版本号。
5. 虚拟屏：`phone_screen start` 成功，屏幕尺寸/fps/quality 生效，`frame` 可取到画面；`stop` 正常释放。
6. 本机引擎：设置页“本机引擎”不再报错；查看
   `/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/logs/dsh.log`
   中应有：
   - `install ... runtime ready`
   - `launch method: proot`
   - `DSH is listening at http://127.0.0.1:3080`
7. `flutter analyze` 通过；关键路径（远程主机页/手机桥/自定义 Web）手动点一遍。
8. 虚拟屏触控：网页查看器点击/长按/拖拽/滑动、工具 `phone_screen tap/swipe/input` 都能生效；root 档位连续拖拽有惯性，ADB/Shizuku 档位为逐事件 `input` 回退。
9. 长动画稳定性：连续播放动画数分钟，画面不逐渐卡顿/不卡死；若发生 ADB 掉线，应是直接停止/报通道错误，重新连接并开启虚拟屏即可。
10. 插件更新：浏览器刷新后查看器触控与背压生效；如仍在看旧行为，重启 DSH 服务（或重载插件）使新的 `lib/index.js` 生效。

本次 1.9.1 实测记录（供参考）：
- 1.9.1 时期最终 APK：`DSH-Go-1.9.1-phonebridge.apk`，versionCode `12162009`，sha256 `c87322c3d291ed899692519482a84d449cbb6b3691e93de02dc15f95902cbd68`；已由 2.0.0 版替换。
- 虚拟屏：`display=78 720x1564 com.android.settings seq=128`，取帧成功；touch2 后触摸可用，touch3 常驻注入器改善拖拽/甩动，touch4 修复长动画卡死；touch5 校验 `flutter analyze lib` 无问题并构建成功。
- 权限引导：未授权时选择 Shizuku/ADB 档位会跳转 Android Shell 页并弹出底部灰色提示，原配置不变；返回后仅在 Shizuku 已授权或 ADB 已配对时自动切换档位。
- 手机桥：`channel=app`、`tier=root`，设备 id 保留，`appVersion=1.9.1+1`；ADB/Shizuku 档位虚拟屏可启动（不依赖 root），自动档位有 `su` 时会优先 root。
- 本机引擎：`runtime ready in 19s`，`DSH is listening at http://127.0.0.1:3080`，启动约 4.36 秒；修复前会报 `runtime failed` / `reset failed: runtime/manifest.json`。
- 注意：安装新 APK 如果再次出现“本机引擎 · 出错了”，先检查 APK 是否带 `assets/runtime/manifest.json` 与 `rootfs-arm64-v8a.tar.xz`，或重新运行 `runtime-fix/fix-runtime.sh`。

---

## 6. 已知注意事项 / 设计取舍

1. **必须以 1.6.1 结构为准**：不要让后续实现参考 1.8/1.9 中间版本的实验结构；`reference_1.6.1/` 中保留了手机桥 UI、协议、虚拟屏、Web 主机参考文件。
2. **手机桥与 KSU 模块无关**：App 端手机桥走 App 自己的 `su` / Shizuku / ADB；`ksu` 通道是外部模块提供的另一条备选通道。root 档位和虚拟屏要求系统已 root 并授权 `su`，或 privileged 档位 Shizuku/ADB 就绪。
3. **虚拟屏与后台任务互斥**：`screenActive` 期间 `prepareForTask`/`driverForTask` 会拒绝新任务，避免抢占屏幕通道；停止虚拟屏后复位。
4. **预览帧率**：60fps 依赖 `BackgroundPreviewState.begin` 只按 `intervalMs` 限速，以及采样 hash + 黑帧检测的性能优化；不要恢复 `lastPublished` 限速或每帧完整 `IntArray`。
5. **锁屏虚拟屏**：只在请求携带 `allowLocked` 时生效；`createDisplay` 在 Android 14+ 叠加 `OWN_DISPLAY_GROUP(2048)` 与反射的 `ALWAYS_UNLOCKED`。普通手机控制任务不受影响。
6. **l10n 键**：手机桥 key 使用 `phoneBridge*` 前缀；web 主机新增 key 在 `web_*` / `state_*`。新增 key 需要同时加到中英文。
7. **HeadlessService 权限**：Manifest 中 `android:permission="android.permission.DUMP"` 是为了限制外部绑定；不要删 `exported=true`（前台服务需要系统/自身拉起）。
8. **SharedPreferences 兼容**：保留 3.3 中列出的旧 key，升级覆盖安装不会丢失 token/WS/自定义 Web 地址。
9. **API 变化**：新版官方如果改动 `HostLink`、`DshClient`、`BackgroundControl`、`ShellExecutor`、`FlutterSharedPreferences` 等签名，按编译错误适配；不要改变对外行为与协议字段。
10. **发布签名**：若要正式分发/覆盖旧正式版，需要与旧版相同签名；当前 debug 签名只用于本机覆盖安装测试。
11. **本地引擎 runtime 不要漏且必须版本匹配**：干净源码默认没有 `runtime/out/arm64-v8a`，构建前务必执行 `runtime-fix/fix-runtime.sh <源码> <同版本官方 APK>` 或从官方 APK 手工提取；2.0.0 对应 runtime r17（旧 1.9.1 为 r16，不可混用）。最终发布包 `DSH-Go-2.3.3-phonebridge.apk` 已包含 r17 runtime。
12. **虚拟屏触控需要两端一起更新**：App 端没更新会点击无效；插件/前端没更新或没重启 DSH 服务则长动画背压/单 Image 修复不生效。App 通道是 JPEG 推流，KSU 模块才是 H.264/WebCodecs，不要把 KSU 路径的能力误当成 App 通道的能力。
13. **常驻触摸注入器仅 root 档位启用**：ADB/Shizuku 档位会回退到 `input motionevent`，功能可用但连续拖拽与甩动手感较硬；如需无 root 同样顺滑，需要把注入器接到特权 shell 通道（当前资料包未包含该扩展）。

---

## 7. 补丁与校验

- 完整 App 补丁：`patches/dsh-go-2.3.3-phonebridge-full.patch`（基线 v2.3.3 commit `da15c4d81dc13aaec5f3e96c2fbe6e873042e27c`）
- 旧版 1.9.1 补丁归档：`patches/legacy-1.9.1/`（完整补丁、per_file、补丁 zip）
- 桌面端插件补丁：`patches/dsh-go-phone-plugin.patch`（dsh-go-phone `1.0.0 → 1.0.5`）
- 补丁压缩包：`patches/dsh-go-2.0.0-phonebridge-patches.zip`（含完整补丁、71 个 per_file、插件补丁）
- 分文件补丁：`patches/per_file/`（71 个，已在干净 v2.0.0 上验证反向检查通过）
- 源文件副本：`modified_files/`（App，71 个）；`plugin/dsh-go-phone/`（桌面端插件完整 8 文件）+ `plugin/test-harness.mjs`；`ksu-module/`（KSU 1.4.8 源码快照）
- Runtime 修复：`runtime-fix/`（脚本 + 2.0 manifest + jniLibs + official-2.0.0.sha256）
- 构建辅助：`gradle-wrapper/`（Gradle 9.3.1）+ `scripts/`（apply-port / build-apk / make-patches / verify-kit / fetch-official-apk / pack-kit）
- 最终 APK：`DSH-Go-2.3.3-phonebridge.apk`（GitHub Releases）（versionName `2.3.3`，versionCode `12270049`，sha256 `ee36800e514589caea3c8c562029503b04b279e700016c91d5c268611136d401`）
- KSU 模块包：`dsh-go-ksu-1.4.8.zip`（GitHub Releases）（sha256 `3ad35194c7bd842b71e28153137a77962be77c1430a2a022cb1d44323432677c`，含 `file-offer` HTTP 下载/自定义 `dest` 保存、`phone_tunnel` TCP/UDP 双协议）
- 校验：`MANIFEST.sha256`
- 参考 1.6.1：`reference_1.6.1/`

如果在新版上补丁冲突，优先看 `modified_files/` 中对应文件的最终形态，再对照 `reference_1.6.1/` 的原始结构理解意图，按当前官方新版的架构合并。
