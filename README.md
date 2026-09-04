# 票夹管家（TicketKeeper）

> 版本：1.0.1

一款**本地优先**的个人票据收藏 App：拍照存档、OCR 识别、智能分类、查找回忆、加密备份。所有业务数据保存在设备本地，不依赖账号与自有云端服务。

- 当前版本已验证目标：Android Release APK（`com.ticketkeeper.app`）
- Web 导出用于页面预览，iOS 原生适配未纳入当前验收范围

## 功能特性

- **拍照存档**：相机拍摄或相册选择票据图片（多图，附图像编辑：裁剪 / 旋转 / 透视矫正 / 增强强度调节）
- **OCR 识别**：Android 设备端 Google ML Kit 中文 + 拉丁文离线识别，支持用户自配 HTTPS OCR 回退
- **智能整理**：可选接入用户自配的 OpenAI 兼容 LLM，发送前确认、结果预览后应用
- **标签 / 合集**：本地标签与合集管理、标签合并、自动去空白去重
- **快速查找**：标题 / 正文 / 标签 / 合集关键词检索
- **隐私保护**：私密票据文件级 AES-256-GCM 加密，隐私箱解锁会话，后台自动上锁
- **回收站**：软删除、恢复、30 天过期自动清理
- **加密备份**：加密导出 / 恢复，可上传至用户自配 WebDAV
- **主题换肤**：浅色 / 深色 / 跟随系统

## 技术栈

- Expo 54 + React Native 0.81 + React 19 + TypeScript
- Expo Router（文件路由）、React Native Reanimated
- 本地数据：expo-file-system（legacy）+ JSON 索引 + expo-secure-store
- 加密：@noble/ciphers、@noble/hashes（纯 JS）
- 设备端 AI：Google ML Kit（仅 Android）

## 快速开始

```bash
# 安装依赖（根目录，pnpm monorepo）
pnpm install

# 启动开发（iOS / Android，根目录别名 pnpm dev）
pnpm dev

# Web 预览
pnpm --dir client start:web
```

## 验证

```bash
cd client
npx tsc --noEmit        # 类型检查
npm test -- --runInBand # 单元测试
npm run lint            # 代码规范
npm run export:web      # Web 导出验证（产物 client/dist/）
```

## Android 发布构建

```bash
cd client/android
NODE_ENV=production ./gradlew :app:assembleRelease
```

产物：`client/android/app/build/outputs/apk/release/app-release.apk`
（正式签名 keystore 在 `client/android/keystore/`，已 gitignore，缺失时回退 debug 签名。）

## 文档

| 文档 | 内容 |
|---|---|
| [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md) | 完整开发报告：架构、功能清单、代码审查发现、迭代路线 |
| [DEVELOPMENT.md](./DEVELOPMENT.md) | 开发说明：环境搭建、验证命令、Android 发布流程、开发规范 |
| [USER_GUIDE.md](./USER_GUIDE.md) | 用户使用指南 |
| [DEPLOY.md](./DEPLOY.md) | 历史云端兼容层 Docker 部署指南（个人版不依赖） |

## 历史云端兼容层

`server/`、`docker-compose.yml`、`nginx/`、`init-db/` 保留自早期云端架构，作为可选兼容代码。个人版 App 的开发、构建、运行不依赖这些组件。服务端通过 `SYNC_MODE` 控制：默认 `local` 仅暴露健康检查；`cloud` 才启用数据库、对象存储与业务路由。

## 安全说明

- 业务数据存设备本地；WebDAV、OCR、LLM 均为用户显式配置的外部服务
- 私密票据与备份包均经认证加密，密钥/密码存系统安全存储
- 外部请求发送前均有用户确认

## 许可证

MIT
