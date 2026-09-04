# 法律条款静态页面（可托管）

本目录包含两个自包含的静态 HTML 页面（无外部依赖、内联样式、移动端友好），
用于在应用商店（酷安等）上架时填写「隐私政策」「用户协议」的线上 URL。

## 文件
- `privacy-policy.html` — 隐私政策
- `user-agreement.html` — 用户协议

## 托管方式（任选其一，需支持 HTTPS 且可公开访问）

### 方案一：GitHub Pages（免费）
1. 新建仓库（如 `legal`），上传两个 HTML 文件到根目录。
2. Settings → Pages → 选择分支为 `main`，根目录部署。
3. 地址形如 `https://<用户名>.github.io/legal/privacy-policy.html`。

### 方案二：Vercel / Netlify（免费，无需服务器）
1. 上传两个 HTML 文件，或直接拖拽文件夹导入。
2. 生成地址形如 `https://<站点名>.vercel.app/privacy-policy.html`。

### 方案三：云对象存储静态托管（国内访问稳定）
- 腾讯云 COS / 阿里云 OSS 开启「静态网站托管」，上传 HTML 后获得公网访问地址。
- 推荐国内开发者选用，酷安审核访问更稳定。

## 使用说明
- 上架时把对应页面的完整 URL 填入商店后台的「隐私政策」「用户协议」字段。
- 页面内容与 App 内版本保持一致（生效日期 2026-08-24）。
- 如后续 App 内条款更新，请同步更新本目录 HTML 并重新发布。
