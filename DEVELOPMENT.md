# 票夹管家 - 开发说明

> 版本：1.0.11
> 更新：2026-11-28（L17 云端遗留清理、P4 原生流式备份与最终复盘修复）

本文档面向接续开发的开发者，说明如何搭建环境、运行、验证、构建与发布。项目整体报告见 [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md)。

## 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Node.js | 20.19+（推荐 20 LTS） | 运行时 |
| pnpm | 9（锁定为 9.0.0） | monorepo 包管理器 |
| Expo CLI | SDK 54 | 移动端开发 |
| JDK 17 | Android 构建 | 仅发布 APK 时需要 |
| Android SDK | 含 platform-tools | 仅 Android 构建/真机验收时需要 |

个人版 App 不需要 PostgreSQL、Docker、对象存储。`server/`、`docker-compose.yml`、`nginx/`、`init-db/` 属于历史云端兼容层，默认不构建、不运行、不部署。

## 快速开始

```bash
# 1. 安装工作区依赖（根目录）
pnpm install --frozen-lockfile

# 2. 启动开发（Expo 原生 Metro，面向 iOS/Android）
pnpm dev                 # 等价 pnpm --dir client start

# 3. 或启动 Web 预览
pnpm --dir client start:web
```

> 项目使用 pnpm workspace 隔离依赖。Expo SDK 54 自动识别 monorepo workspace root，并由 `client/metro.config.js` 保留 OCR 模块的定向 React Native 解析；不要手动覆盖 `watchFolders` / `nodeModulesPaths` 或设置 `EXPO_NO_METRO_WORKSPACE_ROOT=1`，否则会破坏 pnpm 依赖解析。

## 常用命令

```bash
# 类型检查（提交前必跑）
pnpm --dir client typecheck

# 单元测试（提交前必跑）
pnpm --dir client test -- --runInBand

# Lint（提交前必跑）
cd client && npm run lint

# Web 导出验证（产物在 client/dist/）
cd client && npm run export:web

# 代码风格自查
git diff --check
```

> Android 真机离线验收清单见 `.monkeycode/docs/ANDROID_OFFLINE_ACCEPTANCE.md`（覆盖本地闭环、备份恢复、隐私箱等场景）。

## 目录导航

```
client/
  app/                 Expo Router 路由（薄壳，页面在 screens/）
  screens/             页面实现 + 各自 styles.ts
  components/          Screen / AppHeader / ImageEditor / ThemedText 等
  contexts/            AuthContext（登录桩，已废弃）
  hooks/               useTheme / useSafeRouter
  services/
    local-storage/     数据核心：LocalTicketService / UnifiedStorageService / types
    backup/            加密备份 / WebDAV / 恢复校验
    security/          私密加密 / 隐私密码 / 会话 / 凭据
    ai/                本地 OCR / 用户 LLM / 标签推荐
    image/             Android 原生透视矫正封装
  plugins/             withAndroidMlKitOcr.js（Expo config plugin）
  scripts/             patch-rn-mlkit-ocr.cjs（显式执行，不在安装时变更 manifest）
  android/             prebuild 原生工程 + ML Kit OCR 模块
server/                历史云端兼容层（个人版不使用）
eslint-plugins/        本地 ESLint 插件
publish/               应用商店上架法律页
```

## 数据流速览

```
页面 → UnifiedStorageService（门面） → LocalTicketService（本地仓库） → 设备文件
JSON 索引为权威主存储；成功落盘后事务同步至 per-owner SQLite 影子索引，失败自动降级
设置与凭据：settings.json（非敏感） + expo-secure-store（密码/Key）
外部能力：本地 ML Kit OCR（Android 离线）；LLM 用户自配；备份用户自配 WebDAV。备份/恢复期间全局写操作锁定，流程结束后自动解除
```

## 开发规范

1. **本地优先**：新功能一律走 `LocalTicketService` / `UnifiedStorageService` 本地路径，禁止引入项目 API 调用。
2. **设置规范化**：写入设置前调用 `normalizeLocalSettings`，保持 `storageMode='local-only'`。
3. **标签规范化**：写标签前调用 `normalizeTagNames`（去空白、空值、重复）。
4. **凭据隔离**：WebDAV 密码、LLM API Key、隐私密码、私密密钥一律走 `SecureCredentialStore`，日志与普通设置不得出现。
5. **确认式外发**：OCR/LLM/WebDAV 发送前必须有用户确认；LLM 整理结果先预览后应用。
6. **组件规范**：页面用 `Screen` 包裹，代码风格遵循 Airbnb + 项目 ESLint flat config（含本地插件）。
7. **提交门禁**：改动后必须过 `tsc --noEmit`、`npm test`、`npm run lint`、`git diff --check`。
8. **Android 变更**：改 `app.config.ts` 图标/权限后需 `npx expo prebuild -p android` 再构建（详见下文）。

## Android 发布构建

### 首次 / 改动原生配置后

```bash
cd client
CI=1 npx expo prebuild -p android --no-install
```

