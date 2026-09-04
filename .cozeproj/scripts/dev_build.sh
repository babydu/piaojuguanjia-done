#!/bin/bash
if [ -z "${BASH_VERSION:-}" ]; then exec /usr/bin/env bash "$0" "$@"; fi
set -euo pipefail
ROOT_DIR="$(pwd)"
PREVIEW_DIR="${COZE_PREVIEW_DIR:-/source/preview}"

# ==================== 配置项 ====================
SERVER_DIR="app"
EXPO_DIR="expo"
CHECK_HASH_SCRIPT="$ROOT_DIR/check_hash.py"

check_command() {
  if ! command -v "$1" &> /dev/null; then
    echo "error:命令 $1 未找到，请先安装"
  fi
}

echo "==================== 开始构建 ===================="

echo "检查根目录 pre_install.py"
if [ -f "$PREVIEW_DIR/pre_install.py" ]; then
  echo "执行：python $PREVIEW_DIR/pre_install.py"
  python "$PREVIEW_DIR/pre_install.py" || echo "pre_install.py 执行失败"
fi

echo "开始执行构建脚本（build_dev.sh）..."
echo "正在检查依赖命令是否存在..."
# 检查核心命令
check_command "pnpm"
check_command "npm"

echo "==================== 安装项目依赖 ===================="
if [ ! -f "package.json" ]; then
  echo "项目目录下无 package.json，不是合法的 Node.js 项目"
fi
# 步骤 2.1/2.2：安装项目依赖
pnpm install --registry=https://registry.npmmirror.com || echo "Expo 项目依赖安装失败（pnpm 执行出错）"

# ==================== 安装 Python 依赖 ====================
echo "==================== 安装 Python 依赖 ===================="

# 检查 Python 是否可用
PYTHON_CMD=""
if command -v python3 &> /dev/null; then
  PYTHON_CMD="python3"
elif command -v python &> /dev/null; then
  PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
  echo "警告：Python 未找到，跳过 Python 依赖安装"
elif [ ! -f "$ROOT_DIR/server/requirements.txt" ]; then
  echo "未找到 $ROOT_DIR/server/requirements.txt，跳过 Python 依赖安装"
else
  echo "Python 版本: $($PYTHON_CMD --version 2>&1 || echo 'unknown')"
  
  # 尝试安装系统依赖（OpenCV 运行所需）
  echo "检查并安装系统依赖..."
  if command -v apt-get &> /dev/null; then
    apt-get update -qq 2>/dev/null || true
    apt-get install -y -qq libgl1 libglib2.0-0 libsm6 libxext6 libxrender1 2>/dev/null || true
    echo "系统依赖安装完成（或已跳过）"
  fi
  
  echo "正在安装 Python 依赖（OpenCV, RapidOCR 等）"
  
  # 查找 pip
  PIP_CMD=""
  if command -v pip3 &> /dev/null; then
    PIP_CMD="pip3"
  elif command -v pip &> /dev/null; then
    PIP_CMD="pip"
  elif $PYTHON_CMD -m pip --version &> /dev/null; then
    PIP_CMD="$PYTHON_CMD -m pip"
  fi
  
  if [ -n "$PIP_CMD" ]; then
    echo "使用 $PIP_CMD 安装依赖"
    # 优先使用阿里云镜像，失败则使用官方 PyPI
    echo "尝试使用阿里云镜像安装..."
    if ! $PIP_CMD install -r "$ROOT_DIR/server/requirements.txt" -i https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com 2>&1; then
      echo "阿里云镜像安装失败，尝试使用官方 PyPI..."
      $PIP_CMD install -r "$ROOT_DIR/server/requirements.txt" || echo "Python 依赖安装可能失败，部分功能可能不可用"
    fi
    
    # 重要：移除可能被 rapidocr-onnxruntime 自动安装的 opencv-python
    echo "检查并移除冲突的 opencv-python..."
    if $PIP_CMD show opencv-python &>/dev/null; then
      echo "发现 opencv-python（带GUI依赖），正在移除..."
      $PIP_CMD uninstall -y opencv-python 2>/dev/null || true
      # 重新确保 opencv-python-headless 已安装
      $PIP_CMD install opencv-python-headless==4.9.0.80 -i https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com 2>/dev/null || true
    fi
    
    # 验证关键依赖
    echo "验证 Python 依赖安装..."
    
    # 验证 OpenCV
    if $PYTHON_CMD -c "import cv2; print('OpenCV version:', cv2.__version__)" 2>/dev/null; then
      echo "✓ OpenCV 安装成功"
    else
      echo "✗ OpenCV 安装验证失败"
      $PYTHON_CMD -c "import cv2" 2>&1 || true
    fi
    
    # 验证 numpy
    if $PYTHON_CMD -c "import numpy; print('NumPy version:', numpy.__version__)" 2>/dev/null; then
      echo "✓ NumPy 安装成功"
    fi
    
    # 验证 Pillow
    if $PYTHON_CMD -c "from PIL import Image; print('Pillow: OK')" 2>/dev/null; then
      echo "✓ Pillow 安装成功"
    fi
    
    # 验证 RapidOCR
    if $PYTHON_CMD -c "from rapidocr_onnxruntime import RapidOCR; print('RapidOCR: OK')" 2>/dev/null; then
      echo "✓ RapidOCR 安装成功"
    else
      echo "✗ RapidOCR 安装验证失败（可选）"
    fi
    
    echo "==================== Python 依赖安装完成！===================="
  else
    echo "警告：未找到 pip 命令，跳过 Python 依赖安装。图像处理功能可能不可用"
  fi
fi

echo "检查根目录 post_install.py"
if [ -f "$PREVIEW_DIR/post_install.py" ]; then
  echo "执行：python $PREVIEW_DIR/post_install.py"
  python "$PREVIEW_DIR/post_install.py" || echo "post_install.py 执行失败"
fi

echo "==================== 依赖安装完成！====================\n"
echo "下一步：执行 ./deploy_run.sh 启动服务"
