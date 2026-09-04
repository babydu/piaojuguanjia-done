# 票夹管家 - Docker 部署指南（历史云端兼容层）

> 适用范围：仅适用于历史云端兼容模式（`SYNC_MODE=cloud`）的服务端部署。本地优先个人版 App 不依赖本部署方案，日常 App 开发见 [DEVELOPMENT.md](./DEVELOPMENT.md)。

本指南将帮助你在自己的服务器上部署票夹管家历史云端兼容层。

## 系统要求

| 项目 | 最低要求 | 推荐配置 |
|------|----------|----------|
| CPU | 1 核 | 2 核+ |
| 内存 | 1 GB | 2 GB+ |
| 磁盘 | 5 GB | 10 GB+ |
| 系统 | Debian 12 / Ubuntu 22.04 | Debian 12 |
| Docker | 20.10+ | 最新版 |
| Docker Compose | 2.0+ | 最新版 |

## 快速开始

### 1. 安装 Docker

```bash
# 安装 Docker
curl -fsSL https://get.docker.com | sh

# 安装 Docker Compose
apt-get install docker-compose-plugin -y

# 验证安装
docker --version
docker compose version
```

### 2. 下载项目

```bash
# 方式一：Git 克隆
git clone <your-repo-url> ticketkeeper
cd ticketkeeper

# 方式二：直接上传
# 将项目文件上传到服务器
```

### 3. 配置环境变量

```bash
# 复制环境变量示例文件
cp .env.example .env

# 编辑环境变量
nano .env
```

**必须修改的配置项**：

| 配置项 | 说明 | 生成方式 |
|--------|------|----------|
| `JWT_SECRET` | JWT 密钥 | `openssl rand -base64 32` |
| `POSTGRES_PASSWORD` | 数据库密码 | 使用强密码 |

### 4. 配置 SSL 证书（可选但推荐）

```bash
# 方式一：使用 Let's Encrypt 自动获取
# 修改 nginx/conf.d/ticketkeeper.conf 中的域名

# 方式二：手动上传证书
# 将证书文件放到 nginx/ssl/ 目录
# - fullchain.pem
# - privkey.pem
```

### 5. 启动服务

```bash
# 构建并启动所有服务
docker compose up -d --build

# 查看服务状态
docker compose ps

# 查看日志
docker compose logs -f
```

### 6. 初始化数据库

首次部署需要初始化数据库：

```bash
# 等待 PostgreSQL 启动
sleep 10

# 执行数据库初始化脚本
docker compose exec postgres psql -U ticketkeeper -d ticketkeeper -f /docker-entrypoint-initdb.d/01-init.sql
```

## 服务访问

| 服务 | 地址 | 说明 |
|------|------|------|
| Web 前端 | http://your-server-ip:5000 | Expo Web 应用 |
| API 后端 | http://your-server-ip:9091 | Express API |
| Nginx | http://your-server-ip:80 | 反向代理（如已配置） |

## 常用命令

```bash
# 启动服务
docker compose up -d

# 停止服务
docker compose down

# 重启服务
docker compose restart

# 查看日志
docker compose logs -f app
docker compose logs -f postgres
docker compose logs -f nginx

# 进入容器
docker compose exec app sh
docker compose exec postgres psql -U ticketkeeper

# 重新构建
docker compose up -d --build

# 清理无用镜像
docker system prune -f
```

## 数据备份

### 备份数据库

```bash
# 备份数据库
docker compose exec postgres pg_dump -U ticketkeeper ticketkeeper > backup_$(date +%Y%m%d).sql

# 恢复数据库
cat backup_20240101.sql | docker compose exec -T postgres psql -U ticketkeeper ticketkeeper
```

### 备份配置文件

```bash
# 备份环境变量
cp .env .env.backup

# 备份 Nginx 配置
cp -r nginx nginx.backup
```

## 更新部署

```bash
# 拉取最新代码
git pull

# 重新构建并启动
docker compose up -d --build

# 清理旧镜像
docker image prune -f
```

## 故障排查

### 服务无法启动

```bash
# 查看详细日志
docker compose logs app
docker compose logs postgres

# 检查端口占用
netstat -tlnp | grep -E '80|443|5000|9091|5432'

# 检查磁盘空间
df -h
```

### 数据库连接失败

```bash
# 检查 PostgreSQL 是否运行
docker compose ps postgres

# 测试数据库连接
docker compose exec postgres psql -U ticketkeeper -c "SELECT 1"
```

### 内存不足

```bash
# 查看内存使用
docker stats

# 添加 swap（如果内存不足）
fallocate -l 2G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## 安全建议

1. **修改默认密码**：修改 `.env` 中的所有默认密码
2. **启用 HTTPS**：配置 SSL 证书
3. **防火墙配置**：只开放必要端口（80, 443）
4. **定期备份**：设置定时备份任务
5. **更新依赖**：定期更新 Docker 镜像

## 性能优化

### PostgreSQL 优化

编辑 `docker-compose.yml` 中的 PostgreSQL 配置：

```yaml
postgres:
  command:
    - "postgres"
    - "-c"
    - "shared_buffers=256MB"
    - "-c"
    - "effective_cache_size=512MB"
    - "-c"
    - "work_mem=4MB"
    - "-c"
    - "max_connections=50"
```

### Node.js 优化

编辑 `docker-compose.yml` 中的 app 配置：

```yaml
app:
  environment:
    - NODE_OPTIONS=--max-old-space-size=512
```

## 监控

### 使用 Docker 内置监控

```bash
# 查看容器资源使用
docker stats

# 查看容器健康状态
docker compose ps
```

### 日志管理

```bash
# 限制日志大小
# 在 docker-compose.yml 中添加：
logging:
  driver: json-file
  options:
    max-size: "10m"
    max-file: "3"
```

## 支持

如有问题，请查看日志或联系技术支持。
