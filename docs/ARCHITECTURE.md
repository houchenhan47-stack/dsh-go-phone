# 架构与数据流

## 组件

| 组件 | 位置 | 语言/技术 | 作用 |
| --- | --- | --- | --- |
| 电脑端插件 `dsh-go-phone` | `plugin/` | Node ESM + 浏览器 JS/CSS | WS 手机桥服务端、7 个 agent 工具、虚拟屏页面与推流、文件 job、隧道、审计、内置 ADB 客户端 |
| DSH Go 修改版 App | `app-mod/`（补丁 + 修改文件） | Flutter / Dart + Kotlin | 「远程主机 → 手机桥」客户端；三档权限执行、虚拟屏取帧/触摸注入、文件保存、TCP/UDP 隧道 |
| KernelSU 模块 `dsh_phone` | `ksu-module/` | Go（NDK 交叉编译）+ shell + C watchdog | root 常驻通道：WS 客户端、exec、虚拟屏 helper 管理、H.264 推流、文件写入、隧道、开机自愈、可选无弹窗 ADB |
| LSPosed 模块 `dsh-stage` | `lsp-module/` | Java + smali/dex + LSPosed API 102 | 注入 `system_server`，修正虚拟屏 `displayGroupId` 并阻止息屏/锁屏休眠虚拟屏 |
| 虚拟屏 helper `dshvd` | `lsp-module/src/dshvd/` | Java（`app_process`，`classes.dex`） | MediaCodec H.264 编码、VirtualDisplay + SurfaceControl、触摸事件注入 |

## 通道仲裁

```
                 ┌──────────── PC: plugin/lib/index.js ────────────┐
手机 App ──WS───►│  app channel  ─┐                                │
（3 档权限）      │                ├─► 仲裁：ksu 优先，断线回退 app  ├─► tools / HTTP / 网页控制台
KSU 模块 ──WS───►│  ksu channel  ─┘                                │
（root）         └────────────────────────────────────────────────┘
```

- 两条通道可同时在线，插件保存两个连接（`app` / `ksu`），按 `ksu > app` 选择默认通道。
- 每次 `phone_exec` / `phone_screen` / `file-offer` / `tunnel` 可显式带 `target`，
  缺省按当前默认通道；通道断开时工具返回结构化错误，并在面板显示实际档位。
- 手机端 `hello.link` 上报 `tier`（`root`/`privileged`/`user`）、`preference`、
  `channel`、`capabilities`、`virtualScreen`、`backend` 等，电脑端据此决定可用功能
  （例如 `phone_adb` 仅在 `adb` capability + 无弹窗模式/密钥同步可用时暴露）。

## 虚拟屏数据流

1. `phone_screen start` → 插件经 WS 发 `screen {op:'start', pkg, shortSide, fps, quality}`。
2. 手机端创建虚拟 display（`dsh-background`，`OWN_DISPLAY_GROUP`）并启动 helper；
   KSU 通道走 `dshvd` MediaCodec H.264，App 通道走 JPEG 截图/推流。
3. 帧通过 WS 文本帧（KSU：`video` 元数据 + 二进制帧；App：`screen-frame` base64 JPEG）
   到达插件；插件推给 `/dsh-go/phone/screen-stream` 的浏览器客户端（WebCodecs H.264
   或 JPEG）。
4. 浏览器触摸事件 → HTTP `POST /dsh-go/phone/manage/screen/input` → WS `touch`
   （`down`/`move`/`up`/`cancel`，归一化 `x/y`）→ 手机注入 helper。
5. `dsh-stage` 模块保证主屏熄灭后虚拟屏仍在 `groupId 1` 且 `wakefulness 1`，
   `dshvd` 继续编码出帧。

## 文件发送

```
agent → phone_send_file(path, dest, target)
  → 插件创建后台 job，枚举文件（文件夹递归、跳过符号链接）
  → 为每个文件创建 ticket（30 分钟）+ file-offer（含 downloadUrl）
  → 手机（App/KSU）HTTP GET /dsh-go/phone/download?ticket=…&token=…（Range/206）
  → 手机写入 dest（默认 Download/DSH-Go/<name>），回传 file-progress / file-result
  → 面板轮询 /manage/send-file/status 显示进度
```

需要 profile 放行 `exact /dsh-go/phone/download`，否则路由守卫 401
（`X-Dsh-Go-Guard: reject`）。

## 隧道

`phone_tunnel` → 插件在 `127.0.0.1:localPort` 监听 → WS `tunnel open` → 手机连接
`host:remotePort`。TCP 逐连接转发；UDP 按来源地址维护会话，空闲 120 秒回收。
手机端断线时插件关闭对应本地监听并清理会话。

## KSU 开机与自愈

`module/service.sh`（late_start）：启动 `dsh-bridge`（root）、`watchdog` 守护、
ADB 自愈（key / adbd / TCP 5555）、`stage_heal()`（补装 `dsh-stage.apk`、用
`tools/lsql` 把 `modules` / `modules_state` / `scope` 写回 LSPosed 配置库）、
开机回放 `adb-mode` 设置。
