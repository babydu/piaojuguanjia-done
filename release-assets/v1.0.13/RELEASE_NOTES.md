# TicketKeeper 1.0.13

![TicketKeeper](https://raw.githubusercontent.com/babydu/piaojuguanjia-done/main/release-assets/v1.0.13/app-icon.png)

## 中文

票夹管家是本地优先的 Android 票据管理应用：拍照或导入票据，设备端 OCR 识别，标签与合集整理，搜索，回收站，加密备份，A4 PDF 导出。数据默认保存在本机，不需要账号。

**1.0.13 更新**

- 私密票据不再发送给任何 LLM 或云端多模态；带凭据的请求不再跟随重定向。
- 备份与恢复不再长时间卡顿；标签统计与搜索改用本地索引，列表更快。
- 首页与合集页静默刷新，不再闪整屏加载；删除标签、合集增加二次确认。
- 隐私箱复用已解锁会话；补齐无障碍与多语言文案。

**安装**

- Android 7.0（API 24）及以上，`arm64-v8a`，可直接覆盖 1.0.x 安装，数据保留。
- APK SHA-256：`656ccc06fb6d5b72df6c31ca37962c938d04437e03de11fe18993c54a8a38bf7`
- 云端多模态需自行配置服务商；应用不在设备端运行任何大模型。

## English

TicketKeeper is a local-first Android ticket and receipt manager: capture or import tickets, on-device OCR, tags and collections, search, trash, encrypted backups, and A4 PDF export. Data stays on the device by default and no account is required.

**What's new in 1.0.13**

- Private tickets are never sent to any LLM or cloud multimodal service; requests carrying credentials no longer follow redirects.
- Backups and restores no longer stall the UI; tag counts and search use the local index, so lists load faster.
- Home and Collections refresh silently instead of flashing a full-screen loader; deleting a tag or collection now asks for confirmation.
- The privacy box reuses an unlocked session; accessibility and translations were completed.

**Install**

- Android 7.0 (API 24) or newer, `arm64-v8a`. Install over any 1.0.x build; your data is preserved.
- APK SHA-256: `656ccc06fb6d5b72df6c31ca37962c938d04437e03de11fe18993c54a8a38bf7`
- Cloud multimodal recognition requires your own provider configuration; the app never runs a model on the device.
