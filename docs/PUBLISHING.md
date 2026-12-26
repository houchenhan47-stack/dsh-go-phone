# 发布到 GitHub（清单）

本仓库已发布到 <https://github.com/houchenhan47-stack/dsh-go-phone>（默认分支 `main`）。
以下命令保留作复现/重新发布参考；`<OWNER>` 已替换为 `houchenhan47-stack`。

## 1. 源码侧内容（进 git）

| 路径 | 内容 |
| --- | --- |
| `plugin/` | 电脑端插件 `dsh-go-phone` 源码（`v2.3.3-phonebridge-r2` 为 1.0.7，含局域网 WS 一键开关。`lib/index.js`、`lib/adb-wire.js`、`client/client.js`、`tests/`；tgz 由 `npm pack` 生成，属 Release 资产不进 git） |
| `ksu-module/` | KernelSU 模块 `dsh_phone` 1.4.12 源码（Go bridge + watchdog + module 脚本 + helper dex） |
| `lsp-module/` | LSPosed 模块 `dsh-stage` 1.0.10 源码（lite / release 两个变体） |
| `app-mod/` | DSH Go 2.3.3 修改版补丁与源码材料（73 个修改文件、全量/per-file 补丁、1.6.1 参考、脚本、runtime-fix） |
| `app-mod/dsh-go-mod-port-kit-source.zip` | 最新版修改版资源包源码快照压缩包（20,147,115 字节，275 文件，已脱敏并重建 MANIFEST） |
| `docs/`、`README.md`、`RELEASE_NOTES.md`、`NOTICE.md`、`licenses/` | 文档、许可与校验清单 |

**不包含**：官方 DSH Go 完整源码（只发布修改版补丁与修改文件）；Release 二进制（见第 3 节）。

> 完整版资源包 `dsh-go-mod-port-kit-full.zip`（约 284MB，另含 `release/` 中的 APK 与
> KSU zip）超过 GitHub 单文件 100MB 硬限制，**不能直接提交进 git**。源码压缩包
> `app-mod/dsh-go-mod-port-kit-source.zip` 已在仓库中；需要完整版时，把 `dsh-go-channel.zip`
> 内的 `DSH-Go-2.3.3-phonebridge.apk` 与 `ksu-channel.zip`（`dsh_phone` 1.4.12 模块包本身）
> 放进解压后的 `release/` 目录再重新 zip 即可，与 `dsh-go-mod-port-kit-full.zip` 内容一致。

## 2. 推送仓库

```sh
cd dsh-go-phone
git init -b main
git add .
git status                       # 确认没有 apk/jks/keystore/build/dist 目录；仅资源包源码 zip 属于预期
git commit -m "feat: DSH Go phone bridge suite (plugin 1.0.7, app-mod v2.3.3, ksu 1.4.12, lsp 1.0.10)"
git remote add origin https://github.com/houchenhan47-stack/dsh-go-phone.git
git push -u origin main
```

若 GitHub 上仓库名或 owner 不同，替换 remote URL 即可。

## 3. 创建 Release 并上传资产

Release 资产暂存在 `release-v2.3.3-phonebridge-r2/`（与仓库目录同级），共 3 个：

- `dsh-go-channel.zip` — 285,976,331 字节。App 通道包，内含：
  - `DSH-Go-2.3.3-phonebridge.apk` — 288,329,424 字节（2.3.3 / versionCode 12270049；中性构建路径直接编译，同一 debug 证书签名，可覆盖安装手机上同版本）
  - `dsh-stage-release.apk` — 70,764 字节（LSPosed 虚拟屏保活，保守/发布版）
- `ksu-channel.zip` — 2,748,466 字节。KSU 通道包：就是 `dsh-go-ksu-1.4.12.zip` 模块包本身（zip 根目录即 `module.prop`，可直接刷入，不再嵌套），内含 release 版 `dsh-stage.apk`、`tools/lsql`
- `dsh-go-phone-1.0.7.tgz` — 86,875 字节（电脑端插件 1.0.7，含局域网 WS 开关，由 `plugin/` `npm pack` 生成）
- `SHA256SUMS` — 上述 3 个资产的校验值

