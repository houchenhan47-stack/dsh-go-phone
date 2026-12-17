# NOTICE — 来源与许可

本仓库包含四个组件，许可范围不同：

| 目录 | 许可 | 说明 |
| --- | --- | --- |
| `plugin/` | MIT | 电脑端 DSH 插件 `dsh-go-phone`，原创实现 |
| `ksu-module/` | MIT | KernelSU 模块 `dsh_phone`（Go daemon、watchdog、模块脚本） |
| `lsp-module/` | MIT | LSPosed 模块 `dsh-stage`（虚拟屏保活） |
| `app-mod/` | **AGPL-3.0** | 基于上游 DSH Go v2.0.0 的修改补丁与修改文件 |
| `docs/` | MIT | 文档与截图（截图已做脱敏处理） |

## 上游与致谢

**特别感谢 DSH Go 官方项目**（<https://github.com/ccch1mneyyy/dsh-Go>）。本项目最初只是想
通过 DSH Go 让电脑端远程控制手机，之后功能不断补齐才有了现在的手机桥插件，插件的名字
`dsh-go-phone` 也正来源于此。修改版 App 完全基于官方 DSH Go v2.0.0 源码制作；没有官方
DSH Go，就没有这个项目。

- **DSH Go** — <https://github.com/ccch1mneyyy/dsh-Go>  
  基线 tag `v2.0.0`，commit `1d00824abdc13aaec5f3e96c2fbe6e873042e27c`（`release: 2.0.0 (#3757)`）。  
  上游以 **AGPL-3.0** 发布（原文见 `licenses/AGPL-3.0.txt`）。`app-mod/` 中的补丁与
  修改文件是 DSH Go 的衍生作品，按 AGPL-3.0 提供。构建修改版 APK 需要先取得官方
  v2.0.0 完整源码，再应用 `app-mod/patches/dsh-go-2.0.0-phonebridge-full.patch`
  （步骤见 `app-mod/README.md`）；发布的 APK 对应源码即“官方 v2.0.0 + 本仓库
  `app-mod/`”。完整对应源码可按该步骤复现。
- **1.6.1 参考实现** — 最初从已安装的 DSH Go 修改版中提取的功能与界面结构参考，
  位于 `app-mod/reference_1.6.1/`，同样属于 DSH Go 衍生内容（AGPL-3.0）。
- **VirtualStage** — <https://github.com/Linoleic/VirtualStage>  
  本项目 LSPosed 模块 `dsh-stage` 的虚拟屏息屏/锁屏保活参考了 VirtualStage 的思路与实现
  （在主屏锁屏/熄屏时保持隔离虚拟屏继续渲染与运行）。感谢作者的开源分享。
- **LSPosed / libxposed API** — `lsp-module/libxposed-api.jar`、`api.aar` 为构建
  依赖（Apache-2.0），仅用于编译 LSPosed 模块。
- **Gradle Wrapper** — `app-mod/gradle-wrapper/` 来自官方 DSH Go 源码树（Apache-2.0）。

## 安全与隐私

- 仓库内不包含任何真实域名、配对码、账号、手机号、设备序列号或本机路径；
  示例配置中的 `example.com`、`<PAIRING_TOKEN>` 等均为占位符。
- 截图中的设备型号、系统版本、设备 ID 与工作区名称已做模糊处理。
- 构建产物（APK、KSU zip、keystore）不进入 git，通过 GitHub Releases 分发。
