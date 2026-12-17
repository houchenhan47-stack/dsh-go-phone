# 安全模型

> 本项目的定位是**个人可信设备**上的自动化工具：电脑端 DSH 可以远程在手机上以
> root 权限执行任意命令、注入触控、转发端口与传输文件。请只在自有设备与可信网络中使用。

## 配对与认证

- 手机 → 电脑 WS 使用配对码（`?token=`）认证。首次启动插件自动生成随机 token
  （18 字节 base64url），存入 `~/.dsh/dsh-go-phone.json`（mode 0600）。
- token 的修改接口（`/dsh-go/phone/manage/token`）需要 DSH 浏览器 Cookie。
- 下载地址 `/dsh-go/phone/download` 使用一次性 ticket（30 分钟有效）+ token；
  同时需要在 profile 的 `openRoutes` 放行。ticket 只绑定单个文件路径。
- 建议通过 TLS 反向代理（`wss://` / `https://`）暴露，尤其是跨网络使用时。

## 权限档位

| 档位 | 说明 |
| --- | --- |
| `root` | `su -c`；KSU 通道固定此档 |
| `privileged` | App 的 Shizuku/ADB 特权 shell（uid `shell`） |
| `user` | App 自身 `untrusted_app` 沙箱 |

- 手机端档位切换会重连手机桥并重新上报能力；电脑端不会“假装”拥有更高权限。
- `phone_adb` 仅在 adbd 可用且无弹窗模式开启或公钥已同步时暴露；`phone_adb_mode on`
  会设置 `ro.adb.secure=0` 并重启 adbd（模块默认仅允许回环 TCP 5555 转发访问），
  请只在可信设备/网络开启。

## 暴露面

- 手机桥 WS 可执行任意 root 命令。
- `phone_tunnel` 可把 127.0.0.1 端口映射到手机任意 host:port（TCP/UDP）。
- `phone_send_file` 可写手机任意路径（root 通道）。
- KSU 模块自愈会修改 LSPosed 配置库（写入 `com.dshgo.stage` 的启用与 scope 行）。
- 审计：电脑端 `~/.dsh/dsh-go-phone-audit.jsonl`（0600），手机端另有本地日志。

## 发布前检查清单

- [ ] 源码与示例中无真实域名、token、手机号、账号、本机路径、设备序列号。
- [ ] 截图已脱敏（本仓库 `docs/screenshots/panel-0.5-old.png` 已模糊设备型号/设备 ID/工作区名）。
- [ ] 无 `*.jks` / `*.keystore` / `*.apk` / `*.zip` / `*.tgz` 进入 git。
- [ ] App 源码与补丁按 AGPL-3.0 提供，包含上游 NOTICE 与许可证全文。
- [ ] Release 资产附 sha256，APK 注明签名证书指纹（debug 签名仅作测试分发）。
