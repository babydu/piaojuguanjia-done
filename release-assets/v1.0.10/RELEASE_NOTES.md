# TicketKeeper 1.0.10

![TicketKeeper](https://raw.githubusercontent.com/babydu/piaojuguanjia-done/main/release-assets/v1.0.10/app-icon.png)

## 中文

票夹管家是一款本地优先的 Android 票据管理应用。拍照或导入票据后，可在设备端完成 OCR 识别、标签与合集整理、搜索、回收站恢复、加密备份以及 A4 PDF 导出分享。业务数据默认只保存在本机，不依赖账号或项目云端。

### 1.0.10 更新内容

- 修复 PDF 列表分享与详情分享时提示“已选择 0 张票据”的问题。
- 增加 A4 PDF 导出：可选择图片、基本信息、OCR、摘要和备注，支持智能排版、证件正反面及三档页边距。
- 加固备份与恢复：未结算恢复日志不会被覆盖，回滚精确撤销本次新建元数据，发布失败不再误报或污染原有数据。
- 加固隐私保护：公开转私密失败时立即遮蔽明文索引，启动时修复隐私标记冲突并清理遗留明文缓存。
- 优化 PDF 资源与隐私边界：增加图片字节预算、锁定竞态检查、临时文件清理和延迟缓存清理。
- 修复无图票据打不开、编辑页系统返回丢失修改、首页搜索一直转圈、图片编辑处理中关闭仍保存等问题。
- 收紧首页留白，改善深浅色对比度、无障碍标签和减少动态效果支持。
- 更新遗留服务端安全边界与生产依赖；当前 Android 本地版不依赖该服务端。

### 安装

- 系统要求：Android 7.0（API 24）及以上，`arm64-v8a`
- 下载本 Release 中的 `app-release.apk`
- 版本：`1.0.10`（`versionCode 11`）
- APK SHA-256：`b85d09dd85e6c2188b7e436290272447a14f48302d488b610ebce83aa2476917`
- 导出 PDF 是未加密文件，请谨慎选择接收应用；私密票据需先解锁隐私箱。

## English

TicketKeeper is a local-first Android receipt and ticket manager. Capture or import tickets, then use on-device OCR, tags, collections, search, trash recovery, encrypted backups, and A4 PDF export/sharing. Business data stays on the device by default; no account or project cloud service is required.

### What's new in 1.0.10

- Fixed PDF sharing from both the ticket list and ticket detail showing “0 tickets selected”.
- Added A4 PDF export with selectable images, basic info, OCR text, summaries, and notes; smart layout, ID-card front/back layout, and three margin presets.
- Hardened backup and restore: unresolved restore journals cannot be overwritten, rollback removes only metadata created by the current restore, and publish failures no longer corrupt existing data or report false success.
- Hardened privacy: failed public-to-private conversion immediately masks plaintext indexes; startup repairs privacy flag conflicts and removes stale plaintext caches.
- Improved PDF resource and privacy boundaries with byte budgets, lock-race checks, temporary-file cleanup, and delayed cache cleanup.
- Fixed tickets without images failing to open, Android Back losing edits, endless home search spinners, and image-editor saves continuing after Close.
- Restored compact home spacing and improved light/dark contrast, accessibility labels, and reduced-motion support.
- Updated legacy server security boundaries and production dependencies. The current Android local app does not depend on this server.

### Install

- Requires Android 7.0 (API 24) or newer, `arm64-v8a`
- Download `app-release.apk` from this Release
- Version: `1.0.10` (`versionCode 11`)
- APK SHA-256: `b85d09dd85e6c2188b7e436290272447a14f48302d488b610ebce83aa2476917`
- Exported PDF files are not encrypted. Choose the receiving app carefully and unlock the privacy box before exporting private tickets.
