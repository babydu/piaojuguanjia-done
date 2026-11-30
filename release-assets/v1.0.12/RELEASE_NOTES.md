# TicketKeeper 1.0.12

![TicketKeeper](https://raw.githubusercontent.com/babydu/piaojuguanjia-done/main/release-assets/v1.0.12/app-icon.png)

## 中文

票夹管家是一款本地优先的 Android 票据管理应用。拍照或导入票据后，可在设备端完成 OCR 识别、标签与合集整理、搜索、回收站恢复、加密备份以及 A4 PDF 导出分享。业务数据默认保存在本机，不依赖账号或项目云端。

### 1.0.12 更新内容

- 单个 APK 支持简体中文、繁体中文和英文，可随系统语言切换。
- 新增默认关闭的云端多模态识别：配置支持图片输入的模型后，可直接读取票据图片并整理结果，不再先运行本地 OCR。
- 每次云端多模态识别都会显示图片数量、服务主机和模型，确认后才会发送图片及已有表单文字。
- 保留设备端本地 OCR 与文字 LLM 整理；私密票据禁止发送给文字 LLM 或云端多模态服务，只能使用本地 OCR。
- 更新设置、关于、隐私政策、帮助和用户协议，明确说明图片、OCR 文本和表单文字的上传行为。
- 优化首页留白、深浅色对比度、无障碍标签和轻量交互动效；设置页“关于”保持在最底部。
- 完善 A4 PDF 导出与分享，可选择图片、基本信息、OCR、摘要和备注，支持智能排版、证件正反面及页边距设置。
- 加固备份与恢复的独占操作、中断恢复、回滚和隐私边界，降低误操作与数据损坏风险。
- 完善服务端安全配置、依赖与自动化回归测试。

### 安装与隐私提示

- 系统要求：Android 7.0（API 24）及以上，`arm64-v8a`
- 下载本 Release 中的 `app-release.apk`
- 版本：`1.0.12`（`versionCode 13`）
- APK SHA-256：`3e9ea5bf176243a8dfe43ca2af96cdda0f1b0163536ab0d750c276ec6b660ad1`
- 正式证书 SHA-256：`886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- 云端多模态使用您在设置中配置的服务商和模型，可能产生对应网络传输与服务商费用；请勿发送无权共享或高度敏感的信息。
- 导出 PDF 是未加密文件，请谨慎选择接收应用；私密票据需先解锁隐私箱。

## English

TicketKeeper is a local-first Android receipt and ticket manager. Capture or import tickets, then use on-device OCR, tags, collections, search, trash recovery, encrypted backups, and A4 PDF export/sharing. Business data stays on the device by default; no account or project cloud service is required.

### What's new in 1.0.12

- Added Simplified Chinese, Traditional Chinese, and English in one APK, following the system language.
- Added opt-in cloud multimodal recognition. With an image-capable model configured, it reads ticket images directly and no longer runs local OCR first in the main recognition flow.
- Every cloud recognition request shows the image count, endpoint host, and model. Images and existing form text are sent only after confirmation.
- Kept on-device local OCR and text-LLM organization. Private tickets cannot be sent to a text LLM or cloud multimodal service and can use local OCR only.
- Updated Settings, About, Privacy Policy, Help, and User Agreement to explain image, OCR-text, and form-text transfers.
- Refined home spacing, light/dark contrast, accessibility labels, and lightweight motion; About remains at the bottom of Settings.
- Improved A4 PDF export and sharing with selectable images, basic info, OCR text, summaries, and notes, plus smart layout, ID-card front/back layout, and margin options.
- Hardened exclusive backup/restore operations, interrupted-restore recovery, rollback, and privacy boundaries.
- Improved server security configuration, dependencies, and automated regression coverage.

### Install and privacy notes

- Requires Android 7.0 (API 24) or newer, `arm64-v8a`
- Download `app-release.apk` from this Release
- Version: `1.0.12` (`versionCode 13`)
- APK SHA-256: `3e9ea5bf176243a8dfe43ca2af96cdda0f1b0163536ab0d750c276ec6b660ad1`
- Release certificate SHA-256: `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- Cloud multimodal recognition uses the provider and model you configure and may involve network transfer and provider charges. Do not send information you are not authorized to share or highly sensitive information.
- Exported PDF files are not encrypted. Choose the receiving app carefully and unlock the privacy box before exporting private tickets.
