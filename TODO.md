# 待办清单

> 最后更新：2026-12-25
> 依据：2026-12-25 对客户端（Expo/RN + 原生模块）、服务端（Express）、官网与发布链路的代码审阅结论。

## 已完成

- [x] **统一品牌名与包名**
  - 对外名称统一为「票夹管家」（原启动器名为「票据管家」）。
  - Android `applicationId` / `namespace`、iOS `bundleIdentifier` 统一为 `site.foxzzz.piaoju`（取自官网域名 `piaoju.foxzzz.site` 的反向写法）。
  - Kotlin 源码目录与包声明（main / test / androidTest）同步迁移，`MainActivity`、`MainApplication`、原生模块与 `AndroidManifest` 组件引用一并更新。
  - 应用内隐私说明文案（`i18n/en.ts`、`i18n/zh-TW.ts`、`screens/privacy-policy`）中的旧名称已统一。
  - `versionCode 18` 写入 `client/app.config.ts`，避免 `expo prebuild --clean` 重置；`build.gradle` 保底同值。
  - README / README.en / USER_GUIDE / DEVELOPMENT_REPORT 中的应用标识与版本信息同步为 1.0.17（versionCode 18）。
  - **影响**：包名变更相当于全新应用，`site.foxzzz.piaoju` 无法覆盖安装旧的 `com.ticketkeeper.app`（1.0.17 及更早），老用户需卸载重装；后续发版务必保证签名 keystore 不变。
- [x] 官网（piaoju.foxzzz.site）上线，含隐私政策、用户协议、机器人协议、反馈接口与 HTTPS 自动续签。
- [x] 官网纳入 1Panel「网站」管理（ID 26，静态 + HTTPS + 证书绑定）。

## P0 · 产品化收尾

- [x] **隐私政策补充「第三方 AI 服务」条款 + 开启时二次确认**（2026-12-25 完成）
      官网政策重写第 4 节（4.2 第三方 AI、4.3 WebDAV），并修正 1.2/2.3/2.4 中与实现不符的「设备标识、崩溃日志、使用统计」表述；App 内政策新增 2.6 条并更新日期；
      设置页开启「启用用户 LLM」时弹二次确认，说明数据流向与「不经过票夹管家服务器、私密票据不发送」。
      证据：`site/privacy-policy.html:63-67`、`client/screens/privacy-policy/index.tsx:37`、`client/screens/settings/index.tsx:269-282`。
- [x] **应用内更新检查**（2026-12-27 完成）
      做法：官网根目录新增静态 `version.json`（已上线，`content-type: application/json`）；App 侧 `client/services/updateCheck.ts` 启动静默预热（5 s 超时、6 h 内存缓存、单飞请求），`versionCode` 大于本机才提示；设置「关于」区域条件渲染「发现新版本 x.y.z / 点击下载更新」，点击走 gh-proxy 加速下载；任何失败静默。
      证据：`site/version.json`、`client/services/updateCheck.ts`、`client/screens/settings/index.tsx#L303`、`client/app/_layout.tsx`。
- [x] **版本号单一来源**（2026-12-27 完成）
      做法：`scripts/release.mjs` 一条命令改 `package.json`、`app.config.ts`（含 versionCode）、`build.gradle`、两个 README、`site/index.html`（JSON-LD + 4 处下载链接 + 版本文案）并重生成 `site/version.json`（`--apk` 时算 sha256 与体积）；`--check` 只校验不改文件，已接入 CI；`--dry-run` 已实测零落盘。
      验收：`node scripts/release.mjs --check` 通过；CI 在版本不一致时失败。

## P1 · 工程债

- [x] **搜索文本持久化 + SQL 预筛**（2026-12-26 完成，未用 FTS5）
      做法：影子库升到 schema v2，新增 `ticket_search(id, updated_at, definitions_hash, text)`；搜索先 SQL `LIKE` 预筛，命中票据的正文直接从库里取，未命中且版本新鲜的票据**不读文件**；字段定义用 FNV-1a 哈希做失效标记；首次搜索按旧路径读取并回填，之后的搜索零文件 IO。
      未用 FTS5 的原因：中文 2 字查询（发票、餐饮）在 trigram 分词下（要求 ≥3 字符）搜不到，默认 unicode61 会把整句中文当一个 token，语义会退化。
      实测（10 万字符级、1 万行 / 2.9 MB 文本）：LIKE 查询 24–33 ms（本机内存库）；检索语义与排序规则与改造前一致。
      证据：`client/services/local-storage/SqliteTicketIndexStore.ts`、`TicketSearchService.ts`、`TicketIndexCacheController.ts#L131`。
      后续：票据量级超过 5 万且 LIKE 扫描超过 200 ms 时，再评估 FTS5（trigram + ≤2 字回退 LIKE）。
- [ ] **索引库加 schema 版本号**
      现状：只有 `CREATE TABLE IF NOT EXISTS`，没有 `PRAGMA user_version`，将来加字段只能兼容读或整库重建。
      做法：引入版本号 + 重建开关，与 `TicketIndexMaintenance` 对齐。
