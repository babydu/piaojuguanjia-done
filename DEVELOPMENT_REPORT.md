# 票夹管家（TicketKeeper）开发报告

> 版本：1.0.17（`versionCode 18`，应用标识 `site.foxzzz.piaoju`）
> 报告日期：2026-12-30（Issue #8 核查：CI 路径修复确认、schema/a11y 变更合入、CNB 源仓门禁）
> 仓库状态：`main`，与 `origin/main` 同步（最新提交见 `git log`）

本文档基于对仓库全量代码的只读审查、验证基线实测与产物盘点编写，面向 GitHub 公开后接续开发维护的开发者。所有事实均来自对代码与配置的核实，凡属推测之处已显式标注。

---

## 目录

1. [项目概述](#1-项目概述)
2. [版本与里程碑](#2-版本与里程碑)
3. [系统架构](#3-系统架构)
4. [功能清单与完成度](#4-功能清单与完成度)
5. [核心模块详解](#5-核心模块详解)
6. [数据模型](#6-数据模型)
7. [安全设计](#7-安全设计)
8. [Android 构建与发布](#8-android-构建与发布)
9. [服务端历史兼容层](#9-服务端历史兼容层)
10. [测试与质量基线](#10-测试与质量基线)
11. [代码审查发现](#11-代码审查发现)
12. [性能审查](#12-性能审查)
13. [代码质量审查](#13-代码质量审查)
14. [已知限制](#14-已知限制)
15. [GitHub 发布前必办事项](#15-github-发布前必办事项)
16. [后续迭代路线建议](#16-后续迭代路线建议)

---

## 1. 项目概述

票夹管家是一款**本地优先（Local-First）的个人票据收藏应用**，用于票据拍照存档、OCR 文字识别、标签/合集分类、检索回忆与加密备份。

产品定位的关键决策：业务数据完全存储在设备本地文件系统，**不依赖账号体系、不依赖自有云端服务**。WebDAV 仅用于用户自配的加密备份上传，OCR 与 LLM 仅通过用户显式配置的外部 HTTPS 服务调用。

技术形态：

| 维度 | 说明 |
|---|---|
| 前端 | Expo 54 + React Native 0.81.5 + React 19 + TypeScript + Expo Router 6 |
| 数据层 | `expo-file-system/legacy` 文件存储 + JSON 权威索引 + per-owner SQLite 影子索引 + `expo-secure-store` 凭据 |
| 加密 | `@noble/ciphers`、`@noble/hashes`（纯 JS，兼容 Hermes） |
| 设备端 AI | Google ML Kit 文本识别（latin + chinese 离线模型，仅 Android） |
| 外部 AI | 用户自配 OpenAI 兼容 LLM；OCR 仅使用设备端 ML Kit 离线识别 |
| 发布目标 | Android Release APK；Web 导出用于预览；iOS 未纳入验收 |

仓库为 pnpm monorepo（`pnpm-workspace.yaml`），同时包含一个仅作为历史兼容层的 Express 服务端。个人版 App 的开发、构建、运行**不依赖**该服务端。

---

## 2. 版本与里程碑

| 时间 | 里程碑 | 内容 |
|---|---|---|
| 2026-03-24 | v1.0.0 | 初始云端版：票据 CRUD、拍照、OCR、标签/合集、隐私箱、回收站、主题、JWT 登录 |
| 2026-07-19 | v1.0.1 | 云端版修复：统计接口、trust proxy、日志脱敏、查询优化 |
| 2026-08 上旬 | 本地优先改造 | 全量迁移为本地仓库数据源；服务端降级为历史兼容层（`SYNC_MODE` 隔离）；回收站、标签、搜索、备份、个人中心接入本地服务 |
| 2026-08 中旬 | 隐私与加密闭环 | 私密票据 AES-256-GCM 文件级加密、隐私会话内存态、备份加密与恢复校验、WebDAV 备份 |
| 2026-08 中下旬 | 设备端 AI | Android ML Kit 离线 OCR、图像编辑器透视矫正与增强、LLM 票据整理、头像自定义 |
| 2026-08-25 | 包名切换 | Android 包名由 `com.anonymous.x0` 改为 `com.ticketkeeper.app`，label「票据管家」，内测签名 APK 产出 |
| 2026-08-28 | 发布合规加固 | 多 ABI（`arm64-v8a,armeabi-v7a,x86_64`；当前 `client/android/gradle.properties` 已回退为单 ABI `arm64-v8a`）、Manifest 权限精简、私有票据批量操作与启动自愈 |
| 2026-09-02/03 | 文档与专项审查 | 全套文档重写（README/DEVELOPMENT/USER_GUIDE/DEPLOY 与内部文档对齐）；全量审查扩至 16 章：新增性能审查（P1–P12）、代码质量审查（Q1–Q12），正确性问题扩至 H5/M9 |
| 2026-09-06 | H/P 修复批次 | 提交 `44e6cb9`：H1–H5、P1–P3/P5–P10（部分）落地；commit 文案含 M8/M9，**代码未实现**（见 11.4 纠错） |
| 2026-09-07 | 全面审查复盘 | 对照代码核实已修项；纠正 11.4 M8/M9 虚报；新增 H10–H13 / M10–M15（见 11.5） |
| 2026-09-08 | 复盘修复批次 | 落地 H10–H13、M8/M9/M10/M11/M15、L16、H3 Manifest；tsc 0 错误，Jest 13 套件 / 79 用例通过 |
| 2026-09-11 | 中优修复批次 | 落地 M1/M2/M3/M4/M5/M7/M12/M13（部分）/M14、P11；Jest 13 套件 / 81 用例 |
| 2026-09-11 | 隐私与丢数高优 | 备份禁明文私密导出、锁定态列表/合集过滤、guest 固定根目录、索引 tmp+rename、锁屏清密钥、ticketId 白名单；Jest 13 套件 / 81 用例 |
| 2026-09-15 | 复盘加固批次 | 索引原子替换改 bak 回滚 + 启动自愈恢复、锁定态 isPrivate 自愈、锁屏清空首页/搜索列表、彻底移除 `forBackup`、备份恢复字段白名单且拒绝伪造时间、补全 ticketId 白名单；Jest 13 套件 / 84 用例 |
| 2026-11-27 | 深度复盘加固 | 备份/恢复全局互斥与存储独占队列、恢复 staging/回滚、私密索引占位与缓存并发安全、PBKDF2、凭据 origin 绑定、发布链与 Android 签名、云模式租户隔离/图片校验/outbox/验证码；Jest 17 套件 / 103 用例 |
| 2026-11-27 | v1.0.2 SQLite 与瘦身 | 引入 per-owner SQLite 影子索引（事务同步、故障降级、隐私占位、回滚与启动重建测试），移除 11 个未使用运行时依赖；正式签名 Release APK 构建与签名校验通过；Jest 18 套件 / 110 用例 |
| 2026-11-28 | L17 + P4 + 最终复盘 | 清理无调用云端同步实现并保留历史数据兼容；原生端落地 `TKB3` 分块归档、认证加密、随机读取恢复与 WebDAV 文件任务；补齐全局独占锁、资源关闭、重复提交、分享失败保留及云字段恢复边界；最终静态门禁与正式签名 APK 验证见第 10 节 |

| 2026-12-25 | 品牌与包名统一 | 桌面名/文案统一为「票夹管家」；包名按域名反向统一为 `site.foxzzz.piaoju`（Kotlin 源码目录、namespace、applicationId、iOS bundleId 全量迁移）；`android.versionCode` 写入 `app.config.ts` 防止 prebuild 重置；Jest 42 套件 / 339 用例 |
| 2026-12-25 | 隐私合规补丁 | 官网与 App 内隐私政策新增「第三方 AI 服务」与 WebDAV 条款，修正与实现不符的采集描述；开启用户 LLM 时增加二次确认；Jest 42 套件 / 339 用例 |
| 2026-12-26 | 模块拆分批次 | `BackupStreamService` 1082→860（抽出 binary/zipFormat/streamCrypto）、`LocalTicketStorageBase` 1099→1056 并抽出索引/媒体/恢复元数据模块、`ticketCrudOperations` 739→497（+thumbnail/trash 两层）；`screens/backup` 983→315（先补 8 条测试）、`screens/ticket-upload` 890→545（先补 3 条图片队列测试）；行为与 i18n 文案零变化 |
| 2026-12-26 | 搜索持久化预筛 | SQLite 影子库 schema v2，新增 `ticket_search(id, updated_at, definitions_hash, text)`；搜索先 LIKE 预筛，新鲜且未命中的票据零文件读取，首次搜索按旧路径回填；私密票据永不写入；`services` 443 用例通过 |
| 2026-12-27 | 发布工具化 | 官网 `version.json` 上线；`updateCheck.ts` 启动静默检查（5s 超时、6h 缓存、versionCode 判重）、设置「关于」条件提示；`scripts/release.mjs` 一条命令改 7 处版本并生成清单，`--check` 接入 CI；Jest 62 套件 / 556 用例 |
| 2026-12-30 | Issue #8 核查 | 确认 PR #9 已修复包名迁移后的 CI 路径（GitHub Actions 在 `7c94906` 转绿）；将 `PRAGMA user_version` / a11y 分支变基到 main 并合入；`version.json` 补真实体积与 SHA256；`.cnb.yml` 增加 main push / PR 门禁；TODO 与代码状态重新对齐 |

工作区同步状态：上述批次均已提交并推送至 CNB `origin/main`（由 CNB 自动同步 GitHub 镜像），`node scripts/release.mjs --check` 通过。2026-12-30 的 Issue #8 修复批次已写入分支并走 PR 合入。

---

## 3. 系统架构

### 3.1 总体拓扑

```mermaid
flowchart LR
    UI["页面层(Expo Router)"] --> Uni["UnifiedStorageService(统一门面)"]
    Uni --> Local["LocalTicketService(本地票据仓库)"]
    Local --> FS["设备文件与JSON权威索引"]
    Local --> SQLite["per-owner SQLite影子索引"]
    SQLite -.故障降级.-> FS
    UI --> OCR["LocalOcrService(设备端ML Kit)"]
    UI --> LLM["UserAiService(用户自配LLM)"]
    UI --> SEC["Security(加密/会话/凭据)"]
    UI --> BAK["Backup(加密备份/WebDAV)"]
    SEC --> Secure["expo-secure-store"]
    BAK --> WebDAV["用户WebDAV服务"]
```

### 3.2 关键设计决策

1. **本地为唯一业务数据源**：所有票据 CRUD 写入设备目录 `TicketManager/`（单机个人版为仓库根目录；多用户历史逻辑为 `TicketManager/{ownerId}/`），读操作优先命中内存缓存，无网络依赖。
2. **设置强制本地化**：`normalizeLocalSettings()` 将历史云端配置收敛为 `storageMode: 'local-only'`、`cloudBackup: false`、`allowPrivateCloudStorage: false`，启动时检测到旧值自动写回。
3. **凭据与服务配置分离**：WebDAV 密码、LLM API Key、隐私密码、私密存储密钥全部存 `expo-secure-store`；普通 `settings.json` 不含任何秘密。
4. **确认式外部访问**：OCR/LLM 请求前必须用户确认，LLM 整理结果先预览再由用户应用到编辑表单；WebDAV 自动备份只在达到间隔后提示用户输入本次密码并确认上传。
5. **服务端隔离**：服务端 `SYNC_MODE=local`（默认）时仅注册 `/health` 与 `/config-status`，业务路由、数据库、对象存储全部不加载；`cloud` 模式才动态注册云端路由。个人版 App 不调用服务端。

### 3.3 目录结构

```text
client/
  app/                   Expo Router 路由（薄壳 re-export 到 screens）
  screens/               页面实现（含独立 styles.ts）
  components/            Screen、AppHeader、ImageEditor、ThemedText、DropdownPicker 等
  services/
    local-storage/       LocalTicketService、UnifiedStorageService、types、tag-utils
    backup/              BackupCryptoService、BackupStreamService、NativeBackupFileAdapter、WebDavBackupService、BackupRestoreValidation
    security/            PrivateStorageCryptoService、PrivacyPasswordService、PrivacySession、SecureCredentialStore
    ai/                  LocalOcrService、NativeLocalOcr、UserAiService、LocalTagSuggester
    image/               NativePerspectiveImage
  plugins/               withAndroidMlKitOcr.js（Expo config plugin）
  scripts/               patch-rn-mlkit-ocr.cjs（原生构建前显式执行）
  android/               Expo prebuild 产物 + ML Kit OCR 原生模块（构建链见第 8 节）
server/                  Express 历史兼容层（个人版不构建、不部署）
  src/                   index、config、middleware、routes、services、storage、utils
  scripts/               run-migrations.cjs、migrations/*.sql
init-db/                 数据库基线 SQL（仅云端兼容模式使用）
eslint-plugins/          本地自定义 ESLint 插件（fontawesome6 / reanimated / react-native）
docker-compose.yml       云端兼容部署编排（PostgreSQL + app + nginx）
nginx/                   Web 静态托管 + API 反向代理配置
publish/                 应用商店上架用隐私政策/用户协议静态页
```

---

## 4. 功能清单与完成度

### 4.1 已交付功能

| 模块 | 功能 | 完成度 |
|---|---|---|
| 票据管理 | 创建、编辑、删除、详情、多图（≤9 张） | 完成 |
| 图像编辑 | 手动裁剪、旋转、透视矫正、增强强度 0–100 可调 | 完成 |
| 本地 OCR | Android ML Kit 中文/拉丁文离线识别，1600px 长边预处理，100,000 字符上限 | 完成（仅 Android） |
| LLM 整理 | 用户自配 OpenAI 兼容接口，结构化 JSON 建议，发送前确认 + 预览后应用 | 完成 |
| 标签/合集 | 本地 CRUD、标签合并、标签规范化（去空白去重） | 完成 |
| 搜索 | 标题/正文/标签/合集关键词检索 | 完成 |
| 私密票据 | AES-256-GCM 文件加密、隐私箱、会话解锁（5 分钟 TTL）、后台自动上锁 | 完成 |
| 回收站 | 软删除、恢复、永久删除、30 天过期清理 | 完成 |
| 备份 | 加密备份导出/恢复（校验清单、大小限制）、WebDAV 上传 | 完成 |
| 个人中心 | 本地统计（票据/图片/OCR/存储实测占用）、预设头像 + 自定义头像（≤5MB） | 完成 |
| 主题 | 浅色/深色/跟随系统与强调色换肤（设置页已进入 `/themes`） | 完成 |
| 帮助 | 静态 FAQ + 调起系统邮件客户端反馈 | 完成 |
| 法律条款 | 隐私政策、用户协议静态页（仓库内 + publish/ 上架页） | 完成 |

### 4.2 占位与未交付

| 项 | 状态 |
|---|---|
| 首页批量「移动」「分享」按钮 | 文案「敬请期待」占位 |
| 合集页 `ticketCount` | 已按索引 `collectionId` 计数（M7） |
| `/themes` 主题切换页 | 已接入设置页「主题换肤」入口（`client/screens/settings/index.tsx`），支持主题模式与强调色切换 |
| Web 平台持久化图片存储 | 不支持，创建票据给出明确提示（仅预览用） |
| iOS 原生构建 / iOS ML Kit | 未纳入验收范围 |
| 会员页 | 已收敛为本地功能静态说明，无付费能力（有意为之） |
| 备份导出/恢复内存方案 | 原生端已改为 256 KiB 分块文件读写（P4）；票据元数据、旧备份兼容读取和 CPU 密集处理仍保留内存/主线程成本 |
| 索引并发 | H5 写队列 + 内存缓存已落地；写路径与切后台 / 切用户强制 flush（H10/H11 已修） |
| 隐私会话 | 有效期内活动续期（`isPrivacySessionUnlocked` 调用即滚动 TTL）；切后台仍立即 lock |

---

## 5. 核心模块详解

### 5.1 本地存储层（`client/services/local-storage/`）

**`LocalTicketService`**（继承链 `LocalTicketService`（11 行薄壳）→ `ticketTrashOperations` → `ticketCrudOperations` 等模块 → `LocalTicketStorageBase`（1058 行））——本地票据仓库：

- 目录布局：`TicketManager/`（个人版 guest 即根目录；多用户时 `TicketManager/{ownerId}/`）下 `tickets/index.json`、`tickets/{id}/meta.json | meta.enc`、`trash/`、`collections.json`、`tags.json`、`settings.json`、`sync_status.json`。
- **启动自愈链** `initialize()`：`recoverPrivateMigrations()` 与 `cleanupOrphanTemporaryFiles()` **并行**，随后串行 `reconcileTicketIndex()`（索引与目录对账自愈）。
- **索引层（H5/P3/H10）**：`ticketIndexCache` 单例 + `indexWriteChain` 串行写 + 150ms 防抖 `scheduleIndexFlush`；紧凑写走 `index.json.tmp` 再 `delete` + `moveAsync`；写路径与切后台强制 `flushTicketIndex`。公开票据首图经 `generateStagedThumbnail` 生成 `thumb_*.jpg`（宽 400、JPEG 0.7）。
- **SQLite 影子索引（v1.0.2）**：JSON 索引仍是唯一权威主存储与备份格式；只有 JSON 写入成功后才将同一冻结快照事务同步至 SQLite。每个 owner 使用独立数据库文件，操作串行、批量 100 条替换；SQLite 初始化或写入失败会关闭连接并在本次会话降级，绝不阻断 JSON 业务操作。Web 使用平台 stub，避免加载 WASM/Worker。私密项在 SQLite 边界再次占位化，不持久化私密标题、日期或正文。
- **私密迁移状态机**：明文图片经 `.migrating.enc` 中间态转 `.enc`，先写迁移日志再执行，崩溃可恢复（committed 分支只删 `.migrating*` 临时文件）。
- **回收站状态机**：删除 = 移动目录到 `trash/` 并记 `trashedAt`（同 id 已在回收站则先删旧条目再 move，保持 id）；恢复 = 移回 + 重建索引与标签计数；活动目录同 id 冲突时 `allocateUniqueDir` 生成 `原名_N`（M8/M15）。过期清理默认 30 天，失败项保留重试。
- **恢复事务**：`publishStagedRestores()` 先写暂存目录、校验通过后原子发布，失败回滚目录与索引快照。
- **设置迁移**：`getSettings()` 强制收敛本地模式，检测历史云端值写回并打日志。
- 锁定态 `getTickets` 在自愈 `isPrivate` 后只返回 `isPrivate === false`；合集计数跳过 `isPrivate !== false`。guest 目录固定 `TicketManager/`（兼容存量，不写入 `TicketManager/guest/`）。
- 已知问题：H10/H11 已于 2026-09-08 修复。M12/M14 与 11.8 隐私/丢数高优于 09-11 修复。

**`UnifiedStorageService`**（261 行）——页面数据访问门面：票据/合集/标签操作全部委托本地服务；Web 平台设置走 AsyncStorage；`initialize` 时后台异步清理过期回收站。

**`tag-utils`**：`normalizeTagNames()` 去除首尾空白、空值与重复标签。

**`types.ts`**：定义 `TicketIndexItem / LocalTicket / LocalSettings / WebDavBackupConfig / UserLlmConfig` 等核心 JSON 结构（详见[第 6 节](#6-数据模型)）。

### 5.2 备份与恢复（`client/services/backup/`）

**`BackupCryptoService`**：保留旧整包信封的读写兼容；

| 项 | 实际值（代码核实） |
|---|---|
| 当前写入版本 | v2：**ChaCha20-Poly1305**，AAD `ticketkeeper-backup:v2`，12 字节 nonce |
| 兼容读 | v1：AES-256-GCM，AAD `ticketkeeper-backup:v1`（版本/算法/AAD 强绑定校验） |
| KDF | PBKDF2-SHA-256，32 字节随机盐，dkLen 32，**迭代 210,000 次**（异步执行） |
| 接受区间 | 解密时要求迭代数 ∈ [10,000, 1,000,000] |
| 密码长度 | 新备份 8–1024 字符；兼容导入 1–1024 字符 |

注意：`.monkeycode/specs/localization-remediation/design.md` 中「600000 次 / AES-256-GCM / 密码 12–1024」的描述已过时（历史 specs 保留原样）；`.monkeycode/docs/INTERFACES.md` 已于 2026-09-02 与代码对齐。一切以代码与测试为准。

**`BackupStreamService` / `NativeBackupFileAdapter`**：原生端 `TKB3` 流式归档与 Expo FileHandle 随机读写，按 256 KiB 分块处理 ZIP 明文和认证密文；无密码时使用明文包装。详细边界与跨版本限制见 11.14。

**`WebDavBackupService`**：配置校验强制 HTTPS、禁内嵌凭据与 `..`；上传用 Basic Auth + MKCOL 建目录 + PUT 上传。原生端通过 Expo `createUploadTask` 直接上传 `file://`，Web/旧调用保留 fetch payload 路径；MKCOL、PUT 和原生任务均有 180 秒超时，原生超时先执行取消；备份文件名使用白名单。

**`BackupRestoreValidation`**：防 zip 炸弹与资源耗尽——导入文件 ≤100MB、单条目 ≤20MB、解压总量 ≤200MB、导出源图片 ≤60MB；票据 ≤10,000、图片 ≤50,000，并校验单图与元数据大小。

### 5.3 安全层（`client/services/security/`）

**`PrivateStorageCryptoService`**：私密票据元数据与图片用 AES-256-GCM（AAD `ticketkeeper-private-storage:v1`），设备密钥为 32 字节随机数存 SecureStore（`private-storage-key.v1`），密钥缺失时解密直接报错、绝不生成替代钥。会话内缓存密钥（P6），`lockPrivacySession` / `setOwnerId` 不清缓存（见 M13）。整文件 Base64 读入内存加解密（大图内存峰值约为原图 2.4 倍）。

**`PrivacyPasswordService`**：隐私箱密码验证器为 PBKDF2-SHA-256（210,000 次，随机盐），记录存 SecureStore（`privacy-password.v1`）；旧版单轮 SHA-256 记录验证成功后自动迁移。防爆破状态机为内存态——串行验证、5 次失败锁 30 秒，重启即重置；密码长度 4–8（须同时包含字母和数字），提示语 ≤100。

**`PrivacySession`**：内存态解锁会话，TTL 5 分钟，惰性过期；应用切后台、隐私箱卸载、私密页失焦时锁定并清理解密缓存。

**`SecureCredentialStore`**：SecureStore 封装，key 前缀 `ticketkeeper.credentials.`，名称白名单，值 ≤8192 字符，`WHEN_UNLOCKED_THIS_DEVICE_ONLY`。服务凭据绑定 HTTPS origin，恢复的恶意配置无法把已有密钥发往其他主机。消费方：私密存储密钥、隐私密码记录、`webdav-password`、`llm-api-key`。

### 5.4 AI 服务（`client/services/ai/`）

**`LocalOcrService`**（112 行）：设备端 OCR 编排——长边超 1600px 先缩放（JPEG 0.9），中文模型优先、拉丁文兜底，文本上限 100,000 字符，临时缩放图 finally 清理。依赖原生模块 `NativeLocalOcr`。

**`NativeLocalOcr`**（31 行）：Android `LocalMlKitOcrModule` 的类型化封装；非 Android 平台抛中文错误。原生模块由 `patch-rn-mlkit-ocr.cjs` 在原生构建前显式改写（纯文本结果、recognizer 防泄漏、1600px 降采样防 OOM）；依赖安装不再执行该脚本或自动安装依赖。

**`UserAiService`**：OpenAI 兼容 `/chat/completions`。输入裁剪（ocrText 6000 / 标题 500 / 摘要 2000 / notes 4000 / 标签 20 / 合集候选 50）；私密票据一律拒绝发送，历史遗留的 `allowLlmProcessing` 字段不再具备放行能力；带 API Key 的请求 `redirect: 'error'`，凭据不会随重定向外泄；输出清洗拒绝控制字符，合集名白名单二次校验；双层超时 + 64KB 响应上限；`max_tokens: 2048`。

**`LocalTagSuggester`**（34 行）：纯本地标签推荐，按词边界/包含匹配打分，上限 5 个。

### 5.5 图像处理（`client/services/image/`）

**`NativePerspectiveImage`**（41 行）：Android `PerspectiveImageModule` 封装，提供透视矫正 `rectifyPerspectiveImage` 与增强 `enhancePerspectiveImage`（强度 0–100）。错误码 `ERR_PERSPECTIVE_MEMORY` / `ERR_ENHANCE_MEMORY`。ImageEditor 四阶段状态机：detecting → edge-confirm → editing → processing。

### 5.6 路由与页面

| 路由 | 页面（行数） | 核心交互 |
|---|---|---|
| `/` | home（792） | 票据列表、关键词/标签/合集筛选、批量选择删除/备份 |
| `/search` | search（394） | 独立搜索页 |
| `/profile` | profile（352） | 本地统计、头像设置 |
| `/ticket-upload` | ticket-upload（1324） | 选图 → ImageEditor → 本地 OCR → LLM 整理 → 定位 → 隐私检查 |
| `/ticket-detail` | ticket-detail（777） | 详情、私密验证、手势缩放灯箱 |
| `/ticket-edit` | ticket-edit（699） | 字段编辑、原值快照 |
| `/collections` | collections（218） | 合集 CRUD |
| `/tags` | tags（416） | 标签 CRUD + 合并 |
| `/privacy-box` | privacy-box（163） | 隐私箱解锁与列表 |
| `/privacy-password` | privacy-password（105） | 设置/修改隐私密码 |
| `/recycle-bin` | recycle-bin（228） | 恢复/永久删除 |
| `/backup` | backup（单屏编排） | 原生 `TKB3` 流式导出/恢复、Web 兼容导出、加密、WebDAV 上传、增量恢复与全局互斥 |
| `/settings` | settings（223） | WebDAV / LLM 配置 |
| `/themes` | themes（88） | 主题切换 |
| `/membership` | membership（62） | 本地功能静态说明 |
| `/help` | help（207） | FAQ + 邮件反馈 |
| `/privacy-policy` `/user-agreement` | —（89/88） | 静态法律条款 |
| `/login` | login（316） | **已废弃**，`<Redirect to="/">`，仅剩死代码 |

---

## 6. 数据模型

### 6.1 本地索引（`index.json` 与 SQLite 影子库）

`index.json` 是权威索引。SQLite 影子库只保存同一快照的派生数据，不参与备份导出，也不作为恢复真源；删除或损坏影子库后，下一次成功 JSON 写入或启动重建即可恢复。

```text
TicketIndex:  { tickets: TicketIndexItem[], lastUpdated, version }
TicketIndexItem: id, title, ticketDate?, createdAt, updatedAt,
                 isCloudSynced?, cloudId?, thumbnailPath?, imageCount,
                 collectionId?, isPrivate?, ownerId?
```

### 6.2 票据（`tickets/{id}/meta.json` 或 `meta.enc`）

```text
LocalTicket: id, title, summary?, ticketDate?, location?, notes?,
             ocrText?, collectionId?, isPrivate, createdAt, updatedAt,
             tags: string[], images: LocalImage[],
             allowLlmProcessing?, trashedAt?
LocalImage: id, localPath, thumbnailPath?, sortOrder
```

### 6.3 设置（`settings.json`，不含任何凭据）

```text
LocalSettings: storageMode('local-only'), cloudBackup(false),
               aiServiceEnabled, allowPrivateCloudStorage(false),
               webdav?WebDavBackupConfig, llm?UserLlmConfig,
               theme?, avatar?
WebDavBackupConfig: enabled, baseUrl, username, remotePath, intervalHours, lastStatus
UserLlmConfig: enabled, baseUrl, model, timeoutMs
```

### 6.4 合集 / 标签 / 回收站

```text
LocalCollectionsData / LocalTagsData: { items: {id, name, createdAt, updatedAt}[] }
回收站：票据目录整体移入 trash/，meta.json 内记 trashedAt，不在活动索引中
```

### 6.5 服务端表（仅云端兼容模式）

`users / collections / tags / tickets / images / ticket_tags / recycle_bin / storage_objects / ticket_storage_objects / storage_delete_outbox / subscriptions / cloud_storage_configs / ocr_service_configs / themes / usage_stats / feedbacks / schema_migrations`（`init-db/01-init.sql`，共 17 表）。

---

## 7. 安全设计

| 面 | 方案 |
|---|---|
| 私密票据 | AES-256-GCM，设备密钥（SecureStore），固定 AAD；明文仅短暂存在于受控缓存/临时路径 |
| 备份包 | v2 ChaCha20-Poly1305 / v1 AES-256-GCM 兼容读；PBKDF2-SHA-256 派生密钥；信封含盐值、nonce、迭代参数、AAD |
| 隐私会话 | 内存态，5 分钟 TTL，后台自动上锁并清理解密缓存 |
| 凭据存储 | `expo-secure-store`，仅本设备解锁态可读；普通设置与日志零凭据 |
| 隐私密码 | PBKDF2-SHA-256 210,000 次验证器 + 串行内存防爆破锁（5 次 / 30 秒），旧记录验证后迁移 |
| 外部访问 | 仅 HTTPS；LLM/OCR 发送前确认；错误摘要不含凭据；日志只记操作类别与状态码 |
| 回收站隐私 | 锁定态私密票据返回不泄露内容的占位（标题「私密票据」） |
| 启动自愈 | 崩溃残留临时文件启动即清理；私密迁移中断可恢复 |
| 导入防线 | 100MB / 20MB 条目 / 200MB 解压总量三重限额，路径穿越校验 |

**设计权衡（需知悉）**：备份密码下限 8 字符，新包使用 210,000 次 PBKDF2；为兼容历史包仍接受最低 10,000 次迭代。隐私密码防爆破锁仅内存态，重启后重置。这些是有意的兼容/性能取舍，评估高强度威胁场景时应进一步提升参数并将失败计数持久化。

---

## 8. Android 构建与发布

### 8.1 构建事实

| 项 | 值 |
|---|---|
| applicationId / namespace | `site.foxzzz.piaoju`（2026-12-25 由 `com.ticketkeeper.app` 切换，与官网域名 `piaoju.foxzzz.site` 对齐） |
| versionCode / versionName | 18 / 1.0.17（`app.config.ts` 与 `build.gradle` 双写，需手动递增） |
| SDK | 由 Expo SDK 54 version catalog 注入；`newArchEnabled=true`（Reanimated 4 依赖） |
| 架构 | 当前 `client/android/gradle.properties` 为 `reactNativeArchitectures=arm64-v8a`（单架构）；`app.config.ts` 与 ML Kit 插件均不再注入 ABI，历史曾配置三 ABI 后被 prebuild 重置。发版前按目标设备确认 |
| Hermes | 启用 |
| 签名 | Release 必须显式配置正式 keystore 属性与文件，缺失时构建失败；keystore 位于 `client/android/keystore/`（已 gitignore），CI 使用当次临时签名 |
| 最终权限 | CAMERA、INTERNET、ACCESS_NETWORK_STATE、READ_EXTERNAL_STORAGE（maxSdkVersion=32）、ACCESS_COARSE_LOCATION、ACCESS_FINE_LOCATION、VIBRATE；Manifest + blockedPermissions 双保险移除 8 项敏感权限 |

### 8.2 ML Kit OCR 集成（三层）

1. `client/plugins/withAndroidMlKitOcr.js`（config plugin）：注入 `newArchEnabled`、pnpm monorepo 绝对 `entryFile`、离线模型 `ocrModels=["latin","chinese"]`、禁用 rn-mlkit-ocr codegen；保留 Expo 自动 workspace 检测。
2. Maven 依赖 `com.google.mlkit:text-recognition:16.0.1` + `text-recognition-chinese:16.0.1`。
3. `rn-mlkit-ocr@0.3.1` + `patch-rn-mlkit-ocr.cjs` 运行时补丁。

### 8.3 发布流程

```bash
# 改图标后需重新 prebuild（原生资源由 app.config.ts 生成）
npx expo prebuild -p android --no-install   # CI=1

# Release 构建（JDK 17）
cd client/android
NODE_ENV=production \
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
ANDROID_HOME=/usr/lib/android-sdk \
./gradlew :app:assembleRelease --no-daemon --max-workers=1

# 产物
client/android/app/build/outputs/apk/release/app-release.apk
```

pnpm monorepo 解析：Expo SDK 54 自动识别 workspace root，`client/metro.config.js` 不再手动覆盖 `watchFolders` / `nodeModulesPaths`；Android 使用 `layout.projectDirectory.file("../../index.js")` 传入绝对入口，Web 直接使用 package `main: expo-router/entry`。`@expo/image-utils` 的 sharp 可用性检测存在历史 bug，首次 prebuild 图标可能仍需一次性修补（详见 `.monkeycode/MEMORY.md`）。

---

## 9. 服务端历史兼容层

> **定位更新（2026-12-28）**：服务端代码**保留、不删除**。它是后续云端版本的实现基础（12 组路由、多租户隔离、对象存储生命周期、数据库迁移脚本均已具备），删除后重建成本远高于维护成本；CI 持续执行 `typecheck / build / test` 保证其不腐化。`client/app/login` 同样保留——它不是死代码，而是旧版 `/login` 深链接的重定向占位，云端版接入账号体系时替换为真实登录页。

服务端（Express + TypeScript + Zod + PostgreSQL 自研查询构建器 + S3 兼容对象存储）作为历史云端能力保留，**不属于个人版交付范围**。维护须知：

- `SYNC_MODE` 默认 `local`：仅注册 `/api/v1/health`、`/api/v1/config-status`（生产 404）。
- `SYNC_MODE=cloud`：动态注册 12 组路由（auth / tickets / tags / collections / ocr / upload / membership / settings / backup / feedback / image / cleanup），启动前校验 S3 配置，注册每天 3:00 的对象生命周期清理定时任务。
- 存储对象生命周期：`storage_objects` 登记 → 无引用对象入 `storage_delete_outbox` → 清理任务 `FOR UPDATE SKIP LOCKED` 领单、双检后删除、失败指数退避重试，并按已关联对象聚合更新 `users.storage_used`。
- 数据库迁移：容器每次启动执行 `run-migrations.cjs`（基线 `000_initial_schema` + 7 个增量 SQL，`schema_migrations` 去重）；`SYNC_MODE=local` 或无云模式配置时跳过迁移。
- Docker 拓扑：`postgres:15-alpine` → app（Node 20 + Python OCR）→ nginx（HTTPS 反代 + Web 静态）。

**维护注意项**：截至 2026-11-27，租户隔离、图片内容校验、验证码用途隔离、短信返回码校验、outbox 租约与 JWT 生产环境强制配置已落地。仍开放：验证码进程内 Map（多实例前需 Redis/数据库原子存储）、`cleanupOldSessions` 空实现、`ws`/`opencv.js`/`dayjs` 零引用依赖、根 `tsconfig.json` 为空对象、`.coze` entrypoint 指向不存在的 `server.js`。

---

## 10. 测试与质量基线

### 10.1 实测基线

| 检查 | 2026-09-02 | 2026-09-08 | 2026-09-11 |
|---|---|---|---|
| `npx tsc --noEmit` | 通过，0 错误 | 通过，0 错误 | 通过，0 错误 |
| jest-expo `--runInBand` | 13 套件 / 78 用例 | 13 套件 / 79 用例 | 13 套件 / 81 用例（信封 nonce + OCR 截断） |
| ESLint | 0 错误 / 3 警告 | 改动文件 0 错误 | 未全仓重跑；tsc 通过 |

2026-11-27 v1.0.2 实测：客户端 TypeScript 0 错误，ESLint 0 错误 / 0 警告，Jest 18 套件 / 110 用例全部通过；Web 生产导出通过（1468 个模块、37 个资源）；frozen lockfile 安装通过。服务端 typecheck/build 通过，常规测试 23 通过、1 个 PostgreSQL 集成用例跳过（未配置测试库时），发布布局 9/9。Android Release 使用正式 keystore 构建成功，`aapt` 确认为 `versionCode=3`、`versionName=1.0.2`，`apksigner` 验证 v2/v3 签名有效；APK 52,658,964 字节（约 50.2 MiB），SHA-256 `8df804ea335d3c9a30a8c2fce34db73b7b85ed01b119a39c05f55ef2c93a2eb9`，包含 `libexpo-sqlite.so`，未包含已移除依赖的原生库。无连接 Android 设备，未执行真机安装与运行 smoke。

2026-11-28 L17 + P4 最终复盘实测：客户端 TypeScript 0 错误，ESLint 0 错误 / 0 警告，Jest 21 套件 / 181 用例全部通过；Web 生产导出通过（1479 个模块、37 个资源）。Android Release 使用正式 keystore 重建成功，`aapt` 确认为 `versionCode=3`、`versionName=1.0.2`、`arm64-v8a`，`apksigner` 验证 v2/v3 签名有效；APK 52,703,380 字节（约 50.26 MiB），SHA-256 `2cefeb2e105f635cb3c994145b397d4a45d54bf54757a17ad33ccb6d96455bbf`，ZIP 完整性检查通过，包含 `libexpo-sqlite.so` 与 `libhermes.so`。证书 SHA-256 与上一正式版一致。未连接 Android 设备，未执行真机安装与运行 smoke。

2026-12-01 v1.0.13 全量复审实测：客户端 TypeScript 0 错误，ESLint 0 错误 / 0 警告，Jest 42 套件 / 339 用例全部通过（新增隐私会话过期读取用例），`git diff --check` 干净。Android Release 使用正式 keystore 构建成功，`aapt` 确认为 `versionCode=14`、`versionName=1.0.13`、`sdkVersion=24`、`targetSdkVersion=36`、仅含 26 个 `arm64-v8a` 原生库，Hermes 包内已确认包含本轮新增文案与代码；`apksigner` 验证 v2/v3 签名有效，证书 SHA-256 与上一正式版一致。APK 52,908,514 字节（约 50.46 MiB），SHA-256 `656ccc06fb6d5b72df6c31ca37962c938d04437e03de11fe18993c54a8a38bf7`。未连接 Android 设备，真机安装与运行 smoke 仍待人工验收。

2026-12-27 拆分与工具化批次实测：客户端 TypeScript 0 错误，ESLint 0 错误 / 0 警告，Jest **62 套件 / 556 用例**全部通过（含新增 8 条备份屏用例、3 条图片队列用例、6 条更新检查用例、14 条搜索预筛用例）；`node scripts/release.mjs --check` 通过（1.0.17 / versionCode 18 全仓一致），`--dry-run` 实测零落盘；官网 `https://piaoju.foxzzz.site/version.json` 返回 `application/json` 且字段完整。本轮未重新构建 APK，真机验收仍待下一次发版。

### 10.2 测试覆盖

| 测试文件 | 覆盖点 |
|---|---|
| `services/ai/UserAiService.test.ts` | LLM 配置校验、超时、输出清洗、HTTP 状态处理 |
| `services/backup/BackupCryptoService.test.ts` | v1/v2 加解密、参数强绑定、密码边界 |
| `services/backup/WebDavBackupService.test.ts` | 配置校验、目录创建、原生文件任务、超时取消、上传路径与错误分类 |
| `services/backup/BackupStreamService.test.ts` | TKB3/ZIP roundtrip、CRC、认证与防截断、ZIP 边界、分块内存上限 |
| `services/backup/NativeBackupFileAdapter.test.ts` | FileHandle 随机读写、offset 恢复、边界与幂等关闭 |
| `services/backup/WebBackupDownload.test.ts` | 浏览器 Blob 下载、锚点清理与 ObjectURL 释放 |
| `services/ai/LocalTagSuggester.test.ts` | 本地标签推荐打分 |
| `services/ai/LocalOcrService.test.ts` | 设备 OCR 编排、语言降级 |
| `services/backup/BackupRestoreValidation.test.ts` | 导入/条目/解压总量限额 |
| `services/local-storage/types.test.ts` | 设置规范化 |
| `services/local-storage/startup-chain.test.ts` | 启动自愈链、SQLite 故障降级、影子索引重建、per-owner 隔离、恢复回滚一致性 |
| `services/local-storage/SqliteTicketIndexStore.test.ts` | 205 条批量替换、快照冻结、事务回滚、schema 失败清理、连续写入串行化 |
| `services/local-storage/UnifiedStorageService.test.ts` | 门面只走本地、不触发网络 |
| `services/security/PrivateStorageCryptoService.test.ts` | 私密文件加解密 |
| `services/security/PrivacySession.test.ts` | 会话 TTL 与锁定 |
| `services/security/PrivacyPasswordService.test.ts` | PBKDF2 验证、并发失败锁定、旧版本迁移 |
| `services/security/SecureCredentialStore.test.ts` | 凭据名称/长度、HTTPS origin 绑定 |
| `contexts/AppOperationContext.test.tsx` | 备份/恢复全局互斥、遮罩与 Android 返回键拦截 |
| `utils/dateParser.test.ts` | 严格本地日期与非法日期拒绝 |
| `services/local-storage/tag-utils.test.ts` | 标签规范化 |
| `components/ImageEditor/ImageEditorModal.test.ts` | 图像编辑器逻辑（crop-utils） |

### 10.3 测试盲区

- `NativeLocalOcr`、`NativePerspectiveImage` 无直接单测。
- 真机/低存储空间故障注入、WebDAV 与 LLM 外部服务集成尚未自动化。

---

## 11. 代码审查发现

以下为本次审查确认的问题，按优先级分级。修复建议见[第 16 节](#16-后续迭代路线建议)。

**修复执行状态（2026-11-27）**：H1–H18、M1–M15、L16/L17/L18、P4/P11 与 11.8/11.9 加固已落地。M6 类型逃逸已在 v1.0.2 清理；P6/P12 保留。详见 11.4–11.14。

### 11.1 高优先级

| # | 问题 | 位置 |
|---|---|---|
| H1 | ~~`setOwnerId` 未清 `cachedSettings`~~ **已修**（见 11.4） | `LocalTicketService.ts` `setOwnerId` |
| H2 | ~~committed 分支误删有效密文~~ **已修**（见 11.4） | `LocalTicketService.ts` `recoverPrivateMigrations` |
| H3 | ~~`blockedPermissions` 含 `ACCESS_FINE_LOCATION`~~ **配置与 Manifest 均已修** | `app.config.ts` + `AndroidManifest.xml` |
| H4 | ~~锁定态私密标题可搜~~ **服务层已修**；搜索页 M10 已于 09-08 去掉无条件过滤 | `LocalTicketService.ts` `searchTickets`、`search/index.tsx` |
| H5 | ~~索引无写队列~~ **已修**；H10/H11 丢写窗口已于 09-08 闭合 | `LocalTicketService.ts` 索引层 |
| H14 | ~~备份 `forBackup` 绕过会话~~ **已修**（见 11.8） | `backup/index.tsx` |
| H15 | ~~锁定态首页露私密标题~~ **已修**（见 11.8） | `LocalTicketService.ts` `getTickets` |
| H16 | ~~guest 冷启动双目录~~ **已修**（见 11.8） | `LocalTicketService.ts` `setOwnerId` |
| H17 | ~~`index.json` 非原子写~~ **已修**（见 11.8） | `LocalTicketService.ts` `writeJsonFile` |

### 11.2 中优先级

| # | 问题 |
|---|---|
| M1 | ~~无缩略图 URL 时索引不同步~~ **已修**（09-11）：无 URL 仍写 `isCloudSynced` / `cloudId` | `LocalTicketService.ts` `markTicketSynced` |
| M2 | ~~更新后回读误报失败~~ **已修**（09-11）：`UnifiedStorageService.updateTicket` 直接返回写入结果 | `UnifiedStorageService.ts` |
| M3 | ~~MKCOL 无超时~~ **已修**（09-11）：与 PUT 同 180s `AbortController` | `WebDavBackupService.ts` |
| M4 | ~~Web 设置 JSON.parse 无容错~~ **已修**（09-11） | `UnifiedStorageService.ts` `initialize` |
| M5 | ~~`.creating` 残留无法自愈~~ **已修**（09-11）：`cleanupOrphanTemporaryFiles` 删除 `.{id}.creating` | `LocalTicketService.ts` |
| M6 | 中 | ~~多处 `null as any` / `@ts-ignore`~~ **已修（v1.0.2）**：生产代码已无 `as any` / `@ts-ignore`；legacy 文件系统常量集中补齐类型声明 |
| M7 | ~~合集计数硬编码 0~~ **已修**（09-11）：按索引 `collectionId` 计数 | `LocalTicketService.ts` `getCollections`、`collections/index.tsx` |
| M8 | ~~`restoreTicket` 无目标冲突防护~~ **已修**（09-08）：活动目录冲突时 `allocateUniqueDir` 生成 `原名_N`；删除进回收站若同 id 已存在则覆盖旧回收站条目 | `LocalTicketService.ts` `restoreTicket` / `deleteTicket` |
| M9 | ~~固定 5 分钟 TTL~~ **已修**（09-08）：`isPrivacySessionUnlocked` 在有效期内滚动续期；切后台仍立即 lock | `PrivacySession.ts` |

### 11.3 低优先级 / 卫生

- ~~死代码链：登录页、`AuthContext` 登录桩、`LoginPrompt` 与云同步队列~~：L17 已清理，`/login` 仅保留重定向；`SmartDateInput` / `utils` 无引用项可继续收敛。
- ~~`screens/themes` 主题切换页无导航入口~~ **已接入**：设置页「主题换肤」跳转 `/themes`。
- `USER_GUIDE.md` 曾为云端旧版说明（含登录、会员、短信重置等已移除功能），已于 2026-09-02 重写为本地优先版本。
- 可疑未用依赖：`zod`、`buffer`、`react-native-chart-kit`、`react-native-webview`、`@react-native-masked-view/masked-view`、`@react-native-picker/picker`、`expo-auth-session`、`expo-blur`、`expo-camera`、`expo-font`、`expo-haptics`、`expo-linear-gradient`、`expo-symbols`、`expo-system-ui`、`expo-web-browser`、`dayjs` 等（移除前用 `depcheck` 复核框架隐式依赖）。
- `client/services/local-storage/DESIGN.md` 描述已废弃的 cloud-first 三模式，已于 2026-09-02 加弃用声明（仅作历史参考），可择期删除。
- ~~`client/.env.example` 为云端遗留~~ **已清理**：改为说明本地优先版无必填后端地址。
- `.npmrc` 将 registry 固定为 npmmirror（中国镜像）：作为开源仓库发布时海外协作者会被强制走镜像，建议删除该文件或改用可覆盖配置。
- `patches/expo@54.0.33.patch`（经 `patchedDependencies` 强制应用）为扣子平台 Web 端 HMR 等待逻辑，依赖 `EXPO_PUBLIC_COZE_PROJECT_ID`；本地优先版未设置该变量时逻辑跳过、无害，但属平台遗留，可评估移除以减负。
- vim 交换文件已移出仓库（原 `.UnifiedStorageService.ts.swp` 不再被跟踪）。
- ~~`LocalTicketService.ts` 约 2060 行待拆分~~ **已拆分**：现为 11 行入口薄壳，继承 `ticketTrashOperations` / `ticketCrudOperations` 等职责模块与 1058 行 `LocalTicketStorageBase`（继续拆基类需改继承为组合，暂缓）。
- 过时注释：`getTickets` 声称避免 N+1，实际索引读取仍为并发 N+1。
- `server`：验证码内存态（多实例前需替换）、`cleanupOldSessions` 空实现、`ws`/`opencv.js`/`dayjs` 冗余、根 `tsconfig.json` 为空对象、`client/package-lock.json` 与 pnpm 并存。

### 11.4 修复明细（2026-09-06 批次）

| # | 修复方案 | 位置 |
|---|---|---|
| H1 | `setOwnerId` 检测到 owner 变化时同步清除 `cachedSettings` 与 `ticketIndexCache`，杜绝跨用户数据残留 | `LocalTicketService.ts` `setOwnerId` |
| H2 | `recoverPrivateMigrations` 的 committed 分支改用 `/\.migrating(?:\.enc)?$/` 精确匹配只删临时残留文件，保留有效 `.enc` 密文图片 | `LocalTicketService.ts` `recoverPrivateMigrations` |
| H3 | `blockedPermissions` 移除 `ACCESS_FINE_LOCATION`，与 `expo-location` 定位能力恢复一致 | `app.config.ts` |
| H4 | `searchTickets` **锁定态**按索引 `isPrivate` 过滤（解锁后可搜）；「始终过滤」为过满措辞 | `LocalTicketService.ts` `searchTickets` |
| H5 | 索引写入串行化（`indexWriteChain` 写队列）+ 单例内存缓存（`ticketIndexCache`）+ 150ms 防抖合并落盘；`updateTicketIndex` 只改缓存入队；读-改-写走缓存引用语义；web 平台维持直接写 | `LocalTicketService.ts` 索引层 |
| M6（部分） | 回收站占位对象移除非法 `sortOrder: 0` 字段 | `LocalTicketService.ts` |
| M8 | 09-06 批次**未落地**（commit 文案虚报）。09-08 已落地：恢复时活动目录冲突自动 `原名_N`；删除进回收站覆盖同 id 旧条目 | `LocalTicketService.ts` `restoreTicket` / `allocateUniqueDir` |
| M9 | 09-06 批次**未落地**。09-08 已落地：`touchPrivacySession` + `isPrivacySessionUnlocked` 有效期内滚动 TTL | `PrivacySession.ts` |

### 11.5 2026-09-07 复盘新发现

对照当时源码（`44e6cb9`）的增量问题。09-08 批次落地状态见 11.6。

| # | 级别 | 问题 | 位置 |
|---|---|---|---|
| H10 | 高 | ~~索引 150ms 防抖丢写~~ **已修**（见 11.6） | `LocalTicketService.ts`、`app/_layout.tsx` |
| H11 | 高 | ~~`setOwnerId` 未先 flush~~ **已修**（见 11.6） | `LocalTicketService.ts` `setOwnerId` |
| H12 | 高 | ~~加密备份恢复先删 cache~~ **已修**（见 11.6） | `backup/index.tsx` |
| H13 | 高 | ~~`thumbnailPath` 路径穿越~~ **已修**（见 11.6）；恢复侧清空外来 `thumbnailPath` | `LocalTicketService.ts` `isSafeRelativeImagePath`、`backup/index.tsx` |
| M10 | 中 | ~~搜索页丢掉全部私密票~~ **已修**（见 11.6） | `search/index.tsx` |
| M11 | 中 | ~~公开→私密明文 thumb 残留~~ **已修**（迁移加密明文 thumb 并清 `thumbnailPath`）；迁回公开走 `ensurePublicThumbnail`（M14） | `LocalTicketService.ts` 私密迁移 |
| M12 | 中 | ~~标签改名绕过会话~~ **已修**（见 11.7） | `LocalTicketService.ts` |
| M13 | 中 | ~~信封 nonce 未校验 / 锁屏不清密钥~~ **会话侧已修**（见 11.7/11.8）；隐私密码仍单次 SHA256、失败计数进程重启清零 | `PrivateStorageCryptoService.ts`、`PrivacySession.ts` |
| M14 | 中 | ~~备份恢复不生成缩略图~~ **已修**（见 11.7） | `LocalTicketService.ts` `ensurePublicThumbnail` |
| M15 | 中 | ~~同 M8 无冲突处理~~ **已修**（见 11.6） | `LocalTicketService.ts` `restoreTicket` / `deleteTicket` |
| L16 | 低 | ~~已解锁仍标「待验证」~~ **已修**（见 11.6） | `ticket-detail/index.tsx` |
| L17 | 低 | ~~云端遗留仍可编译：`markTicketSynced`、首页 `isCloudSynced` 云标、`AuthContext.login` 实为 `skipLogin`、help FAQ「会员权益」文案~~ **已修**（见 11.13） | 见 11.13 死代码链清理 |

### 11.6 修复明细（2026-09-08 批次）

| # | 修复方案 | 位置 |
|---|---|---|
| H10 | `createTicket` / `updateTicket` / `addToIndex` 等写路径强制 `flushTicketIndex`；切后台 `_layout` 在 lock 隐私会话前 flush 索引 | `LocalTicketService.ts`、`app/_layout.tsx` |
| H11 | `setOwnerId` 先 `await flushTicketIndex()` 再清 cache / 改 `baseDir`，并复位 `privateFlagRepairDone` | `LocalTicketService.ts` `setOwnerId` |
| H12 | `handleImport` 选文件时把加密包读入内存信封 `encryptedContent`；`finally` 可删 cache；确认密码走内存 | `backup/index.tsx` |
| H13 | `isSafeRelativeImagePath` = `/^images\/[\w.-]+$/` 且无 `..`；删除 / 索引 / 恢复发布共用。备份恢复清空外来 `thumbnailPath` | `LocalTicketService.ts`、`backup/index.tsx` |
| H3 | Manifest 去掉 `ACCESS_FINE_LOCATION tools:node="remove"`，与 `app.config.ts` 一致 | `AndroidManifest.xml` |
| M8 / M15 | 恢复时活动目录冲突走 `allocateUniqueDir`（`原名_N`）；删除进回收站若同 id 已存在则先删旧 trash 再 move，保持 id | `LocalTicketService.ts` |
| M9 | `touchPrivacySession`；`isPrivacySessionUnlocked` 成功时滚动 TTL；切后台仍立即 lock | `PrivacySession.ts` + 测试 |
| M10 | 搜索页去掉 `ticket.isPrivate` 无条件过滤，已解锁私密票可搜 | `search/index.tsx` |
| M11 | 公开→私密迁移同时加密明文 `thumb_*.jpg` 并清 `thumbnailPath` | `LocalTicketService.ts` |
| L16 | 详情页已解锁私密票不再强制「待验证」 | `ticket-detail/index.tsx` |

### 11.7 修复明细（2026-09-11 批次）

| # | 修复方案 | 位置 |
|---|---|---|
| M12 | `replaceTicketTagNames` / `rebuildTagCounts` 去掉 `forBackup: true`，锁定态跳过私密票 | `LocalTicketService.ts` |
| M13 | 解密校验 nonce 长度/类型与 ciphertext 非空；锁屏 / 切用户 / 切后台调用 `clearPrivateStorageKeyCache` | `PrivateStorageCryptoService.ts`、`_layout.tsx`、`privacy-box`、`setOwnerId` |
| M14 | `ensurePublicThumbnail`：备份发布、迁回公开、回收站恢复时为公开票首图生成 `thumb_*.jpg` | `LocalTicketService.ts` |
| M1 | `markTicketSynced` 无缩略图 URL 仍同步 `isCloudSynced` / `cloudId` 并 flush | `LocalTicketService.ts` |
| M2 | `UnifiedStorageService.updateTicket` 直接返回写入结果，不再二次 `getTicket` | `UnifiedStorageService.ts` |
| M3 | `ensureWebDavDirectory` MKCOL 加 180s 超时 | `WebDavBackupService.ts` |
| M4 | Web 设置 `JSON.parse` 失败回退默认 | `UnifiedStorageService.ts` |
| M5 | `cleanupOrphanTemporaryFiles` 删除 `.{id}.creating` 残留目录 | `LocalTicketService.ts` |
| M7 | `getCollections` 按索引 `collectionId` 计数；合集页消费该字段 | `LocalTicketService.ts`、`collections/index.tsx` |
| P11 | OCR 超长文本截断到 100,000 字符，不再整单丢弃 | `LocalOcrService.ts` |

### 11.8 隐私与丢数高优（2026-09-11 复盘后）

对照当时源码的增量问题，本批次已落地：

| # | 级别 | 问题与修复 | 位置 |
|---|---|---|---|
| H14 | 高 | 备份曾 `getTicket(..., true)` / `resolveTicketImageUri(..., true)` 绕过隐私会话，锁定态可明文导出私密票。现去掉 `forBackup`；含私密票必须设备份密码 | `backup/index.tsx` |
| H15 | 高 | 锁定态首页可渲染私密标题（`isPrivate \|\| false` 把缺标志当公开）。`getTickets` 先自愈 `isPrivate` 再过滤，仅保留 `isPrivate === false`；缺标志当私密 | `LocalTicketService.ts` `getTickets`、`home/index.tsx` |
| H16 | 高 | 构造时 `baseDir=TicketManager/`，未初始化的 `setOwnerId('guest')` 会切到 `TicketManager/guest/`。guest 现固定根目录，同 owner 且路径已对齐才短路 | `LocalTicketService.ts` `setOwnerId` |
| H17 | 高 | 紧凑索引直接覆盖 `index.json`，崩溃可截断。现写 `index.json.tmp` 再 `delete` + `moveAsync`；启动清理 `index.json.tmp`；强制 flush 失败向上抛，防抖 flush 的 catch 只打日志 | `LocalTicketService.ts` `writeJsonFile` / `cleanupOrphanTemporaryFiles` |
| M13 补 | 中 | TTL 到期 / `lockPrivacySession` 原先不清密钥缓存。现 lock 时 `clearPrivateStorageKeyCache`；切后台 `_layout` 与切用户 `setOwnerId` 同样清缓存 | `PrivacySession.ts`、`_layout.tsx`、`privacy-box/index.tsx` |
| L18 | 低 | `ticketId` 拼进路径无白名单。`isSafeTicketId`（`/^[\w-]+$/` 且无 `..`）用于 get/delete/restore/图片解析/`markTicketPendingSync` | `LocalTicketService.ts` |

残留：备份恢复的冲突判定仍基于票据时间戳（已拒绝未来时间与不可信时间覆盖，见 11.9）。

### 11.9 复盘加固（2026-09-15）

对 11.8 的实现做二次对抗性复核后修正：

| # | 级别 | 问题与修复 | 位置 |
|---|---|---|---|
| H17 补 | 高 | 原「先 `delete` 正式文件再 `moveAsync`」仍存在丢索引窗口，且启动清理会删掉唯一幸存者 `.tmp`。现改为：写 `.tmp` → 旧文件 move 到 `.bak` → `.tmp` 落为正式 → 删 `.bak`；move 失败从 `.bak` 回滚。新增 `recoverIndexFile()` 在 `initIndexFile` 之前执行：正式文件缺失时优先用 `.tmp`、其次 `.bak` 恢复；清理步骤跳过 `index.json.*` | `LocalTicketService.ts` `writeJsonFile` / `recoverIndexFile` / `cleanupOrphanTemporaryFiles` |
| H15 补 | 高 | 锁定态索引缺 `isPrivate` 时，`getTicket` 因密文无法解密返回 null，导致自愈永不成功、`privateFlagRepairDone` 无法置位、每次列表重复扫描。现改为：返回 null 时检查 `meta.enc` 是否存在，存在即判定私密并写回索引缓存 | `LocalTicketService.ts` `getTickets` |
| H15 补 2 | 高 | 首页/搜索不监听锁定事件，解锁后切后台时私密标题仍停留在 React state。现在两页监听 `AppState`：非 active 清空列表/结果，回到 active 重新拉取 | `home/index.tsx`、`search/index.tsx` |
| H14 补 | 高 | `forBackup` 参数虽无调用方传 true，但仍是可被任意新代码打开的公开开关。现彻底删除该参数；备份在锁定态且所选范围含私密票时直接报错，而非静默导出缺失私密票的备份 | `LocalTicketService.ts` `readTicketMetadata` / `getTicket` / `resolveTicketImageUri`、`backup/index.tsx` `gatherBackupData` |
| H18 | 高 | 备份恢复信任外来 `updatedAt` 与整包字段。现恢复侧只写入白名单字段（丢弃 `tagIds`/`cloudId`/云端图片字段等），图片 id 重写；冲突基准时间拒绝未来时间，且不可信时间不覆盖已有票据，`updatedAt` 非法时回退 `createdAt` | `backup/index.tsx` `restoreTicket` / `resolveBackupTimestamp` |
| L18 补 | 低 | `publishStagedRestores` / `permanentlyDeleteTicket` 补 `isSafeTicketId` 校验 | `LocalTicketService.ts` |

新增单测：索引只剩 `.tmp` / 只剩 `.bak` 时的启动恢复、锁定态缺 `isPrivate` 自愈为私密且列表不泄露。

仍开放：备份恢复的冲突判定仍以时间戳为准（符合增量恢复设计，已拒绝未来时间与不可信时间覆盖）；P4 已落地原生流式化，P6/P12 保留。

### 11.10 深度复盘加固（2026-11-27）

| 面 | 已落地修复 |
|---|---|
| 数据完整性 | 所有公共本地写入进入统一串行队列，队列内部只调用显式 Internal 方法；备份/恢复持有独占 mutation 锁。恢复先写 staging 并构建深索引快照，逐票发布，失败顺序回滚；回滚失败保留现场。JSON/密文改为临时文件、备份与原子替换，启动可恢复中断写入 |
| 备份安全 | 旧 ChaCha20-Poly1305 信封使用异步 PBKDF2-SHA-256 210,000 次；原生流式归档导出时逐块计算 CRC，导入时校验归档与数据；旧 JSZip 兼容路径仍启用 CRC32；仅打包所选票据引用的合集/标签，避免范围外私密元数据进入明文备份；补齐票数、图片数、单图、源图总量、元数据与解压总量限额 |
| 隐私 | 私密索引仅持久化占位字段，解锁后内存补全；锁定态首页/搜索/回收站/标签/合集不泄露私密内容；私密图片解密与清理串行，避免锁定后明文缓存回写；私密转公开在解密后及提交前复核会话，失败清理明文副本；隐私密码 PBKDF2、串行失败计数与旧记录迁移 |
| 凭据 | WebDAV 密码与 LLM Key 绑定 HTTPS origin；旧未绑定凭据失效并要求重输，防止恢复的恶意配置外发已有密钥 |
| UI 竞态 | 搜索请求序号防止旧响应覆盖；OCR 取消/超时不弹过期错误；严格本地日期解析拒绝 `2026-02-29` 一类非法日期；合集名称以合集表为准；首页初始化与 Hook 依赖收口 |
| 发布链 | pnpm frozen lockfile 与完整性校验恢复；移除安装期自动变异脚本；原生 OCR patch 幂等并限制输入；Android Release 签名 fail-closed、versionCode 3 / 1.0.2、keystore 相对路径统一；CI 覆盖客户端、服务端、Android Release 与 Docker local-mode health |
| 云模式 | JWT userId 运行时校验与路由认证收口；ticket/image/collection/tag/trash 租户隔离与数据库复合外键；真实图片内容校验、配额行锁、staged-upload 宽限期；outbox 租约/fencing/并发引用保护；验证码用途隔离与短信提供商返回码校验；融合认证默认关闭 |

验证基线：该批次客户端 17 套件 / 103 用例，TypeScript 与 ESLint 零错误/零警告；服务端 23 通过、1 个 PostgreSQL 集成用例在未配置测试库时跳过，另已使用一次性 PostgreSQL 完成 8/8 集成验证；发布布局 9/9。最终 Docker 镜像已构建并完成容器内 local-mode smoke。Android Release 已在本机完整构建并通过 `aapt` / `apksigner` 校验：56 MB，`versionCode=2`、`versionName=1.0.1`，v2/v3 签名有效（验证使用临时 CI 密钥，不是正式发布密钥）。Web 生产导出已通过：1467 个模块、37 个资源；pnpm monorepo 依赖解析阻塞已解除。

### 11.11 SQLite 影子索引与依赖瘦身（2026-11-27，v1.0.2）

| 面 | 已落地变更 |
|---|---|
| 数据层兼容 | 新增 `SqliteTicketIndexStore`，JSON 仍是权威主存储；仅 JSON 成功后同步 SQLite，故障会话内降级且不阻断业务；备份格式不变，不包含影子库 |
| 数据一致性 | SQLite 使用 exclusive transaction 全量替换，100 条批量插入；JSON 与 SQLite 接收同一冻结快照；读取 rows/meta 在同一事务内完成；schema 初始化失败关闭连接 |
| 隔离与隐私 | 每个 owner 独立 SQLite 文件；切 owner 关闭旧连接；私密项在 SQLite 边界再次占位化；Web 平台 stub 避免引入 WASM/Worker |
| 测试 | 新增 SQLite 单测与启动链集成测试，覆盖 205 条批量、回滚、schema 失败、故障降级、启动重建、owner 隔离与恢复回滚一致性；Jest 18 套件 / 110 用例通过 |
| 依赖瘦身 | 经 depcheck 与人工引用核查后移除 `buffer`、`expo-auth-session`、`expo-blur`、`expo-camera`、`expo-haptics`、`expo-linear-gradient`、`expo-symbols`、`expo-system-ui`、`expo-web-browser`、`react-native-chart-kit`、`zod` 共 11 个运行时依赖 |
| 发布验证 | 正式签名 APK 重建成功，约 50.2 MiB，v2/v3 签名有效，`versionCode=3` / `versionName=1.0.2`；APK 包含 SQLite 原生库且不含已移除依赖的原生模块。未连接 Android 设备，真机 smoke 待验收 |

### 11.12 类型逃逸清理（2026-11-27，v1.0.2）

- 生产代码中的 `as any` 与 `@ts-ignore` 已清零；测试代码为访问私有方法保留的测试替身不在生产类型门禁范围内。
- `declarations.d.ts` 为 `expo-file-system/legacy` 补齐 `documentDirectory`、`cacheDirectory`、`EncodingType` 的准确声明，移除 3 个文件中的 5 处忽略注释。
- 路由跳转、排序状态、FontAwesome 图标名、主题背景色映射改为显式类型；`Screen` 的 ReactElement props 改为 `Record<string, unknown>` 并做窄化，不再依赖 `any` 透传。
- TypeScript、ESLint、18 套件 / 110 用例与 Web 导出均通过；最终正式签名 APK 已按当前工作树重建并复验。

### 11.13 L17 云端遗留死代码清理（2026-11-27）

- 删除无调用方的云同步队列 API（`markTicketSynced`、待上传/更新/删除队列等）；新安装不再创建 `sync_status.json`。
- `AuthContext` 收敛为本地设备头像资料，移除 token、游客状态、验证码、一键登录、跳过登录和退出登录等空壳链；`/login` 路由继续重定向首页，保留旧深链接兼容。
- 移除无引用的登录页表单、`LoginPrompt` 与购买/会员价格样式；首页不再展示 `isCloudSynced` 云标，票据删除统一提示移入回收站。
- 导航与 FAQ 改为“个人版功能”，保留 `/membership` 现有页面路径；历史云字段和已有 `sync_status.json` 原样保留，避免破坏旧数据与备份兼容。
- 新增新安装不生成同步队列、旧云字段/队列文件读取不变的回归测试；TypeScript、ESLint、18 套件 / 111 用例及 Web 导出均通过。

### 11.14 P4 备份流式化（2026-11-27）

- 原生端改用 Expo File/FileHandle 随机读写，按 256 KiB 分块复制图片；自定义标准 STORE ZIP 按顺序写盘并生成 central directory，不再将全部图片 Base64 与完整 ZIP 同时驻留 JS 内存。Web 端因无原生持久化文件仓库，继续使用旧 JSZip 路径，并通过 Blob/ObjectURL 触发浏览器下载，不再依赖不可用的 `file://` 分享。
- 新导出文件采用 `TKB3` 外层格式：有密码时使用 PBKDF2-SHA-256 210,000 次派生 ChaCha20-Poly1305 密钥，ZIP 明文按块认证加密；原始 header、帧序号与密文绑定，末尾空认证帧拒绝截断。留空密码仍可导出，使用独立的明文 `TKB3` 包装。
- 新恢复只把 manifest/data 元数据读入 JS，图片按条目直接解压到暂存目录；原增量恢复、冲突处理、staging 发布和失败回滚不变。旧 JSON + Base64 ZIP 与 v1/v2 加密信封仍可读取。
- DocumentPicker 选中的文件先复制到应用自有缓存，确保读取期间 URI 不被系统回收；新恢复与导出仍分别处于 `runExclusive` 全局锁内。隐私前置检查、锁获取失败、解析失败与取消弹窗均会复位状态并清理资源；reader 关闭失败可重试且保留缓存副本，不误删仍打开的文件。待上传原生备份在替换、关闭结果弹窗或卸载页面时清理。
- 原生 WebDAV 通过 `createUploadTask` 直接发送 `file://`，超时先等待原生任务取消；取消失败时明确报告“上传状态未知”，避免把可能仍在上传的任务当作普通连接错误立即重试。
- 归档读取拒绝 ZIP64、加密/非 STORE entry、重复路径、目录穿越、重叠 local entry、缺失 manifest/data 与越界偏移；v3 加密分块固定为 256 KiB，避免极小分块放大帧数。导出逐块 CRC 校验，失败关闭句柄并删除未完成文件；close 与 delete 分别尝试，首次 close 失败不跳过文件清理。
- 兼容边界：**旧版 App 不能读取新版 `TKB3` 备份**；含本次改动的 App 可同时读取新旧备份。归档内 `manifest.version` 仍为 2，便于归档语义兼容。
- 剩余成本：票据元数据 JSON 与 central directory 仍随票数增长；旧备份读取、单张私密图片的 `encryptFile` 仍可能整文件读取；CRC/PBKDF2/AEAD 仍在 JS 线程。对应 P6/屏层拆分继续保留。
- 二次复核补齐资源生命周期：旧版加密备份的确认/取消携带源 URI；未上传的原生临时目录在关闭、替换或卸载时清理；远端上传成功后的本地清理/状态写入失败不再误报为上传失败。格式探测、源图片和打开读取器失败均重试关闭，重试仍失败则保留缓存，避免误删打开中的文件。
- 最终复盘修复：DocumentPicker 复制、格式探测与旧信封读取整体纳入全局独占锁；Android 恢复确认改为可取消 Modal，密码、恢复确认与手动 WebDAV 上传增加同步 single-flight 防重复提交；WebDAV 状态写入复用独占 mutation，避免嵌套写队列死锁；关闭待上传结果或开始新导出前等待活动上传结算后再清理缓存。
- 归档 `closeAndVerify` 首次关闭失败可重试，成功后保留已验证标志；后续 `getInfo`、大小校验或分享失败不再删除完整备份，并明确提示重试。浏览器 ObjectURL 延迟 60 秒撤销。
- 历史兼容：恢复票据、图片、合集和标签时有界保留旧云字段；本地图片与合集编辑不再篡改历史云标记。清洗拒绝超长/畸形值并规范时间，不触发任何云端行为。
- 新增流式归档、加密认证、边界校验、内存适配器、原生句柄、关闭失败重试、WebDAV、浏览器下载与历史云字段回归测试；TypeScript、ESLint、21 套件 / 181 用例及 Web 导出通过。Android Release 构建与静态签名验证通过；真机大文件 smoke 仍待连接设备验收。

### 11.15 全量复审与交互加固（2026-12-01，v1.0.13）

本轮以“安全边界 → 性能路径 → 交互一致性”的顺序重新审查客户端与发布链，只改动审查确认成立的问题，逐项回归。

- 隐私边界收口：`UserAiService` 删除 `LlmTicketInput.allowLlmProcessing` 放行分支，私密票据一律抛错，历史遗留字段不再具备绕过能力；模型层仍保留该持久化字段以兼容旧数据，但读取路径不再解释它。云端多模态的 `recognizeTicketWithCloudVision` 本已无条件拦截，两条链路共用 `postJson`。
- 凭据随重定向外泄的防护：LLM 请求与 WebDAV（含 Basic 凭据、MKCOL 前置探测）统一 `redirect: 'error'`；连接失败提示收敛为“检查网络与 API 根地址”，不回显 URL 与凭据。
- 隐私会话读取路径不再同步改写状态：`isPrivacySessionUnlocked()` 过期时只报告“已锁定”，补锁通过 `scheduleDeferredLock()` 延后到下一个宏任务，避免在票据遍历中途触发监听器与私密缓存清理；有效期内滚动续期行为保持原设计并补测。
- 私密图片解密错误分级：会话锁定、密钥不可用/无效原样透传，其余异常归为“私密票据文件已损坏”，避免把需要重解锁或重设隐私箱的情形误导为文件损坏。
- 备份加解密主线程让出：每 16 帧插入一次宏任务 yield，并引入单帧明文缓存（锁定/清理时归零），大体积备份与恢复不再长时间阻塞 JS 线程。
- 索引快路径：`getTagsInternal` 在隐私会话锁定时直接统计公开票据索引的 `tagRefs`，不再逐张读取票据文件；仅在旧索引缺少 `tagRefs` 时回退按票读取。`searchTicketsInternal` 对标题与标签名命中的公开票据走索引快路径，私密命中仍解密元数据并以存在性判断替代强转。
- 交互一致性：标签、合集删除增加 `Alert` 二次确认；保存标签/合集增加 `isSaving` 单飞与禁用态；Android 上被原生 Modal 遮挡的弹窗校验改用 Toast；合并标签提示文案改为与实际交互一致。
- 首页刷新链路：`refreshList` 统一焦点返回、回前台、隐私解锁三个入口，合并同刻重复请求并在搜索态沿用关键字；列表已有数据时静默刷新，消除整屏加载闪烁；`clearFilters` 不再与筛选副作用重复取数；排序下拉隐藏无意义的“全部”项，避免回传 `null` 造成非法 `sortBy`。
- 页面生命周期：票据编辑与详情的延时 `router.back()` 改为可取消的 `scheduleBack()` 并在卸载时清理，避免已在上一层时再弹掉一个页面；票据上传页隐私开关不再在状态更新函数内写 ref；回收站非法时间戳显示“删除时间未知”；用户协议中的 `&quot;` 实体改为正常引号；隐私箱在会话仍有效时直接复用而不重复索要密码；备份入口按钮按实际禁用状态呈现。
- 无障碍与多语言：标签行、下拉选项、头像选择、备份按钮补齐 `accessibilityRole` / `accessibilityState` / `accessibilityLabel`；预设头像名与新增提示进入 `en.ts` / `zh-TW.ts`，翻译完整性测试同步通过。
- 刻意保留并说明理由：备份导出仍在全局独占锁内完成系统分享（用户明确要求的约束）；切后台清空未保存的私密编辑属于隐私要求；旧 v1/v2 备份的 zip 膨胀面保留为 P2（真正的修复需要流式解压，在 Hermes 上不可靠），后续考虑直接停用旧格式；`jszip@3.10.1` 原型污染通告不在本补丁版本迁移到 fflate；读取路径的旧私密迁移写入仍留在 `withMutation` 之外以避免重入死锁；服务端项（共享 IP 限流桶、反馈 `contact` 开放转发、隐私密码改密未限流、`maskEnvValue` 部分回显、`collections.ts` N+2 参数、`/ocr/status` 与 `/auth/fusion/status` 未鉴权）只在 `SYNC_MODE=cloud` 的可选部署下生效，发布客户端强制 `storageMode: 'local-only'`，另行处置。
- 验证：客户端 TypeScript 0 错误、ESLint 0 错误 / 0 警告、Jest 42 套件 / 339 用例全部通过（新增隐私会话过期读取用例）；`git diff --check` 干净。

### 11.16 CI 三条失败链路复盘（2026-12-01）

`v1.0.13` 推送后 Actions 运行 46678827386 三个作业仍为红，且失败点在上一次纯文档提交 `d54b8f3` 就已存在，与本轮客户端改动无关，属于发布链自身的既有缺陷。逐条定位如下。

- "Frozen install and checks" → Server tests：`postgres-client.ts` 原本写作 `import pg, { Pool } from 'pg'` 的混合导入。Node 20 在 `--import tsx --experimental-test-module-mocks` 的自定义加载链下，不会为被拦截的 CommonJS 模块分析 `pg` 的具名导出，于是 `tests/fusion-auth.test.ts` 动态导入 `src/routes/auth.js` 时抛出 `The requested module 'pg' does not provide an export named 'Pool'`；本机 Node 23 已修复该分析路径，所以本地一直是绿。修复为 `import type { Pool } from 'pg'` + 运行时 `const { Pool: PgPool } = pg`，全仓其余 `pg` 引用本就是 type-only。用 `node:20-alpine` 挂载同一 `node_modules` 复现验证：还原旧代码即报上述 `SyntaxError`，改后同命令 43 项、42 通过、1 跳过、0 失败。
- "Android Release assemble" → Set up Android SDK：`android-actions/setup-android@v3` 仍要安装 Google 仓库已下线的 `tools` 包（`Failed to find package 'tools'` → sdkmanager 退出码 1）。改为直接使用 runner 预装 SDK：先解析 `sdkmanager`（`command -v` 优先，否则在 `$ANDROID_HOME/cmdline-tools/*/bin/` 深度 3 内查找）并导出 `SDKMANAGER` / `ANDROID_SDK_ROOT`，再显式安装 `platform-tools`、`platforms;android-36`、`build-tools;36.0.0`、`ndk;27.1.12297006`、`cmake;3.22.1`。发现逻辑在本地 `/home/mutu/android-sdk` 验证可解析出 `cmdline-tools/latest/bin/sdkmanager` 并返回版本号。
- "Server Docker build" → Smoke test：原步骤在 `docker run -d` 后立即用 `docker port` 解析随机宿主端口，容器若已退出则取到空串，URL 退化为 `http://127.0.0.1:80/...`，只留下 `curl: (56) Recv failure: Connection reset by peer`，真实原因（进程退出日志）被完全掩盖。改为固定宿主端口 `127.0.0.1:15000`，轮询容器状态与 `/api/v1/health`，失败时先输出容器状态与 `docker logs` 再以退出码 1 结束。用 11-27 的旧镜像验证新脚本能在数秒内直接给出退出原因，而不是误导性的网络错误。
- 说明：CI 的镜像由当前 HEAD 全新构建，`run-migrations.cjs` 早已带 `SYNC_MODE !== 'cloud'` 跳过分支，因此旧镜像复现出的"数据库迁移缺少配置"不是 CI 那次失败的直接原因。用当前 HEAD 重新 `docker build` 后执行同一加固脚本：`/api/v1/health` 返回 `{"status":"ok"}`、日志含 `[migrations] 本地模式跳过数据库迁移`，冒烟通过；故 CI 侧的失败来自该步骤对随机宿主端口与 `docker port` 的脆弱依赖，固定端口与日志兜底后即可暴露（或规避）真实原因。
- 上述三项修复推送后（运行 47509967307），“Frozen install and checks” 与 “Server Docker build” 均已转绿，“Android Release assemble” 也首次跑到最后的校验步骤，暴露出第四个既有缺陷：`apksigner` 打印的证书指纹是小写十六进制，而 CI 临时密钥步骤用 `tr '[:upper:]' '[:lower:]'` 之外的大写转换得到 `CI_CERTIFICATE_SHA256`，`test` 严格比较大小写不一致直接失败（该步骤此前从未执行到，因此一直潜伏）。修复为比较前双方统一去冒号并转小写，同时把 `aapt` 改为缺失时回退 `aapt2`。本地用正式签名 APK 以大写指纹复现：旧写法退出码 1，新步骤完整通过（含 `versionCode='14'` / `versionName='1.0.13'` 校验）。

### 11.17 视觉体系升级与反馈渠道调整（2026-12-06，v1.0.14）

- 统一组件与令牌：新增 `components/ui/`（`Button`、`Card`、`Chip`、`ListRow`、`EmptyState`、`Skeleton`、`ConfirmDialog`、`TextField`）和 `components/Motion`（`PressableScale`、`FadeSlideIn`、`MotionModal`、`useReducedMotion`）。页面样式统一走 `createStyles(theme)` 工厂，颜色只用 `accent` / `accentSoft` / `onAccent` 等令牌；全仓已无 `theme.primary` 与 `theme.buttonPrimaryText` 的引用，用户选择的强调色对所有页面生效。
- 页面迁移：标签管理、合集管理、回收站、个人中心、设置、帮助、隐私箱密码页按新组件重做；首页、搜索、主题换肤、票据详情与编辑、PDF 导出、备份、隐私箱完成令牌迁移。确认类弹窗统一为 `ConfirmDialog`，覆盖云端多模态上传授权、放弃未保存草稿、删除标签与合集、彻底删除票据和隐私箱解锁引导。`ImageEditorModal` 内 5 处错误提示仍使用 `Alert`，本轮未改。
- 备份进度显示：`AppOperationContext` 新增 `updateOperationProgress`，只把阶段与进度同步到遮罩。`runExclusive` 的加锁语义、`localTicketService.runExclusiveOperation` 和硬件返回拦截均未改动，备份与恢复期间其他功能仍然不可操作。
- 反馈渠道：`SUPPORT_EMAIL` 设为 `piaoju@foxzzz.site`，帮助页提交反馈改为打开预填好的邮件草稿，并移除 GitHub issue 回退入口。`FEEDBACK_WEB_URL` 预留给官网反馈页，当前为空；填写后提交入口自动切换为网页表单，并携带 `type` / `content` / `contact` 查询参数。没有采用在 App 内直连 SMTP 的做法：SMTP 凭据会随 APK 分发并可被提取。旧服务端 `/api/v1/feedback` 依赖 JWT 与 Supabase，属于历史云端兼容层，个人版不调用。
- 测试适配：票据上传、设置、`AppOperationContext` 三个测试套件改为按无障碍标签驱动共享组件，原有行为断言保留。
- 验证：客户端 TypeScript 0 错误、ESLint 0 错误、Jest 42 套件 / 340 用例全部通过。Expo Web 导出后在浏览器逐屏检查首页、设置、标签、合集、回收站、个人中心和新建票据页；Web 预览不能代表 Android 的阴影与层级表现，构建时未连接设备，真机安装验收仍待人工完成。Release 构建 `versionCode=15`、`versionName=1.0.14`、仅 `arm64-v8a`，v2/v3 签名有效，证书指纹与正式证书一致；APK 52,920,199 字节，SHA-256 `3cdcaab03f720e3405efbb84486edc6cce213b3ea28575bb0df6a9f2e7635acc`。README 中的真机截图仍为 1.0.13 拍摄。
- 已知：`BackupCryptoService` 与 `BackupStreamService` 两个测试套件在与其他重负载任务并发运行时会超时失败，单独运行和空闲时的全量运行均通过。

---

## 12. 性能审查

以下为性能专项审查确认的问题（P 系列），均附代码证据。核心结论：services 层防御性设计扎实；原索引/列表/缩略图性能债已修复，原生备份全量驻留已改为分块处理，剩余重点是 JS 线程加解密与随规模增长的元数据/兼容读取成本。

| # | 级别 | 问题 | 位置 |
|---|---|---|---|
| P1 | 高 | ~~缩略图体系缺失~~ **已修（公开票首图）**：创建 / 恢复 / 迁回公开均走 `ensurePublicThumbnail` | `LocalTicketService.ts` |
| P2 | 高 | ~~FlatList 嵌套 ScrollView~~ **已修**（自身滚动 + `item.id` key）；`TicketCard` memo 未抽，全项目 0 处 `React.memo` | `home/index.tsx`、`search/index.tsx` |
| P3 | 高 | ~~索引写放大~~ **已修**（缓存 + 防抖 + compact）；H10 写路径 / 切后台强制 flush 已闭合丢写窗口 | `LocalTicketService.ts` |
| P4 | 高 | ~~原生备份导出/恢复全量驻留内存~~ **已修**：256 KiB 分块文件读写、STORE ZIP、`TKB3` 分块认证加密、原生文件上传与逐图提取；旧读取/元数据/CPU 成本见 11.14 | `BackupStreamService.ts`、`NativeBackupFileAdapter.ts`、`backup/index.tsx` |
| P5 | 高（复核降级） | 原判"启动链重复全库扫描、冷启动翻倍"经复核不成立：`setOwnerId` 在同 owner 且 `baseDir` 已对齐时短路，挡住二次 `initialize`。自愈扫描 recover/cleanup 已并行化；guest 根目录见 H16 | `AuthContext.tsx`、`UnifiedStorageService.ts`、`LocalTicketService.ts` `setOwnerId` |
| P6 | 高 | 主线程 AEAD + Base64 **结构性问题保留**；Keychain 密钥 **已会话缓存**；锁屏 / TTL / 切用户已清缓存（M13） | `PrivateStorageCryptoService.ts` |
| P7 | 中 | ~~每次 getTickets 重读元数据~~ **已修**（会话标记 `privateFlagRepairDone`）；换 owner 复位；写盘未完成不置位 | `LocalTicketService.ts` |
| P8 | 中 | ~~隐私箱全库读~~ **已修**（先按索引 `isPrivate` 过滤）；解锁后仍解密全尺寸原图 | `privacy-box/index.tsx:69-72` |
| P9 | 中 | ~~循环内重复 toLowerCase~~ **小写已提前**；标题未命中仍串行 `getTicket` | `LocalTicketService.ts:1763-1777` |
| P10 | 中 | ~~useTheme 每渲染重建~~ **已 useMemo + useCallback**；`AuthContext` 已收敛为本地设备资料（见 11.13） | `useTheme.tsx:63-102`、`AuthContext.tsx` |
| P11 | 中 | ~~OCR 超长整单丢弃~~ **已修**（截断到 100,000 字符） | `LocalOcrService.ts` |
| P12 | 低 | 部分修复：备份 PBKDF2 已改为异步 210,000 次并让出 UI；JS 侧 AEAD/Base64 仍在 Hermes 线程执行，多图 OCR 串行为控制原生位图内存的有意取舍 | `BackupCryptoService.ts`、`ticket-upload/index.tsx` |

**总体评价**：首页与保存路径的性能随数据量线性劣化，源头集中在 P1/P2/P3 三项叠加；私密票据详情与批量操作卡顿来自 P6。P4 已消除原生端图片/整包的重复驻留，但元数据规模与 JS 线程 CRC/AEAD 成本仍存在。优化主线为两条：减少重复 IO（索引内存缓存 + 批量合并写 + 缩略图落盘 + 文件分块），以及把 CPU 密集工作移出主线程（原生 crypto / worker）。

### 12.1 修复执行状态（2026-09-06 批次）

| # | 状态 | 说明 |
|---|---|---|
| P1 / P8 | 已修复 | 公开票据保存时生成 ≤400px JPEG 缩略图（`thumb_*.jpg`）落盘，索引与列表消费缩略图；隐私箱先按索引 `isPrivate` 过滤再读票据。私密票据维持密文原图 + 解锁解密链路（加密缩略图复杂度高，暂不生成） |
| P2 | 已修复 | home / search 两页 FlatList 改为自身滚动（头部与空态移入 `ListHeaderComponent` / `ListEmptyComponent`），key 改为 `item.id`；`TicketCard` 的 React.memo 抽取随 Q1 屏拆解执行 |
| P3 | 已修复 | 索引单例内存缓存 + 150ms 防抖合并写 + 串行写队列；全量写改紧凑 JSON。09-08 起写路径与切后台 / 切用户强制 flush（H10/H11） |
| P5 | 已复核 | 原判"重复全库扫描"不成立（见上表修正）；自愈扫描 recover / cleanup 已并行化 |
| P6 | 部分修复 | Keychain 密钥已会话内缓存；锁屏 / TTL / 切用户清缓存（M13）。Base64 双编解码 + 主线程同步 AEAD 的结构性问题保留，中期迁移原生 streaming crypto 或 worker |
| P7 | 已修复 | `isPrivate` 自愈加会话内完成标记，成功后置位不再重复读元数据；写盘失败保持未置位，下次查询自动重试 |
| P9 | 已修复 | 关键词小写提前计算，与 H4 锁定态私密过滤同批次完成 |
| P10 | 已修复 | `useTheme` value 已 `useMemo` + setter `useCallback`（全树最大消费面，消除下游 createStyles 级联重建）；`AuthContext` 已收敛为设备头像资料并移除认证死链（见 11.13） |
| P4 | 已修复（原生） | 256 KiB 分块 STORE ZIP + 认证加密 + 随机读取恢复 + 原生 WebDAV 文件任务；Web 保留旧路径，边界见 11.14 |
| P11 | 已修复 | 超长 OCR 文本截断到 100,000 字符，保留前缀 |
| P12 | 部分修复 | PBKDF2 已异步化并提升到 210,000 次；AEAD/Base64 仍在 JS 线程，保留后续 worker/原生化空间 |

## 13. 代码质量审查

质量专项统计（非测试文件）：类型逃逸 **27 处**（`as any` 17、`@ts-ignore` 6、非空断言 4）；**19 个** >80 行的超长函数，19 个屏级组件全部为 600+ 行单函数；`TODO/FIXME/HACK` 0 处；无 i18n 体系，19 个屏全部直写中文字符串。

| # | 级别 | 问题 | 位置 |
|---|---|---|---|
| Q1 | 高 | 千行屏组件：`BackupScreen` 单函数约 1281 行，直接编排加解密、JSZip、WebDAV、权限与 5 个 service 模块（加解密与文件操作泄漏进 UI 层）；`TicketUploadScreen` 约 1193 行；屏层直连 `expo-file-system/legacy` 绕过 service 层（3 处） | `backup/index.tsx:171,29-43`、`ticket-upload/index.tsx:132`、`profile/index.tsx:12` |
| Q2 | 高 | ~~日期解析与格式化分散~~ **部分已修**：日期显示/编辑/OCR/搜索统一使用严格本地解析，非法日期不再滚动；OCR 中文日期增强解析仍在 upload 屏内 | `utils/dateParser.ts`、`search/index.tsx`、`ticket-edit/index.tsx`、`ticket-upload/index.tsx` |
| Q3 | 高 | 错误处理三姿势混用：16 处 catch 仅 `console.error` 吞掉（加载类全静默）、117 处 Toast、14 处 Alert 并存；自定义 Error 类 0 个，错误判型靠 `error.message.includes('timeout')` 字符串匹配 | `ticket-upload/index.tsx:539` 及各屏 |
| Q4 | 高 | useEffect 内 setState 链做派生 state：每次输入触发"state → effect → 二次 setState"双跳重渲染 | `ticket-edit/index.tsx:286-288` |
| Q5 | 中 | 类型逃逸热点：`Screen.tsx` 键盘感知包装器靠 `(element as any).props/.type` 反射（5 处）；`PrivateStorageCryptoService.ts:64` `JSON.parse` 后直接信任为信封类型（对照 `PrivacyPasswordService.ts:36` 同场景有字段校验，双标）；`UserAiService.ts:165` LLM 响应裸 cast，`choices[0]` 缺失时静默产出空串 | `components/Screen.tsx:94,119,173,240-241` |
| Q6 | 中 | 重复实现：媒体权限请求块三处复制且判定写法漂移；HTTPS URL 校验两套、错误文案近似；16 个 `styles.ts` 从零复制 `container/header` 基础结构 | `profile/index.tsx:112-115`、`ticket-upload/index.tsx:271-275,324-328`、`UserAiService.ts:36-45`、`WebDavBackupService.ts:19-28` |
| Q7 | 中 | ~~凭据键名分散硬编码~~ **已修**：LLM/WebDAV 消费方统一走端点绑定凭据接口，密钥不进入普通设置 | `UserAiService.ts`、`WebDavBackupService.ts`、`settings/index.tsx`、`SecureCredentialStore.ts` |
| Q8 | 中 | i18n 缺位：全部 UI 文案直写中文（backup 屏 1855 个中文字符、ticket-upload 1410），无统一出口常量，后续国际化需全量改造 | 全部 screens |
| Q9 | 中 | 硬编码：`#FFFFFF` 直写 23 处未走 theme 色板；魔法数字散布屏层（图片 15/20MB 双档、`extraHeight: 100`、`setTimeout 1000`）；对照 services 层常量化标准明显更好 | `home/index.tsx` 等、`ticket-upload/index.tsx:293,302` |
| Q10 | 中 | 数组索引作 key：图片列表（存在删除/重排）等 4 处，复用定位失真 | `ticket-upload/index.tsx:815,1053,1078`、`ticket-detail/index.tsx:566` |
| Q11 | 低 | ~~`useThemeHook` 零引用导出~~ **已删**；`clearTimeout_` 下划线命名与 `console.log('invalid utcDateStr:')` 残留仍在 | `ticket-upload/index.tsx:426`、`utils/index.ts:44` |
| Q12 | 低 | 模块边界：深路径与 barrel import 并存（4 屏深路径、10 处 barrel）；settings 屏直持 `SecureCredentialStore` 原语，与 `UserAiService` 分居两端共享键名 | `backup/index.tsx:30` 等、`settings/index.tsx:13` |

**总体评价**：services 层（backup/security/ai）是项目质量高地——限值常量化、输入校验完整、响应解析逐字段收窄；质量债集中在 screens 层，千行单函数组件直接催生了 Q2/Q3/Q6/Q10 的规模。一致性是最大短板：错误处理三姿势、日期格式化五套、URL 校验两套、Alert/Toast 双轨，均属"多人多次各自解决同一问题"的典型痕迹。类型健康度可控——27 处逃逸约半数集中在 `Screen.tsx` 反射包装器与 legacy FileSystem 边界，属可收口的局部问题。优先路径：抽 `useBackupExport`/`useOcrRecognize` 等 hook 拆解千行屏 → 统一 `toastError` 与 Error 判型 → 建立日期/权限/样式三个共享工具模块，即可消除本表约七成条目。

## 14. 已知限制

| 限制 | 说明 |
|---|---|
| Web 预览受限 | Web 无持久化图片仓库，仅预览；ML Kit OCR 不适用于 Web |
| iOS 未验收 | iOS 原生构建与 iOS OCR 未纳入发布门禁 |
| 单机单用户 | 本地仓库按 ownerId 分目录，但个人版无多用户切换入口，多用户逻辑为历史遗留 |
| 搜索覆盖有限 | 服务层锁定态过滤私密票；解锁后搜索页与首页均可命中。无倒排/模糊匹配 |
| 无图表统计 | `react-native-chart-kit` 已装但未使用 |
| 无自动化发布 | versionCode 手动递增；CI 仅验证 Release 打包流程，不生成或推送正式发布包 |
| 备份跨版本 | 旧 App 不能读取原生端新生成的 `TKB3` 备份；新 App 保留旧备份读取。Web 仍为旧导出格式 |
| 备份 CPU / 元数据 | CRC、PBKDF2 与 AEAD 仍在 JS 线程；元数据 JSON 和 central directory 随票数增长，P4 不等于恒定内存 |

---

## 15. GitHub 发布前必办事项

> 优先级最高。下列问题会影响公开仓库的安全性，务必逐项处理后再推送。

> **执行状态（2026-09-08）**：历史重写与工作区脱敏**已完成**——`git log --all -- server/.env` 为空；磁盘 `server/.env` 为 `xx` 占位且已 ignore；作者为 `TicketKeeper <ticketkeeper@users.noreply.github.com>`。`.gitignore` 已含无斜杠 `node_modules`、`*.swp`、`client/package-lock.json`、`.monkeycode/`。**剩余仅用户可执行：线上凭据轮换**（脱敏 ≠ 作废）。`debug.keystore` 仍被跟踪（Expo 标准公开调试密钥，有意保留）。

### 15.1 凭据泄露（必须处理）

仓库历史中 `server/.env` **曾**被提交过真实凭据。**当前 git 历史已重建，明文凭据已从全部提交中清除**；工作区 `server/.env` 为占位符。

处理步骤：

1. **立即轮换所有已泄露的凭据**（阿里云 AK/SK、SMTP 密码、数据库密码、涉及的服务账号）。**此项仍待用户在服务商处执行。**
2. ~~重写 git 历史~~ **已完成**（现 2 提交，历史中无 `server/.env`）。
3. ~~重建单提交~~ **已完成**（后续修复分批提交）。

### 15.2 文件纳入控制（必须处理）

| 项 | 现状 | 建议 |
|---|---|---|
| `server/.env` | 历史已清；工作区为 `xx` 占位且已 ignore | 剩余：线上轮换旧值 |
| `client/node_modules` | 根 `.gitignore` 已有无斜杠 `node_modules` | 完成 |
| `client/dist/` | 已被根 `.gitignore` 的 `dist/` 规则覆盖 | 无需处理 |
| `client/android/keystore/` | 已被 `client/android/.gitignore` 与根 .gitignore 双保险忽略 | 保留 |
| vim swap | 不再被跟踪 | 完成 |
| `.monkeycode/` | 未跟踪（内部文档目录） | 按需决定是否公开 |
| `publish/` | 已跟踪 | 完成 |
| `client/android/` | 已跟踪（含 `debug.keystore`） | 完成；生产签名仍排除 |
| `client/package-lock.json` | 与 pnpm 并存，已 ignore | 统一包管理器后删除其一 |

### 15.3 发布内容核对

- `README.md` 已按新方向修订完成；`DEVELOPMENT.md` 已重写为开发说明（均随本报告同步更新）。
- `USER_GUIDE.md` 已于 2026-09-02 重写为本地优先版本（原文档描述已移除的云端功能），纳入发布文档。
- `DEPLOY.md` 开头已标注「仅适用于历史云端兼容模式」适用范围声明。
- `.npmrc`（npmmirror 固定镜像）与 `patches/expo@54.0.33.patch`（扣子平台遗留）发布前需决定去留，见 11.3。
- 仓库含 `client/android/app/debug.keystore`（Expo 标准公开调试密钥，有意保留）；不含生产 `.jks` / `.pem`。

---

## 16. 后续迭代路线建议

### 16.1 第一优先级（发布前）

1. 处理[第 15 节](#15-github-发布前必办事项)全部事项（凭据历史清理为最高优先）。
2. ~~修复 H1–H13、M1–M5/M7–M15、L16、P11、11.8 隐私/丢数高优~~（09-06 / 09-08 / 09-11 / 11-27）。L17 与 P4 已落地；下一优先：P6 主线程 AEAD。
3. 继续清理其余无引用工具与旧组件，保留路由和备份兼容边界。
4. 用 `depcheck` 复核并裁剪未用依赖。

### 16.2 第二优先级（性能，短期收益最大）

> P1 / P2 / P3 / P4（原生）/ P5 / P6（密钥缓存部分）/ P7 / P9 / P10 / P11 已完成，见 12.1；P6 的原生 streaming crypto / worker 迁移与 P12 保留。锁屏 / TTL / 切用户已清密钥缓存（M13）。

### 16.3 第三优先级（工程化与一致性）

1. ~~**千行屏拆解（Q1/Q4）**~~：已完成——`screens/backup` 983→315、`screens/ticket-upload` 890→545、`ticketCrudOperations` 739→497、`BackupStreamService` 1082→860，均先补测试再拆分，行为零变化。
2. **统一工具模块（Q2/Q6/Q7）**：日期格式化收敛到 `utils/dateParser`（补测试）；权限请求抽 `useMediaPermission`；URL 校验共享；凭据键名常量化。
3. **错误处理规范（Q3/Q5）**：定义 `AppError(code, userMessage)` 基类替代字符串判型；加载失败必须 Toast 降级、消灭纯 console 吞错；`JSON.parse` 后统一走结构校验。
4. **M 系列残留**：M6 类型逃逸与 L17 死代码链已清理。M1–M15 已落地。
5. 依赖管理与 CI（同原路线）：统一包管理器、根 `tsconfig.json` 补全、GitHub Actions（tsc + jest + eslint + `export:web` + `assembleRelease`）。

### 16.4 第四优先级（产品与远期）

1. **产品体验**：批量移动/打标签落地（替代「敬请期待」）、主题切换页接入导航或移除、图片编辑器批量矫正。
2. **结构化提取**：基于 OCR 文本识别金额/日期/商家预填表单；统计看板（激活 `react-native-chart-kit`）。
3. **i18n 基础（Q8）**：至少先把 Toast/Alert 文案收敛为常量出口，为国际化留唯一改点。
4. ~~**备份流式化（P4）**~~：原生导出/上传/恢复已落地，见 11.14；后续观察真机大文件耗时、低存储与中断恢复。
5. **远期**：iOS 原生适配、WebDAV 双向同步（含冲突策略）、Web IndexedDB 持久化。搜索已改为「文本持久化 + SQL 预筛」（2026-12-26），票据量超 5 万且 LIKE 扫描超过 200 ms 时再评估 FTS5（trigram + ≤2 字回退 LIKE）。

---

*本报告由仓库全量审查 + 验证基线实测生成；与代码不一致的既有文档已在本报告中标出。*
