# 票夹管家（TicketKeeper）

[简体中文](./README.md) | [English](./README.en.md)

<p align="center">
  <img src="./release-assets/v1.0.14/app-icon.png" alt="票夹管家应用图标" width="96" height="96" />
</p>

> 版本：1.0.17（`versionCode 18`）
> 应用标识：`site.foxzzz.piaoju`
> 当前验收目标：Android 7.0（API 24）及以上、`arm64-v8a` Release APK
> 仓库：源仓库为 [CNB](https://cnb.cool/foxzzz.site/piaojuguanjia)，GitHub 为其自动同步镜像；提交、分支与 PR 请走 CNB

票夹管家是一款**本地优先**的个人票据收藏与管理应用。你可以拍照或从相册导入票据，在设备端完成图片整理、OCR 识别、标签与合集管理、全文搜索、回收站恢复、加密备份和 A4 PDF 导出。业务数据默认保存在设备本地，不依赖账号、项目自有云端服务或强制会员体系。

同一安装包内置简体中文、繁体中文和英文，可根据系统语言自动切换，不需要分别安装不同语言包。

- **Android**：当前主要交付与回归验收平台，正式签名 APK 已在 1.0.17 Release 中提供。
- **Web**：`expo export --platform web` 用于页面预览与构建检查；本地图片仓库等能力不完整，不作为个人数据主存储。
- **iOS**：代码保留 Expo 配置，但未纳入 1.0.17 的正式验收范围。
- **端侧大模型**：产品不内置端侧文本大模型或端侧多模态大模型；本地图片文字识别使用设备端 OCR 能力，云端多模态由用户自行配置并逐次确认。

## 应用截图

以下均为 Android 真机界面截图（当前为简体中文界面；同一安装包内置繁体中文与英文，可跟随系统语言切换）。这些截图拍摄于 1.0.13，1.0.14 的界面视觉升级（统一强调色、卡片与空态）尚未补拍真机图。

<p align="center">
  <img src="./release-assets/v1.0.13/screenshots/banner.png" alt="票夹管家 TicketKeeper 概览" width="100%" />
</p>

| 首页 · 票据列表 | 票据详情 · AI 摘要 | 新建票据 |
| --- | --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/01-home-list.png" alt="首页票据列表" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/02-ticket-detail.png" alt="票据详情与 AI 摘要" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/03-new-ticket.png" alt="新建票据" width="240" /> |

| 票据边框校正 | 标签管理 | 合集管理 |
| --- | --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/04-edge-correction.png" alt="票据边框校正" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/05-tags.png" alt="标签管理" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/06-collections.png" alt="合集管理" width="240" /> |

| 搜索 · 全文检索 | 设置 · 主题与语言 |
| --- | --- |
| <img src="./release-assets/v1.0.13/screenshots/07-search.png" alt="全文搜索" width="240" /> | <img src="./release-assets/v1.0.13/screenshots/09-settings.png" alt="设置页的主题与语言" width="240" /> |

## 目录

1. [应用截图](#应用截图)
2. [核心功能](#核心功能)
3. [识别能力与数据边界](#识别能力与数据边界)
4. [云端多模态识别流程](#云端多模态识别流程)
5. [技术栈与架构](#技术栈与架构)
6. [环境要求](#环境要求)
7. [本地开发](#本地开发)
8. [验证与持续集成](#验证与持续集成)
9. [Android 发布构建](#android-发布构建)
10. [1.0.14 发布产物](#1014-发布产物)
11. [目录结构](#目录结构)
12. [隐私与安全设计](#隐私与安全设计)
13. [常见问题](#常见问题)
14. [文档索引](#文档索引)
15. [历史云端兼容层](#历史云端兼容层)
16. [许可证](#许可证)

## 核心功能

### 票据采集与图片整理

- 支持相机拍摄或从系统相册选择图片。
- 单张票据可关联多张图片，多模态识别每次处理 1 至 9 张属于同一票据的图片。
- 提供裁剪、旋转、透视矫正和画面增强；增强强度可调节，并保留原图对比能力。
- 图片与票据保存在设备本地，删除和恢复遵循票据生命周期。

### OCR 与智能整理

- Android 设备端使用 Google ML Kit 进行中文与拉丁文离线 OCR，不依赖项目云端。
- 支持用户自配 OpenAI 兼容文字 LLM，对 OCR 文本和表单内容进行标题、摘要、标签等整理。
- 支持可选云端多模态识别。启用后，兼容图片输入的模型可直接读取票据图片；主识别流程不再先运行本地 OCR。
- 智能整理结果先写入表单或建议区域，用户可以继续修改；已有字段不会被云端结果无提示覆盖。

### 标签、合集与搜索

- 标签支持新建、重命名、删除、合并与多选应用。
- 合集用于组织同主题票据；删除合集不会删除其中的票据。
- 写入库前会规范化标签名称，自动去除空白项、首尾空格和重复项。
- 搜索覆盖标题、简介、备注、OCR 文本、标签和合集名称。
- SQLite 影子索引用于加速已持久化数据的查询；JSON 仍是权威主存储，索引故障时自动降级。

### 隐私箱

- 私密票据使用文件级 AES-256-GCM 认证加密。
- 隐私密码及派生密钥保存在系统安全存储中，不写入普通设置文件或备份明文。
- 解锁会话具有超时机制，应用进入后台时会自动锁定并清理已解密缓存。
- 私密票据默认不出现在首页、搜索和常规批量列表中。
- 公开票据转私密失败时，明文索引会立即遮蔽；应用启动时还会修复标记冲突并清理遗留明文缓存。
- 隐私箱密码无法通过项目服务端重置；忘记密码后，本机加密私密票据无法恢复。

### 回收站、备份与 PDF

- 删除采用软删除，票据在回收站保留 30 天后自动清理，也可以提前恢复或永久删除。
- 支持选择范围导出 `.ticketbackup` 加密备份包，并通过用户自配 WebDAV 上传。
- 备份导出、读取备份包、恢复写入和 WebDAV 上传使用统一的全局独占锁；操作期间禁止使用 App 其他功能，防止恢复流程与其他写入互相干扰。
- 恢复过程使用结算日志、限额校验与精确回滚，避免半完成状态污染既有数据。
- 支持 A4 PDF 导出，可选择图片、基本信息、OCR 文本、摘要和备注；提供智能排版、证件正反面布局和页边距设置。
- 导出的 PDF 本身不加密，分享前需要确认接收应用和票据可见性。

## 识别能力与数据边界

| 能力 | 默认状态 | 是否上传数据 | 上传或处理内容 | 关键限制 |
|---|---|---|---|---|
| 设备端本地 OCR | Android 可用 | 否 | 图片仅在设备内处理 | 长边超过 1600 像素时先缩放；结果可人工修改 |
| 云端多模态识别 | 关闭 | 仅在用户启用并逐次确认后 | 同一票据的图片和已有表单文字 | 需要支持图片输入的云端模型；私密票据禁用 |
| 文字 LLM 整理 | 需用户配置并启用 | 确认后发送到自配接口 | OCR 文本与表单文字 | 不发送票据图片；私密票据禁用 |
| WebDAV 备份 | 需用户配置 | 确认后上传加密备份包 | 票据、图片、元数据及校验信息 | 备份密码不出现在上传数据中；遗失后无法解密 |
| A4 PDF 导出 | 本地生成 | 不因导出自动上传 | 用户选择的票据内容 | PDF 为未加密文件，分享目标由用户决定 |

云端多模态与文字 LLM 是两个独立授权。启用云端多模态需要配置**支持图片输入的云端多模态大模型**；仅有文本模型时，服务可能返回 `400`、`404` 或 `422`，应用会给出模型兼容性提示。

应用不会把票据图片作为后台同步内容自动发送，也不会为了识别而收集到项目自有服务端。所有外部服务地址、模型名称和凭据均由用户自行配置；实际数据处理、留存时间和费用以所选服务商政策为准。

## 云端多模态识别流程

1. 在票据添加或编辑页选择 1 至 9 张图片。
2. 设置中的 LLM 服务必须同时启用 `LLM 服务` 和 `启用云端多模态识别`。
3. 点击“云端多模态识别”后，应用显示图片数量、服务端主机和模型名称。
4. 选择“取消”不会上传，也不会因此触发本地 OCR；选择“允许并识别”后才发送请求。
5. 图片统一重新编码为 JPEG，长边最大 2568 像素，单图不超过 3 MiB，单次请求图片总量不超过 8 MiB。
6. 重编码过程会尽量移除 EXIF 等原图元数据；请求完成、失败或取消后清理临时图片。
7. 请求同时携带已填写的标题、简介、地点、备注、标签和现有合集候选名称，但不携带图片原始文件路径。
8. 应用严格校验 JSON 回复、日期格式、控制字符、字段长度和集合名称；无法确认的字段应返回空值或进入不确定字段提示。
9. 识别结果合并到表单，已有非空字段不被覆盖；金额、日期和编号仍需用户对照原图核验。
10. 总请求超时为 120 秒，超时或取消会终止当前识别并释放加载状态。

启用云端多模态后，主流程会直接请求云端图片识别，不再先运行本地 OCR。若需要离线识别或临时避开云端服务，可以关闭多模态开关，或在票据页主动选择“使用本地 OCR”。

## 技术栈与架构

### 客户端

- Expo SDK 54（`expo@54.0.33`）
- React Native 0.81.5
- React 19.1 与 TypeScript 5.8
- Expo Router 6 文件路由
- React Native Reanimated 4、Gesture Handler、Safe Area、Toast
- `expo-file-system`（legacy）与 JSON 索引作为权威本地存储
- `expo-sqlite` 作为 per-owner 影子索引
- `expo-secure-store` 保存密码、API Key 和敏感凭据
- `@noble/ciphers`、`@noble/hashes` 实现纯 JS 认证加密与密钥派生
- `rn-mlkit-ocr` 提供 Android 设备端中文与拉丁文 OCR
- `client/i18n` 静态翻译表提供简体中文、繁体中文和英文

### 数据流

```text
页面 / 组件
  -> UnifiedStorageService（统一门面）
  -> LocalTicketService（票据、标签、合集、设置与文件）
  -> JSON 索引与图片文件（权威存储）
  -> SQLite 影子索引（可降级）

识别请求
  -> 本地 OCR 或用户自配云端多模态
  -> 严格解析与清洗
  -> 表单合并 / 标签建议
  -> 本地保存

备份与恢复
  -> 全局独占操作锁
  -> 加密备份包 / WebDAV
  -> 校验、事务性恢复、日志结算与回滚
```

JSON 持久化成功后才同步 SQLite；SQLite 写入失败不会破坏 JSON 主存储，也不会改变备份文件格式。敏感凭据不进入普通 `settings.json`，外部 LLM 与 WebDAV 请求只在用户明确配置并确认后发生。

## 环境要求

| 依赖 | 建议版本 | 用途 |
|---|---|---|
| Node.js | 20.19 以上，推荐 20 LTS | Expo、Metro、Jest 和脚本 |
| pnpm | 9，项目锁定 `pnpm@9.0.0` | monorepo 依赖管理 |
| Expo CLI | 随 Expo SDK 54 安装 | 开发、构建和 Web 导出 |
| JDK | 17 或兼容的更新 LTS；1.0.14 本地发布构建使用 JDK 21 | Android Gradle 构建 |
| Android SDK | 已安装 platform-tools 与构建组件，并设置 `ANDROID_HOME` | Android Debug/Release 构建与真机验收 |

个人版日常开发不需要 PostgreSQL、Docker、对象存储或项目自有后端。

## 本地开发

```bash
# 在仓库根目录安装依赖
pnpm install --frozen-lockfile

# 启动 Expo 开发服务（Android / iOS）
pnpm dev

# 仅启动 Web 预览
pnpm --dir client start:web

# Web 静态导出
pnpm --dir client export:web
```

项目是 pnpm workspace。Expo SDK 54 会识别 monorepo 根目录，`client/metro.config.js` 保留 OCR 模块所需的 React Native 定向解析。不要手动覆盖 `watchFolders`、`nodeModulesPaths`，也不要设置 `EXPO_NO_METRO_WORKSPACE_ROOT=1`，否则会破坏 pnpm 依赖解析。

安装依赖不会自动修改 Android Manifest。构建原生 Android 之前必须显式执行：

```bash
pnpm --dir client prepare-native-ocr
```

## 验证与持续集成

提交前至少运行：

```bash
pnpm --dir client typecheck
pnpm --dir client test -- --runInBand
pnpm --dir client lint
pnpm --dir client export:web
git diff --check
```

服务端（`server/`）当前**未启用**，个人版不依赖它：`SYNC_MODE` 默认 `local` 时只暴露健康检查，客户端也不调用任何 `/api/v1/*` 接口。这套代码是为**后续云端版本预留**的完整实现（12 组路由、多租户、对象存储生命周期），因此不删除，由 CI 持续 typecheck / build / test 防止腐化；当前定位与已知缺口见 [DEVELOPMENT_REPORT 第 9 节](./DEVELOPMENT_REPORT.md)。`app/login` 也不是死代码，它是旧版深链接 `/login` 的重定向占位，云端版接入账号体系时会替换为真实登录页。

需要单独验证时可运行：

```bash
pnpm --dir server typecheck
pnpm --dir server build
pnpm --dir server test
```

GitHub Actions（[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)）在 push 和 Pull Request 上执行：

- `pnpm install --frozen-lockfile`
- 客户端类型检查、单元测试和 ESLint
- 服务端类型检查、构建和测试
- Android Release 打包流程；CI 使用一次性证书验证签名链路，不产出可公开发布的 APK
- 服务端 Dockerfile 构建检查

2026-12-27 回归基线为 62 个测试套件、556 个测试用例，覆盖多语言翻译完整性、云端多模态确认与取消、图片预算、结果校验、本地 OCR、备份恢复锁、隐私箱、SQLite 影子索引与搜索预筛、更新检查、PDF 路由等能力。真机网络与低存储场景仍需发布前人工验收。

## Android 发布构建

### 常规 Release 构建

```bash
pnpm --dir client prepare-native-ocr

cd client/android
export JAVA_HOME=/absolute/path/to/jdk
export ANDROID_HOME=/absolute/path/to/android-sdk

NODE_ENV=production ./gradlew :app:assembleRelease \
  --no-daemon \
  --max-workers=1
```

### 原生配置变化后

修改 `client/app.config.ts` 中的应用名、图标、启动图、权限或原生插件后，需要重新生成原生工程：

```bash
cd client
CI=1 npx expo prebuild -p android --no-install
pnpm prepare-native-ocr
```

图标等原生资源由 prebuild 重新生成，只修改配置文件不会自动反映到已存在原生目录。

### 正式签名属性

Release 签名不会从仓库读取密码。以下属性必须写入用户目录的 `~/.gradle/gradle.properties`，或在一次构建命令中临时注入：

```properties
android.releaseKeystoreFile=keystore/ticketkeeper-release.keystore
android.releaseKeystoreStorePassword=<仅保存在本机或安全环境中>
android.releaseKeystoreKeyAlias=ticketkeeper
android.releaseKeystoreKeyPassword=<仅保存在本机或安全环境中>
```

相对路径以 `client/android/` 为基准。keystore 文件应只放在已忽略版本控制的 `client/android/keystore/`，不要提交、不要把明文密码粘贴到 Issue、日志、聊天或仓库文件。命令行注入可能在进程列表中短暂暴露参数，正式发布更建议使用受保护的 `~/.gradle/gradle.properties` 或安全凭据管理工具。

缺少任一签名属性或 keystore 文件时，`assembleRelease` 会直接失败，不回退 debug 签名。构建还会校验证书 SHA-256 指纹：

- 正式证书：`886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9`
- CI 一次性证书：通过 `android.releaseCertificateSha256` 显式覆盖，只用于验证打包链路
- 商店正式发布后 keystore 不可随意更换，请长期备份并妥善保管凭据

产物：

```text
client/android/app/build/outputs/apk/release/app-release.apk
```

构建完成后至少核验：

```bash
aapt2 dump badging app-release.apk
apksigner verify --print-certs app-release.apk
sha256sum app-release.apk
```

`minSdkVersion`、`targetSdkVersion`、ABI、版本名/版本码和证书指纹应与目标 Release 一致。

## 1.0.14 发布产物

公开下载：[GitHub Release v1.0.14](https://github.com/babydu/piaojuguanjia-done/releases/tag/v1.0.14)

| 项目 | 值 |
|---|---|
| 版本 | `1.0.17` |
| `versionCode` | `18` |
| 应用标识 | `site.foxzzz.piaoju` |
| 系统要求 | Android 7.0（API 24）及以上 |
| ABI | `arm64-v8a` |
| APK SHA-256 | `3cdcaab03f720e3405efbb84486edc6cce213b3ea28575bb0df6a9f2e7635acc` |
| 正式证书 SHA-256 | `886ba550abca4d06ca7750e65d5a020ec7e7762bcbe97fbd7f889256997281e9` |

安装包资产、中英文更新说明和应用图标位于 [`release-assets/v1.0.14/`](./release-assets/v1.0.14/)。Release 文档不会用模拟图冒充真机截图。

## 目录结构

```text
.
├── client/
│   ├── app/                     Expo Router 路由薄壳
│   ├── screens/                 首页、票据、设置、隐私、备份、PDF 等页面
│   ├── components/              通用界面组件与图片编辑器
│   ├── contexts/                应用上下文
│   ├── hooks/                   主题、路由与交互 hooks
│   ├── i18n/                    简体中文、繁体中文、英文静态翻译
│   ├── services/
│   │   ├── local-storage/       本地数据、设置、SQLite 影子索引
│   │   ├── backup/              加密备份、WebDAV、恢复校验
│   │   ├── security/            私密加密、凭据与会话
│   │   ├── ai/                  本地 OCR、文字 LLM、云端多模态
│   │   ├── image/               Android 透视矫正等原生封装
│   │   └── pdf/                 A4 PDF 生成与分享
│   ├── plugins/                 Android ML Kit OCR Expo config plugin
│   ├── scripts/                 原生 OCR 补丁准备脚本
│   └── android/                 已 prebuild 的 Android 原生工程
├── server/                      历史云端兼容层，个人版不依赖
├── publish/                     商店法律页与上架资料
├── release-assets/              版本图标、发布说明和 Release 资产
├── DEVELOPMENT.md               开发者说明
├── DEVELOPMENT_REPORT.md        完整开发、审查与架构报告
├── USER_GUIDE.md                最终用户使用指南
├── README.en.md                 English product and developer documentation
└── DEPLOY.md                    历史兼容层部署说明
```

## 隐私与安全设计

### 本地优先

票据、图片、标签、合集、非敏感设置和普通应用状态默认写入设备本地。项目不为个人版提供账号、云同步或强制分析服务。Web 导出仅作为预览与构建验证，不能替代 Android 本地数据仓库。

### 外部服务全部由用户决定

- 本地 OCR：设备端处理，不上传图片。
- 文字 LLM：仅在你配置并确认后发送 OCR 文本和表单文字，不发送图片。
- 云端多模态：默认关闭；每次识别单独确认后才发送图片和已有文字。
- WebDAV：仅上传用户选择生成的加密备份包，不自动持续同步。
- PDF 分享：生成未加密文件，由系统分享面板决定接收应用。

### 凭据保护

WebDAV 密码、LLM API Key、隐私密码、私密密钥和安全存储凭据使用 `expo-secure-store`，不应出现在普通设置、日志、测试快照或 Git 历史中。

### 私密票据边界

私密票据禁止使用文字 LLM 或云端多模态，只能走设备端本地 OCR。添加页在用户切换为私密后会立即阻断后续云端请求；备份和隐私转换还会执行文件遮蔽、冲突修复与缓存清理。

### 备份与恢复边界

备份操作会暂停 App 其他功能并串行化票据、标签、合集等写操作。密码至少 8 个字符；留空会生成未加密备份，因此不推荐。加密备份没有项目服务端恢复通道，忘记备份密码后无法解密。

新版 Android 生成的流式备份可能不被旧版 App 读取；新版可以读取旧备份。跨版本迁移前建议先用旧版保留一份兼容备份。

## 常见问题

### 为什么开启多模态后仍然出现本地 OCR 按钮？

这是有意保留的逃生入口。开启多模态后，主识别按钮走云端多模态；“使用本地 OCR”允许你在联网异常、服务商费用敏感或希望离线处理时显式改回设备端识别。

### 文本模型为什么不能用于云端多模态？

多模态请求会携带 `image_url` 内容。只接受文本输入的模型通常会拒绝请求或产生无效回复，因此需要选择支持图片输入、兼容 OpenAI Chat Completions 消息格式的模型。

### 云端识别会覆盖我已填写的内容吗？

不会直接覆盖已有非空字段。云端结果会填充空白字段、加入标签建议，或提示不确定内容；金额、日期、编号仍应逐字核对原图。

### 隐私箱密码或备份密码忘了怎么办？

两者都不可由项目服务端找回。请通过本机密码提示回忆，或从仍然可读的其他设备备份中导出数据。今后应把恢复所需信息放在独立的安全位置。

### Web 版为什么功能受限？

Web 导出主要用于页面、路由和构建检查，浏览器环境无法完整使用 Android 本地图片仓库、设备端 OCR 与部分原生能力。日常使用请以 Android Release APK 为准。

### 能否接入项目自己的云端？

个人版不需要。`server/` 是早期云端架构的兼容层，默认 `SYNC_MODE=local` 时只保留健康检查；只有维护者主动启用 `cloud` 模式并配置 PostgreSQL、对象存储和服务凭据时，才会使用历史同步链路。

## 文档索引

| 文档 | 内容 |
|---|---|
| [English README](./README.en.md) | 完整英文产品、架构、开发与发布说明 |
| [DEVELOPMENT.md](./DEVELOPMENT.md) | 环境、常用命令、目录导航、开发规范与发布流程 |
| [DEVELOPMENT_REPORT.md](./DEVELOPMENT_REPORT.md) | 架构、功能清单、审查发现与迭代路线 |
| [USER_GUIDE.md](./USER_GUIDE.md) | 面向最终用户的功能使用指南 |
| [1.0.14 Release Notes](./release-assets/v1.0.14/RELEASE_NOTES.md) | 当前版本中英文更新说明、APK 摘要与安装提示 |
| [1.0.13 Release Notes](./release-assets/v1.0.13/RELEASE_NOTES.md) | 上一版本说明（视觉升级前的界面截图） |
| [1.0.10 Release Notes](./release-assets/v1.0.10/RELEASE_NOTES.md) | PDF 分享与备份加固版本说明 |
| [DEPLOY.md](./DEPLOY.md) | 历史云端兼容层 Docker 部署指南，个人版不依赖 |

## 历史云端兼容层

`server/`、`docker-compose.yml`、`nginx/`、`init-db/` 保留自早期云端架构，作为可选兼容代码。个人版 App 的开发、构建、运行不依赖这些组件。

服务端通过 `SYNC_MODE` 控制模式：

- `local`（默认）：仅暴露健康检查。
- `cloud`：启用数据库、对象存储与历史业务路由，并需要自行配置 PostgreSQL、S3 兼容存储和服务凭据。

维护历史服务端时请单独执行其类型检查、测试和 Docker 构建，不要把这些能力视为个人版默认依赖。

## 许可证

MIT
