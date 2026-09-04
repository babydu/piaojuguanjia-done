#!/usr/bin/env bash
# 产物部署使用
# 注意：FaaS 平台有 30 秒启动超时限制，禁止在此脚本中执行耗时操作（如安装依赖）
set -euo pipefail

ROOT_DIR="$(pwd)"

HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-5000}"

# ==================== 扣子平台环境变量 ====================
# 扣子平台自动注入的后端服务域名
# 用于前端 API 请求地址配置
COZE_BACKEND_URL="${COZE_PROJECT_DOMAIN_DEFAULT:-}"
if [ -n "$COZE_BACKEND_URL" ]; then
  export EXPO_PUBLIC_BACKEND_BASE_URL="$COZE_BACKEND_URL"
fi

# ==================== 工具函数 ====================
info() {
  echo "[INFO] $1"
}
warn() {
  echo "[WARN] $1"
}
error() {
  echo "[ERROR] $1"
  exit 1
}
check_command() {
  if ! command -v "$1" &> /dev/null; then
    error "命令 $1 未找到，请先安装"
  fi
}

# ==================== 快速检查 Python 依赖（不安装）====================
info "==================== 检查 Python 依赖 ===================="

# 检查 Python 是否可用
PYTHON_CMD=""
if command -v python3 &> /dev/null; then
  PYTHON_CMD="python3"
elif command -v python &> /dev/null; then
  PYTHON_CMD="python"
fi

if [ -n "$PYTHON_CMD" ]; then
  # 快速检查 OpenCV（不安装，只警告）
  if $PYTHON_CMD -c "import cv2" 2>/dev/null; then
    info "✓ OpenCV 已就绪"
  else
    warn "⚠ OpenCV 未安装，图像处理功能将不可用"
  fi
  
  # 快速检查 RapidOCR（不安装，只警告）
  if $PYTHON_CMD -c "from rapidocr_onnxruntime import RapidOCR" 2>/dev/null; then
    info "✓ RapidOCR 已就绪"
  else
    warn "⚠ RapidOCR 未安装，本地 OCR 功能将不可用"
  fi
else
  warn "⚠ Python 未找到，图像处理功能将不可用"
fi

info "==================== Python 依赖检查完成 ===================="

# ============== 启动服务 ====================
# 检查核心命令
check_command "node"

info "开始启动服务..."
info "监听端口: $PORT"

# 直接启动服务，不使用 pnpm（减少启动时间）
cd "$ROOT_DIR/server" && PORT="$PORT" NODE_ENV=production node dist/index.js
