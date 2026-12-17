# 本地引擎 runtime 修复

## 症状

干净官方源码树通常没有 `runtime/out` 目录，直接构建出的 APK 缺少
`assets/runtime/`，安装后打开“本机引擎”会报：

```
[dsh-app] runtime failed; system service recreation disabled
[dsh-app] reset failed: runtime/manifest.json
```

## 原因

APK 里没有随包携带内置运行环境（rootfs、Node、DSH），所以 App 无法解包/启动
proot 运行环境。

## 修复内容

- `fix-runtime.sh`：从**同版本**官方 ARM64 APK 提取 `assets/runtime/*` 与
  `lib/arm64-v8a/lib{proot,proot-loader,talloc,android-shmem}.so`，写入源码树的
  `runtime/out/arm64-v8a/assets/runtime` 和 `runtime/out/arm64-v8a/jniLibs/arm64-v8a/`。
- `assets/runtime/manifest.json`：当前修复所用 runtime 的 manifest 参考副本（v2.0.0）：
  - runtimeVersion：`r17-dsh0.3.0-rc.2-node24.22.3-ubuntu24.04.5-3909bb1ea8f6`
  - rootfs：`rootfs-arm64-v8a.tar.xz`，201,216,924 字节
  - rootfs sha256：`3ae6340afc6c794aa813fcf78ad45a4210a4269731338b6cc9fa28101589515d`
- `jniLibs/arm64-v8a/*.so`：对应 4 个原生库的参考副本（约 350 KB）。
- `official-2.0.0.sha256`：本次提取所用官方 `dsh-go-2.0.0-arm64.apk` 的 SHA-256：
  `38833f7310f538d1f66153f068a3588721a00c4072f8b698a1729b462913ca2a`。
- `rootfs-arm64-v8a.tar.xz`（约 192 MB）不直接放进源码资料包，脚本会从官方 APK 提取。

## 用法

```bash
bash runtime-fix/fix-runtime.sh <DSH_GO_SOURCE_DIR> <官方 v2.0.0 arm64 APK>
```

官方 APK 可先用 `scripts/fetch-official-apk.sh v2.0.0` 下载，或按 README 第 5 节的说明
从官方 release 获取；本资料包的 `release/DSH-Go-2.0.0-phonebridge.apk` 已包含该 runtime，
无需再次修复。

**注意：必须使用与目标源码/官方版本一致的 APK 提取 runtime**，旧版 manifest/rootfs
不要混用（1.9.1 的 r16 rootfs 与 2.0.0 的 r17 不同）。

修复后的构建产物应能观察到：

```
install extract: 18982 ms
runtime ready in 19s
launch method: proot
DSH is listening at http://127.0.0.1:3080
```

设备日志位置：`/data/user/0/io.github.ccch1mneyyy.dsh_app/files/runtime/logs/dsh.log`。