- [ ] **清理死代码 / 空转模块**
      `screens/login` 未注册任何路由；`server/`（Express + JWT + 上传）客户端完全不调用，仅在 `SYNC_MODE=cloud` 时挂载路由。
      证据：`client/app/_layout.tsx:61`、`server/src/index.ts:84-100`。
      做法：客户端删除 login 路由；server 要么标注「未启用」并从主仓拆出，要么补 cloud 模式的文档与开关入口。
- [x] **拆分 `BackupStreamService.ts`**（2026-12-25 完成）：抽出 `backupBinary.ts`（71 行，CRC/整型/断言）、`backupZipFormat.ts`（76 行，路径与 zip 头编解码）、`backupStreamCrypto.ts`（109 行，KDF/分块/AAD/加密流头）；主文件 1082 → 860 行，公开导出的 `BACKUP_STREAM_CHUNK_BYTES` 由主文件再导出，四个引用方无需改动。备份格式 TKB3 与错误文案保持不变，`services/backup` 下 134 个用例全绿。
- [~] **拆分 `LocalTicketStorageBase.ts`**（1099 → 1056 行，2026-12-26 部分完成）：抽出 `ticketMediaFiles.ts`（50 行，图片路径与存在性检查）、`ticketIndexAccess.ts`（80 行，索引合并/替换/移除）、`restoredTicketMetadata.ts`（77 行，恢复元数据写入，原在 `TicketMetadataStore`）；`services/local-storage` 12 套件 / 105 用例保持全绿。
      结论：该文件剩余部分由 124 行 abstract 契约 + 约 370 行 public 薄封装 + 生命周期/并发闸门组成，**继续拆需要把继承改成组合**（牵动 3 个子类），收益有限、风险偏高，建议暂缓。真正的方法体集中在 `ticketCrudOperations.ts`（739 行）。
- [x] **拆分 `ticketCrudOperations.ts`**（2026-12-26 完成）：739 → 497 行；抽出 `ticketThumbnailOperations.ts`（53 行，缩略图生成与补全）、`ticketTrashOperations.ts`（204 行，删除/回收站/恢复/彻底删除/过期清理）。继承链变为 `Base → Restore → Collection → Thumbnail → Crud → Trash → LocalTicketService`，`services` 层 41 套件 / 429 用例全绿。
- [x] **拆分 `screens/backup/index.tsx`**（2026-12-26 完成）：983 → 315 行；先补 `index.test.tsx`（8 条行为用例：初始态、导出原生/浏览器分支、密码过短拦截、导入解密失败、恢复参数、WebDAV 未配置），再抽出 `hooks/useBackupExport.ts`（311 行）、`hooks/useBackupRestore.ts`（454 行），展示层拆为 `components/BackupExportModals.tsx`、`BackupResultModal.tsx`、`RestoreModals.tsx`（原 420 行 `BackupModals.tsx` 删除）。旧 i18n key 108 条无缺失，`screens` 9 套件 / 72 用例全绿。
- [x] **拆分 `screens/ticket-upload/index.tsx`**（2026-12-26 完成）：890 → 545 行；先补 3 条图片编辑队列测试（进入编辑器、逐张保存推进队列、取消后丢弃剩余并清理草稿图），再抽 `hooks/useTicketImages.ts`（236 行）、`hooks/useTicketSubmit.ts`（147 行），`handleOrganizeWithLlm` 并入 `useTicketOcr`（529 行）。标签/合集/定位因耦合低、拆分只增加 setter 传递，保留在页面。`screens` 75 用例全绿，54 条旧 i18n key 无缺失。
- [ ] **CI 增强**：加入 `eslint-plugin-react-native-a11y`；条件允许时用 Maestro 跑核心链路（拍照 → 识别 → 保存 → 搜索 → 导出）。

## P2 · 体验优化

- [ ] 隐私箱支持可选生物识别解锁（当前 `app.config.ts` 的 `blockedPermissions` 显式禁用了 `USE_BIOMETRIC` / `USE_FINGERPRINT`）。
- [ ] 从系统分享菜单直接收图；桌面小组件秒拍。
- [ ] 报销场景导出：CSV / Excel 汇总（日期、金额、商户、标签），按月打包。
- [ ] WebDAV 定时自动增量备份 + 恢复前 SHA256 校验。
- [ ] 「导出诊断日志」：本地脱敏打包，反馈时可附到官网反馈接口。
- [ ] Web 版托管（如 `piaoju.foxzzz.site/app`）作为只读预览。
- [ ] 日语翻译（可选，OCR 场景有真实需求再上）。

## P3 · 发布与合规

- [ ] 输出 AAB 并走 Play 内部测试轨道；官网补更新日志页。
- [ ] 官网下载区显示当前版本号与 APK SHA256（目前版本号硬编码在 `site/index.html:43` 与下载链接中）。
- [ ] 明确 ABI 策略：补 `armeabi-v7a`，或在下载页显著标注「仅支持 arm64-v8a」。
- [ ] `site/index.html` 的本地改动及时提交，避免线上与仓库不一致。
