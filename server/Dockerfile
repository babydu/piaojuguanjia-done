# 构建阶段
FROM node:20-alpine AS builder

WORKDIR /app

# 安装 pnpm
RUN corepack enable && corepack prepare pnpm@9.0.0 --activate

# 复制 monorepo 依赖清单
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json ./server/package.json

# 安装依赖
RUN pnpm install --frozen-lockfile --filter ticketkeeper-server...

# 复制后端源码
COPY server ./server
COPY init-db ./init-db

WORKDIR /app/server

# 构建
RUN pnpm build

# 运行阶段
FROM node:20-alpine

WORKDIR /app

ENV SERVER_PORT=5000

# 安装 Python 和 OpenCV（用于图片处理）
RUN apk add --no-cache \
    python3 \
    py3-opencv \
    py3-numpy \
    curl \
    && ln -sf python3 /usr/bin/python

# 安装 Python 依赖
COPY server/requirements.txt /tmp/requirements.txt
RUN pip3 install --no-cache-dir -r /tmp/requirements.txt

# 复制构建产物
COPY --from=builder /app/server/dist ./dist
COPY --from=builder /app/server/node_modules ./node_modules
COPY --from=builder /app/node_modules/.pnpm ./node_modules/.pnpm
COPY --from=builder /app/server/package.json ./
COPY --from=builder /app/server/scripts ./server/scripts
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
CMD ["sh", "-c", "node server/scripts/run-migrations.cjs && node dist/index.js"]
