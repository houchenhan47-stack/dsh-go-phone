# 排障

| 现象 | 排查 |
| --- | --- |
| 侧边栏一直「未连接」 | 手机与电脑配对码是否一致；WS 地址是否可达；反向代理是否转发 Upgrade；KSU 模块 `dsh-bridge` 是否在运行。 |
| 手机端一直「重连中」 | 检查自定义 WS 地址、反向代理是否转发 Upgrade、电脑端 token 是否一致。 |
| 文件发送 401 / `X-Dsh-Go-Guard: reject` | profile 的 `cordis.patch.yml` 未放行 `exact /dsh-go/phone/download`。 |
| 文件发送 403/失联 | 下载地址用了不可达的 `publicEndpoint`；检查电脑端配置或反向代理的 `X-Forwarded-*`。 |
| 文件发送 `file-ticket-not-found` | ticket 过期（30 分钟）或插件重启；重新发起发送任务。 |
| 发送大文件夹很久或中断 | 属于已知限制（未完成 9882 文件级真机验证）；观察进度接口，通道切换时应自动续传。 |
| `rootUnavailable` | 选了 Root 但手机没有可用 `su`；改装 KernelSU/Magisk，或换 Shizuku/ADB 档。 |
| 虚拟屏黑屏 / 无帧 | 需 Root 或 Shizuku/ADB 档；确认最新 App / KSU 模块；`dshvd` helper 是否被杀；查看手机端 helper 日志。 |
| 虚拟屏在熄屏后停止 | 安装并启用 LSPosed 模块 `dsh-stage`（scope：系统框架），查看状态页的 hook 生效情况；release 变体在未匹配的 ROM 上会跳过部分 hook。 |
| 应用列表为空或旧名称 | 删除/刷新手机端 `/data/system/dsh-stage/applist.json`；触发重新枚举。 |
| 虚拟屏页面能开但触摸无反应 | KSU 通道触摸注入需 root；检查 `touch` 消息是否到达、helper 是否运行；惯性滑动仅在 root 档生效。 |
| `phone_adb` 工具不存在 | 手机端未上报 `adb` capability，或 adbd 未监听 5555/未同步公钥；用 `phone_adb_mode` 查询或开启「无弹窗 ADB」。 |
| 隧道连不上 | 隧道绑定所选通道，通道断开即失效；UDP 会话 120 秒空闲回收；确认 `proto` 与手机侧端口。 |
| KSU 模块重复闪现 `dsh-bridge` 进程 | 依赖 `watchdog` 守护；缺少 `dsh-bridge` 或 NDK 编译产物时会循环重启，检查模块日志 `logcat -s dsh-bridge`。 |
| 插件测试失败（找不到 ws） | 设置 `DSH_WS_MODULE=/path/to/ws/index.js`，或 `npm install --no-save ws@8`。 |
| 重装 APK 后 LSPosed 里不显示模块 | 重装会清掉 LSPosed 的启用行；按 `lsp-module/README.md` 的 SQL 写回，或依赖 KSU 开机自愈。 |
| 真机 adb 列表看不到设备 | 设计如此：`phone_adb` 走 KSU 模块内置 ADB 客户端，不使用宿主 adb。 |
