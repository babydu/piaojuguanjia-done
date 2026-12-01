# TicketKeeper 1.0.13

![TicketKeeper](https://raw.githubusercontent.com/babydu/piaojuguanjia-done/main/release-assets/v1.0.13/app-icon.png)

## 中文

票夹管家是一款本地优先的 Android 票据管理应用。拍照或导入票据后，可在设备端完成 OCR 识别、标签与合集整理、搜索、回收站恢复、加密备份以及 A4 PDF 导出分享。业务数据默认保存在本机，不依赖账号或项目云端。

### 1.0.13 更新内容（安全、性能与交互专项审查）

- 私密票据一律不再发送给文字 LLM：历史遗留的授权字段已失效，无法绕过该边界；云端多模态同样无条件拦截私密票据。
- 携带 API Key 或 WebDAV 凭据的请求禁止跟随重定向，凭据不会随服务器跳转泄露到第三方主机。
- 隐私会话到期时不再在处理票据的过程中同步清空私密图片缓存，避免批量读取中途出现异常；解密失败会区分“会话已锁定”“密钥不可用”和“文件损坏”，提示更准确。
- 备份加解密按数据块让出主线程并复用单块缓存，大体积备份与恢复不再长时间卡顿。
- 标签统计与关键词搜索优先使用本地索引，锁定隐私箱时不再逐张读取票据文件，列表加载明显更快。
- 首页与合集页在有数据时改为静默刷新，返回页面或切回前台不再闪整屏加载；搜索状态下的刷新会遵循当前关键词；修复排序筛选可能产生的无效状态。
- 删除标签、删除合集前增加二次确认；保存标签、合集、编辑票据时禁止重复提交。
- Android 上弹窗内的校验提示改用 Toast（原生 Alert 会被弹窗遮挡而看不到）；保存或删除成功后的延时返回不会再误关闭上一层页面。
- 隐私箱在会话仍有效时直接进入，不再重复索要密码；备份入口按钮在不可用时显示禁用态。
- 补齐标签行、下拉选项、头像选择、备份按钮的无障碍角色与状态；回收站遇到异常时间显示“删除时间未知”；修复用户协议中的转义字符显示与部分未翻译文案。

### 安装与隐私提示

- 系统要求：Android 7.0（API 24）及以上，`arm64-v8a`
- 下载本 Release 中的 `app-release.apk`（可从 1.0.x 直接覆盖安装，数据保留）
- 版本：`1.0.13`（`versionCode 14`）
- APK SHA-256：`656ccc06fb6d5b72df6c31ca37962c938d04437e03de11fe18993c54a8a38bf7`
- 正式证书 SHA-256：`886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- 云端多模态使用您在设置中配置的服务商和模型，可能产生对应网络传输与服务商费用；请勿发送无权共享或高度敏感的信息。
- 应用不会在设备端运行任何文本或多模态大模型；关闭云端识别时，全部识别与整理都在本机完成。
- 导出 PDF 是未加密文件，请谨慎选择接收应用；私密票据需先解锁隐私箱。

## English

TicketKeeper is a local-first Android receipt and ticket manager. Capture or import tickets, then use on-device OCR, tags, collections, search, trash recovery, encrypted backups, and A4 PDF export/sharing. Business data stays on the device by default; no account or project cloud service is required.

### What's new in 1.0.13 (security, performance, and interaction audit)

- Private tickets are now unconditionally blocked from any text LLM request; a legacy permission flag can no longer bypass that boundary. Cloud multimodal recognition blocks private tickets the same way.
- Requests carrying an API key or WebDAV credentials refuse redirects, so credentials cannot leak to a third-party host through a server hop.
- An expired privacy session no longer wipes the private image cache in the middle of ticket processing; decryption failures now distinguish "session locked", "key unavailable", and "file corrupted" for accurate guidance.
- Backup encryption and decryption yield the main thread per data block and reuse a single-block cache, so large backups and restores no longer stall the UI.
- Tag counts and keyword search use the local index first; with the privacy box locked, ticket files are no longer read one by one, so lists load faster.
- Home and Collections refresh silently when data already exists, so returning to the page or resuming the app no longer flashes a full-screen loader; refreshing honours the active search keyword, and an invalid sort-filter state was fixed.
- Deleting a tag or collection now requires confirmation; duplicate submits while saving tags, collections, or ticket edits are ignored.
- Validation feedback inside modals uses Toast on Android (a native Alert was hidden behind the modal), and the delayed navigation after save or delete can no longer close an extra screen.
- The privacy box reuses an already-unlocked session instead of asking for the password again; the backup action button now shows a disabled state when unavailable.
- Added accessibility roles and states for tag rows, dropdown options, avatar picker, and the backup button; the trash shows "Deletion time unknown" for invalid timestamps, and escaping artifacts plus untranslated labels were fixed.

### Install and privacy notes

- Requires Android 7.0 (API 24) or newer, `arm64-v8a`
- Download `app-release.apk` from this Release (install over any 1.0.x build; your data is preserved)
- Version: `1.0.13` (`versionCode 14`)
- APK SHA-256: `656ccc06fb6d5b72df6c31ca37962c938d04437e03de11fe18993c54a8a38bf7`
- Release certificate SHA-256: `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- Cloud multimodal recognition uses the provider and model you configure and may involve network transfer and provider charges. Do not send information you are not authorized to share or highly sensitive information.
- The app never runs a text or multimodal model on the device; with cloud recognition disabled, all recognition and organization stays on the device.
- Exported PDF files are not encrypted. Choose the receiving app carefully and unlock the privacy box before exporting private tickets.