重新生成通道压缩包（`-j` 表示不保留目录层级，文件直接放在 zip 根）：

```sh
cd release-v2.3.3-phonebridge-r2
zip -6 -j 'dsh-go-channel.zip' DSH-Go-2.3.3-phonebridge.apk dsh-stage-release.apk
cp 'dsh-go-ksu-1.4.12.zip' 'ksu-channel.zip'   # 不套层：KSU 通道包 = 模块包
sha256sum 'dsh-go-channel.zip' 'ksu-channel.zip' dsh-go-phone-1.0.7.tgz > SHA256SUMS
```

创建 Release：

```sh
gh release create v2.3.3-phonebridge-r2 \
  release-v2.3.3-phonebridge-r2/'dsh-go-channel.zip' \
  release-v2.3.3-phonebridge-r2/'ksu-channel.zip' \
  release-v2.3.3-phonebridge-r2/dsh-go-phone-1.0.7.tgz \
  --title "DSH Go 手机桥 v2.3.3-phonebridge-r2" \
  --notes-file RELEASE_NOTES.md
```

没有 `gh` 时在 Releases → Draft a new release 手动上传与粘贴 release notes。

## 4. 校验

```sh
cd release-v2.3.3-phonebridge-r2 && sha256sum -c SHA256SUMS && cd ..
```

期望值：

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `dsh-go-channel.zip` | 285,976,331 | `23d7b3f3f8704af7f3595ab6d417b2c44cb9966c2428c15f8e454e8546fbff8d` |
| `ksu-channel.zip` | 2,748,466 | `23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3` |
| `dsh-go-phone-1.0.7.tgz` | 86,875 | `6ba079854e6b57180c958d515b812a2ff1b45d9f8888406dabb6f828d8401a5e` |

压缩包内文件期望值：

| 文件 | 大小（字节） | SHA-256 |
| --- | --- | --- |
| `DSH-Go-2.3.3-phonebridge.apk` | 288,329,424 | `ee36800e514589caea3c8c562029503b04b279e700016c91d5c268611136d401` |
| `dsh-stage-release.apk` | 70,764 | `167ec5bd3af548bd6c5f8e19dc66ad3f8e4665b3a9c036c31c86f87749c9afe3` |
| `ksu-channel.zip` 内的 `module.prop`（version 1.4.12 / versionCode 1052） | — | 与 `ksu-channel.zip` 相同：`23e92c17f729a139fa1d5ae41806f8cbc9a54e79e4cd8ef22913668e76695fb3` |
| `app-mod/dsh-go-mod-port-kit-source.zip` | — | `eeb6e2c9c75841a7722cb8b8d4fccc009ce96b192f163e2002c0096ebc4e8053` |

有变动时先更新 `README.md`、`RELEASE_NOTES.md` 与本文件的哈希，再重新生成 `MANIFEST.sha256`
（只对 git 跟踪的文件生成，避免把 `.git/` 与本地构建产物写进去：`git ls-files -z | grep -zv '^MANIFEST.sha256$' | LC_ALL=C sort -z | xargs -0 sha256sum > MANIFEST.sha256`）。

## 5. 发布前自检

- [ ] 敏感信息扫描（本机用户名/路径、真实域名、配对码/token、手机号、内网 IP、设备序列号）无命中；截图已脱敏。
- [ ] `find . -name '*.apk' -o -name '*.jks' -o -name '*.keystore' -o -name '*.zip'`：仅 `app-mod/dsh-go-mod-port-kit-source.zip` 为预期。
- [ ] 校验 `app-mod/dsh-go-mod-port-kit-source.zip` 内部的 `MANIFEST.sha256` 通过（`sha256sum -c MANIFEST.sha256 --quiet`）。
- [ ] CI（`.github/workflows/plugin-ci.yml`）通过。
- [ ] App 修改版按 AGPL-3.0 提供对应源码：本仓库 `app-mod/` + 官方 v2.3.3 基线，在 Release notes 中说明。
- [ ] 确认 `release-v2.3.3-phonebridge-r2/` 内 3 个资产 SHA-256 与上表一致。
