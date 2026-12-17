# 协议

## WebSocket 手机桥

- 端点：`WS /dsh-go/phone?token=<配对码>`（手机主动连电脑；反向代理需转发 Upgrade）。
- 认证：URL query `token` 与电脑端配置一致；不一致直接关闭连接。
- 编码：JSON 文本帧；KSU 视频帧另有关联的二进制帧。

### 服务端 → 手机

| type | 关键字段 | 说明 |
| --- | --- | --- |
| `welcome` | `device`/`link` 等 | 连接建立后下发 |
| `ping` | — | 空闲每 25 秒一次心跳 |
| `exec` | `id`, `command`, `timeoutMs` | 远程执行命令 |
| `screen` | `op`: `start`/`stop`/`frame`/`input`/`sync` 等 | 虚拟屏控制 |
| `touch` | `input`: `down`/`move`/`up`/`cancel`, `x`, `y`（0–1 归一化） | 触摸注入 |
| `tunnel` | `op`: `open`/`close`, `proto`: `tcp`/`udp`, `host`, `port`, `id` | 端口隧道 |
| `file-offer` | `id`, `name`, `size`, `mime`, `url`, `dest`, `downloadUrl`（可选） | 通知手机下载文件 |

### 手机 → 服务端

| type | 关键字段 | 说明 |
| --- | --- | --- |
| `hello` | `device`, `link`（`tier`, `preference`, `channel`, `capabilities`, `virtualScreen`, `backend`, `endpoint`） | 通道能力与档位 |
| `pong` | — | 心跳应答 |
| `result` | `id`, `exitCode`, `stdout`, `stderr`, `mode`（`root`/`privileged`/`user`） | 命令结果 |
| `screen-result` | JPEG base64 / 状态 | App 通道取帧结果 |
| `screen-frame` | base64 JPEG | App 通道推流帧 |
| `video` | 元数据 + 二进制帧（KSU） | H.264 推流 |
| `tunnel` | `open-ok` / `closed` / 数据 | 隧道事件 |
| `file-progress` / `file-result` | `id`, `sent`, `size`, 结果 | 文件进度与结果 |

## HTTP 管理接口

同一插件服务下注册：

| 方法与路径 | 认证 | 说明 |
| --- | --- | --- |
| `GET /dsh-go/phone/status?token=…` | 配对码 | 公开状态 |
| `WS /dsh-go/phone` | 配对码 | 手机连接 |
| `GET /dsh-go/phone/screen` | 浏览器 Cookie | 独立虚拟屏页面 |
| `WS /dsh-go/phone/screen-stream` | 浏览器 Cookie | 向浏览器推帧 |
| `GET /dsh-go/phone/manage/status` | 浏览器 Cookie | 侧边栏状态、最近审计 |
| `POST /dsh-go/phone/manage/token` | 浏览器 Cookie | 修改配对码 |
| `POST /dsh-go/phone/manage/disconnect` | 浏览器 Cookie | 断开手机 |
| `GET /dsh-go/phone/manage/screen/status` | 浏览器 Cookie | 虚拟屏状态 |
| `POST /dsh-go/phone/manage/screen/start` | 浏览器 Cookie | 启动虚拟屏（包名、短边） |
| `POST /dsh-go/phone/manage/screen/stop` | 浏览器 Cookie | 关闭虚拟屏 |
| `GET /dsh-go/phone/manage/screen/frame?after=…` | 浏览器 Cookie | 取最新 JPEG 帧（兼容旧客户端） |
| `POST /dsh-go/phone/manage/screen/input` | 浏览器 Cookie | 触摸 / 按键 / 文字注入 |
| `POST /dsh-go/phone/manage/send-file` | 浏览器 Cookie | 创建发送任务 `{path, dest, target}` → `{ok, jobId, job}` |
| `GET /dsh-go/phone/manage/send-file/status?id=…` | 浏览器 Cookie | 查询进度与结果 |
| `GET /dsh-go/phone/download?ticket=…&token=…` | ticket + 配对码 | 文件下载（30 分钟有效，支持 Range/206，需 `openRoutes` 放行） |

`download` 响应头包含 `Content-Type`、`Content-Disposition:
attachment; filename*=UTF-8''<name>`、`Content-Length`、`Accept-Ranges: bytes`。

## 文件下载 ticket

- 每个文件一个 ticket，保存在插件内存，有效期 30 分钟。
- `downloadUrl` 使用 `publicEndpoint`（若配置）或请求 origin 拼接。
- 手机端支持断点续传时通过 `Range` 请求续传（206）；ticket 失效返回 404，
  需重新创建发送任务。

## 配置与审计

电脑端配置 `~/.dsh/dsh-go-phone.json`（0600）：

```json
{
  "token": "<配对码>",
  "publicEndpoint": "ws://<host>/dsh-go/phone"
}
```

- 首次启动自动生成随机 token（18 字节 base64url）。
- 审计追加到 `~/.dsh/dsh-go-phone-audit.jsonl`（0600），每行一条 JSON；
  控制台回放最近 20 条（内存保留最多 200 条）。
- 手机端（App 与 KSU）各自保留本地审计日志。

## 错误码（常见）

| 错误 | 含义 |
| --- | --- |
| `file-ticket-not-found` | ticket 不存在或已过期 |
| `rootUnavailable` | 选择了 root 档但没有可用的 `su` |
| `empty-folder` | 待发文件夹为空 |
| `not-connected` / 通道错误 | 手机未连接或所选通道不可用 |