> 注意：Expo 54 的 `@expo/image-utils` sharp 可用性检测有 bug，首次 prebuild 图标前需先修复该处（详见 `.monkeycode/MEMORY.md`）。改动图标后原生资源（mipmap/drawable）由 prebuild 重新生成，仅改 `app.config.ts` 不会自动生效。

### Release 构建

```bash
pnpm --dir client prepare-native-ocr
cd client/android
NODE_ENV=production \
JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
ANDROID_HOME=/usr/lib/android-sdk \
./gradlew :app:assembleRelease --no-daemon --max-workers=1
```

产物：`client/android/app/build/outputs/apk/release/app-release.apk`

### 签名

- 正式 keystore：`client/android/keystore/ticketkeeper-release.keystore`（alias `ticketkeeper`），密码在同目录 `credentials.txt`（该目录已 gitignore，**严禁入库**）。
- 相对路径以 `client/android/` 为基准，例如 `android.releaseKeystoreFile=keystore/ticketkeeper-release.keystore`。
- `android.releaseKeystoreFile`、`android.releaseKeystoreStorePassword`、`android.releaseKeystoreKeyAlias`、`android.releaseKeystoreKeyPassword` 必须全部经 `~/.gradle/gradle.properties` 或命令行注入；缺失配置或 keystore 文件时 `assembleRelease` 失败，不再回退 debug 签名。
- 构建会校验证书 SHA-256 指纹。正式发布默认期望 `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`；CI 一次性证书通过 `android.releaseCertificateSha256` 显式覆盖。
- 商店首发后 keystore 不可更换，请妥善保管。

### 权限治理

源 Manifest 显式移除相册选择器不需要的 `READ_EXTERNAL_STORAGE`，并继续移除录音、悬浮窗、生物识别等不需要的权限；`CAMERA`、`INTERNET`、定位与 `VIBRATE` 按现有功能保留。敏感权限通过 `app.config.ts` 的 `blockedPermissions` + Manifest `tools:node="remove"` 双保险移除。新增第三方库后请复核 Manifest merge 结果。

> 提示：`app.config.ts` 的 `blockedPermissions` 与 `AndroidManifest.xml` 均已去掉 `ACCESS_FINE_LOCATION` 的 `tools:node="remove"`（H3）。

## 测试

Jest（preset `jest-expo`）。当前基线：21 套件 / 181 用例。关键覆盖：

- 旧加密备份 v1/v2 与参数绑定、TKB3 流式加解密/ZIP 边界、WebDAV 原生文件任务、恢复限额
- 本地存储门面（只走本地、不触发网络）、启动自愈链、独占写队列、设置规范化、标签规范化
- SQLite 影子索引批量替换、事务回滚、私密占位、per-owner 隔离及故障降级
- LLM 配置/清洗/超时、本地 OCR 编排、标签推荐
- 私密文件加解密、隐私会话、隐私密码失败锁定与旧版本迁移、凭据端点绑定
- 备份/恢复全局操作锁、Android 返回键拦截、日期严格解析

已知盲区（建议补测）：原生模块封装、真机/低存储空间故障注入、WebDAV 与 LLM 外部服务集成。

## 已知问题速览

详见 `DEVELOPMENT_REPORT.md` 第 11–13 节。H 系列、M1–M15、L16/L17/L18、P4（原生）、P11 与 11.8/11.9 加固已落地。仍开放：

- P6 主线程 AEAD + Base64；CRC/PBKDF2/AEAD 仍占 JS 线程
- 旧备份读取、私密单图加密和票据元数据仍有整文件/随规模增长成本
- 原生 FileHandle 与大备份仍需真机、低存储和中断场景验收
- 跨版本注意：旧 App 不能读取原生端新生成的 `TKB3` 备份，新 App 可读新旧备份

## 历史云端兼容层维护提示

仅当需要维护 `server/` 时阅读：

- 开发：`cd server && pnpm dev`（默认 local 模式，仅 health/config-status 两个路由）。
- 云端模式：`SYNC_MODE=cloud`，需配置 PostgreSQL + S3 + 讯飞凭据。
- 数据库迁移：容器工作目录为 `/app`，启动时自动运行 `/app/scripts/run-migrations.cjs`，并读取 `/app/init-db/01-init.sql`。
- CI：`.github/workflows/ci.yml` 覆盖 frozen install、客户端 typecheck/test/lint、服务端 typecheck/build/test、Android Release assemble 和服务端 Docker build。
- 已知待修项：验证码内存态、JWT 默认密钥兜底、`ws`/`opencv.js`/`dayjs` 冗余依赖、`.coze` entrypoint 指向不存在的 `server.js` 等（见报告 11.3 与 9 节）。

## 相关文档

| 文档 | 内容 |
|---|---|
| [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md) | 完整开发报告（架构/功能/审查/路线） |
| [README.md](./README.md) | 项目简介与快速开始 |
| [DEPLOY.md](./DEPLOY.md) | 云端兼容层 Docker 部署指南 |
| [USER_GUIDE.md](./USER_GUIDE.md) | 用户使用指南 |
| `.monkeycode/docs/` | 内部架构/接口/开发者指南与历史 specs |
