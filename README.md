# 票夹管家（TicketKeeper）

> 版本：1.0.11

一款**本地优先**的个人票据收藏 App：拍照存档、OCR 识别、智能分类、查找回忆、加密备份。所有业务数据保存在设备本地，不依赖账号与自有云端服务。

**English:** TicketKeeper is a local-first Android receipt and ticket manager with on-device OCR, tags, collections, search, trash recovery, encrypted backups, and A4 PDF export/sharing. One APK supports Simplified Chinese, Traditional Chinese, and English. Business data stays on the device by default; no account or project cloud service is required.

- 当前版本已验证目标：Android Release APK（`com.ticketkeeper.app`）
- Web 导出用于页面预览，iOS 原生适配未纳入当前验收范围

## 功能特性

- **拍照存档**：相机拍摄或相册选择票据图片（多图，附图像编辑：裁剪 / 旋转 / 透视矫正 / 增强强度调节）
- **OCR 识别**：Android 设备端 Google ML Kit 中文 + 拉丁文离线识别
- **智能整理**：可选接入用户自配的 OpenAI 兼容 LLM，发送前确认、结果预览后应用
- **标签 / 合集**：本地标签与合集管理、标签合并、自动去空白去重
- **快速查找**：标题 / 正文 / 标签 / 合集关键词检索
- **隐私保护**：私密票据文件级 AES-256-GCM 加密，隐私箱解锁会话，后台自动上锁
- **回收站**：软删除、恢复、30 天过期自动清理
- **加密备份**：加密导出 / 恢复，可上传至用户自配 WebDAV
- **主题换肤**：浅色 / 深色 / 跟随系统
- **多语言**：同一安装包内切换简体中文、繁体中文和 English

备份/恢复通过统一的全局独占锁串行化：操作执行期间禁止操作 App 其他功能，并暂停票据及标签/合集等写操作，避免恢复流程与其他写入互相干扰；操作结束后自动解锁并恢复后续写入。

## 技术栈

- Expo 54 + React Native 0.81 + React 19 + TypeScript
- Expo Router（文件路由）、React Native Reanimated
- 本地数据：expo-file-system（legacy）+ JSON 索引 + expo-secure-store
- SQLite 影子索引：JSON 持久化成功后以事务方式同步到 per-owner SQLite；SQLite 故障时自动降级，不影响 JSON 主存储与备份格式
- 加密：@noble/ciphers、@noble/hashes（纯 JS）
- 设备端 AI：Google ML Kit（仅 Android）

## 快速开始

```bash
# 安装依赖（根目录，pnpm monorepo）
pnpm install --frozen-lockfile

# 启动开发（iOS / Android，根目录别名 pnpm dev）
pnpm dev

# Web 预览
pnpm --dir client start:web
```

## 验证

```bash
pnpm --dir client typecheck      # 类型检查
pnpm --dir client test -- --runInBand # 单元测试
pnpm --dir client lint           # 代码规范
pnpm --dir client export:web     # Web 导出验证（产物 client/dist/）
pnpm --dir server typecheck      # 兼容服务端类型检查
pnpm --dir server build          # 兼容服务端构建
pnpm --dir server test           # 服务端测试（含发布布局）
```

GitHub Actions（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）在 push / PR 上执行上述检查，并额外验证 Android Release 签名打包与 `server/Dockerfile` 镜像构建。

## Android 发布构建

```bash
pnpm --dir client prepare-native-ocr
cd client/android
NODE_ENV=production ./gradlew :app:assembleRelease
```

正式签名属性必须通过 `~/.gradle/gradle.properties` 或命令行注入：

- `android.releaseKeystoreFile`
- `android.releaseKeystoreStorePassword`
- `android.releaseKeystoreKeyAlias`
- `android.releaseKeystoreKeyPassword`

keystore 文件本身也应置于已 gitignore 的 `client/android/keystore/`。相对路径以 `client/android/` 为基准，例如 `android.releaseKeystoreFile=keystore/ticketkeeper-release.keystore`。缺少任一属性或文件时，Release 构建会直接失败，不会回退 debug 签名。构建还会校验证书 SHA-256 指纹；正式构建默认只接受既有的 `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`，Android CI 使用一次性证书时通过 `android.releaseCertificateSha256` 显式覆盖，仅验证打包流程，不产出可发布安装包。

产物：`client/android/app/build/outputs/apk/release/app-release.apk`（当前 `versionCode=13`，`versionName=1.0.12`）。

依赖安装不会自动修改 manifest；原生 Android 构建前需显式执行 `pnpm --dir client prepare-native-ocr` 应用 `rn-mlkit-ocr` 补丁。

## 文档

| 文档 | 内容 |
|---|---|
| [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md) | 完整开发报告：架构、功能清单、代码审查发现、迭代路线 |
| [DEVELOPMENT.md](./DEVELOPMENT.md) | 开发说明：环境搭建、验证命令、Android 发布流程、开发规范 |
| [USER_GUIDE.md](./USER_GUIDE.md) | 用户使用指南 |
| [1.0.10 Release Notes](./release-assets/v1.0.10/RELEASE_NOTES.md) | 中英文版本说明 / Bilingual release notes |
| [DEPLOY.md](./DEPLOY.md) | 历史云端兼容层 Docker 部署指南（个人版不依赖） |

## 历史云端兼容层

`server/`、`docker-compose.yml`、`nginx/`、`init-db/` 保留自早期云端架构，作为可选兼容代码。个人版 App 的开发、构建、运行不依赖这些组件。服务端通过 `SYNC_MODE` 控制：默认 `local` 仅暴露健康检查；`cloud` 才启用数据库、对象存储与业务路由。

## 安全说明

- 业务数据存设备本地；WebDAV、LLM 均为用户显式配置的外部服务，OCR 使用设备端离线识别
- 私密票据与备份包均经认证加密，密钥/密码存系统安全存储
- 外部请求发送前均有用户确认

## 许可证

MIT
