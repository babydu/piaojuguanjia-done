# 构建阶段
FROM node:20-alpine AS builder

WORKDIR /app

# 安装 pnpm
RUN corepack enable && corepack prepare pnpm@9.0.0 --activate

# 复制 monorepo 依赖清单、安装配置与补丁
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY server/package.json ./server/package.json

# 安装依赖（CI 默认使用 npm 官方源，可通过 build arg 覆盖）
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN pnpm install --frozen-lockfile --filter ticketkeeper-server... --registry="$NPM_REGISTRY" --network-concurrency=4

# 复制后端源码
COPY server ./server
COPY init-db ./init-db

WORKDIR /app/server

# 构建并生成独立的运行时依赖布局，避免 workspace 相对 symlink 在扁平目录后失效
RUN pnpm build && \
    pnpm --filter ticketkeeper-server deploy --prod /tmp/server-deploy

# 运行阶段
FROM node:20-alpine

WORKDIR /app

ENV SERVER_PORT=5000
ENV HOST=0.0.0.0

# Alpine 的 OpenCV 没有可直接安装的 musllinux wheel；使用系统包避免在镜像内源码编译。
# venv 继承系统 OCR 依赖，仅安装无原生编译的 RapidOCR 包。
RUN apk add --no-cache \
    python3 \
    py3-pip \
    py3-numpy \
    py3-opencv \
    py3-pillow \
    py3-yaml \
    py3-shapely \
    py3-six \
    py3-tqdm \
    py3-onnxruntime \
    py3-pyclipper \
    curl \
    && ln -sf python3 /usr/bin/python

RUN python3 -m venv --system-site-packages /opt/venv && \
    /opt/venv/bin/pip install --no-cache-dir --no-deps rapidocr-onnxruntime && \
    /opt/venv/bin/python -c "import cv2, numpy, onnxruntime, rapidocr_onnxruntime; print('OCR runtime imports OK')"
ENV PATH="/opt/venv/bin:$PATH"
ENV NODE_ENV=production

# 复制构建产物
COPY --from=builder /app/server/dist ./dist
COPY --from=builder /tmp/server-deploy/node_modules ./node_modules
COPY --from=builder /tmp/server-deploy/package.json ./
COPY --from=builder /app/server/scripts ./scripts
COPY --from=builder /app/init-db ./init-db

# 创建非 root 用户
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001 -G nodejs

# 设置权限
RUN chown -R nodejs:nodejs /app

USER nodejs

# 暴露端口
EXPOSE 5000

# 健康检查
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD sh -c 'curl -f "http://localhost:${SERVER_PORT:-5000}/api/v1/health" || exit 1'

# 启动命令
CMD ["sh", "-c", "node scripts/run-migrations.cjs && node dist/index.js"]
