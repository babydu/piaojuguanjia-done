#!/bin/bash
if [ -z "${BASH_VERSION:-}" ]; then exec /usr/bin/env bash "$0" "$@"; fi
set -euo pipefail
ROOT_DIR="$(pwd)"

# ==================== 扣子平台环境变量 ====================
# 扣子平台自动注入的后端服务域名
# 用于前端 API 请求地址配置
# 注意：扣子平台会根据部署环境自动注入 COZE_PROJECT_DOMAIN_DEFAULT
COZE_BACKEND_URL="${COZE_PROJECT_DOMAIN_DEFAULT:-}"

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

info "==================== 开始构建 ===================="
info "开始执行构建脚本（build_prod.sh）..."
info "正在检查依赖命令是否存在..."
# 检查核心命令
check_command "pnpm"
check_command "npm"

# ==================== 安装 Node 依赖 ====================
info "==================== 安装 Node 依赖 ===================="
info "开始安装 Node 依赖"
if [ -f "$ROOT_DIR/package.json" ]; then
  info "进入目录：$ROOT_DIR"
  
  # 清理可能损坏的 node_modules 和 pnpm 缓存
  info "清理旧的 node_modules 和缓存..."
  rm -rf "$ROOT_DIR/node_modules" 2>/dev/null || true
  rm -rf "$ROOT_DIR/.pnpm-store" 2>/dev/null || true
  rm -rf "$ROOT_DIR/client/node_modules" 2>/dev/null || true
  
  # 使用 shamefully-hoist 模式解决 expo-modules-autolinking 等包的符号链接问题
  # 这对于 CI/CD 环境特别重要
  info "正在执行：pnpm install --shamefully-hoist"
  (cd "$ROOT_DIR" && pnpm install --shamefully-hoist --registry=https://registry.npmmirror.com) || error "Node 依赖安装失败"
  
  # 验证关键依赖是否存在
  info "验证 expo-modules-autolinking..."
  if [ ! -d "$ROOT_DIR/node_modules/expo-modules-autolinking" ]; then
    warn "expo-modules-autolinking 未找到，尝试安装..."
    (cd "$ROOT_DIR" && pnpm add expo-modules-autolinking@3.0.24 --shamefully-hoist) || warn "expo-modules-autolinking 安装失败"
  fi
else
  warn "未找到 $ROOT_DIR/package.json 文件，请检查路径是否正确"
fi
info "==================== Node 依赖安装完成！====================\n"

# ==================== 安装 Python 依赖 ====================
info "==================== 安装 Python 依赖 ===================="

# 检查 Python 是否可用
PYTHON_CMD=""
if command -v python3 &> /dev/null; then
  PYTHON_CMD="python3"
elif command -v python &> /dev/null; then
  PYTHON_CMD="python"
fi

if [ -z "$PYTHON_CMD" ]; then
  warn "Python 未找到，跳过 Python 依赖安装"
elif [ ! -f "$ROOT_DIR/server/requirements.txt" ]; then
  warn "未找到 $ROOT_DIR/server/requirements.txt，跳过 Python 依赖安装"
else
  info "Python 版本: $($PYTHON_CMD --version 2>&1 || echo 'unknown')"
  
  # 尝试安装系统依赖（OpenCV 运行所需）
  # 注意：这需要 root 权限，如果失败则继续（使用 headless 版本应该不需要这些依赖）
  info "检查并安装系统依赖..."
  if command -v apt-get &> /dev/null; then
    # 尝试非交互式安装，忽略错误（可能没有权限）
    apt-get update -qq 2>/dev/null || true
    apt-get install -y -qq libgl1 libglib2.0-0 libsm6 libxext6 libxrender1 2>/dev/null || true
    info "系统依赖安装完成（或已跳过）"
  elif command -v yum &> /dev/null; then
    yum install -y -q mesa-libGL glib2 2>/dev/null || true
    info "系统依赖安装完成（或已跳过）"
  else
    info "无法安装系统依赖（非 Debian/RedHat 系统），将依赖 opencv-python-headless"
  fi
  
  info "正在安装 Python 依赖（OpenCV, RapidOCR 等）"
  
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
    info "使用 $PIP_CMD 安装依赖"
    
    # ============================================================
    # OpenCV 依赖策略：统一使用 opencv-python-headless
    # 安装顺序：先装核心依赖，再装 rapidocr，最后确保 headless 覆盖
    # ============================================================
    
    # 步骤1：先安装核心依赖（固定版本避免冲突）
    info "安装核心 Python 依赖（numpy, onnxruntime, opencv-python-headless, Pillow, pyyaml）..."
    $PIP_CMD install --no-cache-dir \
      "numpy==1.26.4" \
      "onnxruntime==1.18.1" \
      "opencv-python-headless==4.9.0.80" \
      "Pillow==10.3.0" \
      "pyyaml==6.0.1" \
      -i https://mirrors.aliyun.com/pypi/simple/ \
      --trusted-host mirrors.aliyun.com 2>&1 || \
    $PIP_CMD install --no-cache-dir \
      "numpy==1.26.4" \
      "onnxruntime==1.18.1" \
      "opencv-python-headless==4.9.0.80" \
      "Pillow==10.3.0" \
      "pyyaml==6.0.1" || error "核心 Python 依赖安装失败"
    
    # 步骤2：安装 rapidocr-onnxruntime（会自动安装其他依赖如 onnx）
    info "安装 RapidOCR（包含 onnxruntime 等依赖）..."
    $PIP_CMD install --no-cache-dir \
      "rapidocr-onnxruntime==1.3.19" \
      -i https://mirrors.aliyun.com/pypi/simple/ \
      --trusted-host mirrors.aliyun.com 2>&1 || \
    $PIP_CMD install --no-cache-dir \
      "rapidocr-onnxruntime==1.3.19" || warn "RapidOCR 安装失败（可选依赖，OCR 功能可能受限）"
    
    # 步骤3：强制确保 opencv-python-headless 覆盖任何 opencv-python
    info "确保 opencv-python-headless 版本正确..."
    $PIP_CMD install --force-reinstall --no-cache-dir \
      "opencv-python-headless==4.9.0.80" \
      -i https://mirrors.aliyun.com/pypi/simple/ \
      --trusted-host mirrors.aliyun.com 2>&1 || \
    $PIP_CMD install --force-reinstall --no-cache-dir \
      "opencv-python-headless==4.9.0.80" || true
    
    # 验证关键依赖
    info "验证 Python 依赖安装..."
    
    # 最终校验：import onnxruntime 必须成功
    info "最终校验 onnxruntime..."
    if $PYTHON_CMD -c "import onnxruntime; print('ONNX Runtime version:', onnxruntime.__version__)" 2>&1; then
      info "✓ onnxruntime 安装成功"
    else
      error_msg=$($PYTHON_CMD -c "import onnxruntime" 2>&1) || true
      error "onnxruntime 安装验证失败: $error_msg"
    fi
    
    # 最终校验：import cv2 必须成功
    info "最终校验 OpenCV..."
    if $PYTHON_CMD -c "import cv2; print('OpenCV version:', cv2.__version__)" 2>&1; then
      info "✓ OpenCV 安装成功"
    else
      error_msg=$($PYTHON_CMD -c "import cv2" 2>&1) || true
      error "OpenCV 安装验证失败: $error_msg"
    fi
    
    # 验证 numpy
    if $PYTHON_CMD -c "import numpy; print('NumPy version:', numpy.__version__)" 2>/dev/null; then
      info "✓ NumPy 安装成功"
    else
      warn "✗ NumPy 安装验证失败"
    fi
    
    # 验证 Pillow
    if $PYTHON_CMD -c "from PIL import Image; print('Pillow: OK')" 2>/dev/null; then
      info "✓ Pillow 安装成功"
    else
      warn "✗ Pillow 安装验证失败"
    fi
    
    # 验证 RapidOCR（必需 - 本地OCR功能依赖）
    info "最终校验 RapidOCR..."
    if $PYTHON_CMD -c "from rapidocr_onnxruntime import RapidOCR; print('RapidOCR: OK')" 2>/dev/null; then
      info "✓ RapidOCR 安装成功"
    else
      # 尝试使用备选包 rapidocr-onnx
      info "RapidOCR 备选包检测中..."
      if $PYTHON_CMD -c "from rapidocr_onnx import RapidOCR; print('RapidOCR-ONNXV2: OK')" 2>/dev/null; then
        info "✓ RapidOCR-ONNX (备选) 安装成功"
      else
        error "✗ RapidOCR 安装验证失败 - 本地OCR功能将不可用！"
        error "请确保已正确安装 rapidocr-onnxruntime 或 rapidocr-onnx"
      fi
    fi
    
    # 验证 document_scanner.py 脚本
    if $PYTHON_CMD "$ROOT_DIR/server/scripts/document_scanner.py" 2>/dev/null | grep -q "success"; then
      info "✓ document_scanner.py 脚本验证成功"
    else
      warn "✗ document_scanner.py 脚本验证失败"
    fi
    
    info "==================== Python 依赖安装完成！====================\n"
  else
    error "未找到 pip 命令，无法安装 Python 依赖"
  fi
fi

info "==================== Server dist打包 ===================="
info "开始构建 Server..."

# 返回根目录
cd "$ROOT_DIR" || error "无法进入根目录"

# 设置前端环境变量
if [ -n "$COZE_BACKEND_URL" ]; then
  info "检测到扣子平台后端地址: $COZE_BACKEND_URL"
  export EXPO_PUBLIC_BACKEND_BASE_URL="$COZE_BACKEND_URL"
else
  warn "未检测到扣子平台后端地址 (COZE_PROJECT_DOMAIN_DEFAULT)，前端将使用默认地址"
fi

(pushd "$ROOT_DIR/server" > /dev/null && pnpm run build; popd > /dev/null) || error "Server dist打包失败"
info "==================== Server dist打包完成！====================\n"

# ============================================================
# Expo 前端构建
# ============================================================

info "==================== Expo 前端构建 ===================="

# 设置前端环境变量
if [ -n "$COZE_BACKEND_URL" ]; then
  info "检测到扣子平台后端地址: $COZE_BACKEND_URL"
  export EXPO_PUBLIC_BACKEND_BASE_URL="$COZE_BACKEND_URL"
else
  warn "未检测到扣子平台后端地址 (COZE_PROJECT_DOMAIN_DEFAULT)，前端将使用默认地址"
fi

# 进入 client 目录
cd "$ROOT_DIR/client" || error "无法进入 client 目录"

# 生成 .env 文件供前端构建使用
cat > "$ROOT_DIR/client/.env" << EOF
# 扣子平台自动生成
EXPO_PUBLIC_BACKEND_BASE_URL=${COZE_BACKEND_URL:-}
EOF

# ============================================================
# 关键修复：确保 client 目录使用 shamefully-hoist 安装依赖
# 这是解决 Gradle 找不到 expo-modules-autolinking Java 源代码的关键
# ============================================================

info "在 client 目录安装依赖（使用 shamefully-hoist）..."
if [ -f "package.json" ]; then
  # 清理可能损坏的 node_modules
  rm -rf node_modules 2>/dev/null || true
  
  # 使用 shamefully-hoist 模式，确保 Gradle 能找到所有依赖
  pnpm install --shamefully-hoist --registry=https://registry.npmmirror.com || {
    warn "pnpm install 失败，尝试使用 npm..."
    npm install
  }
fi

# ============================================================
# Android 原生项目生成（如扣子平台配置了 Android 构建）
# Expo Managed Workflow 需要先运行 prebuild 生成原生 Android 项目
# ============================================================

info "==================== Android 原生项目生成 ===================="

# 清理旧的 android 目录（如果存在且损坏）
if [ -d "android" ]; then
  info "清理旧的 android 目录..."
  rm -rf android
fi

# 生成原生 Android 项目
# --platform android: 指定生成 Android 项目
# --clean: 清理旧的原生文件重新生成
# --non-interactive: 非交互模式
info "正在执行：npx expo prebuild --platform android --clean --non-interactive"
npx expo prebuild --platform android --clean --non-interactive || {
  warn "Android prebuild 失败，尝试不使用 --clean 重试..."
  npx expo prebuild --platform android --non-interactive || warn "Android prebuild 失败（可选步骤，如果不需要 Android 构建可忽略）"
}

# 验证 Android 项目是否生成成功
if [ -d "android" ]; then
  info "✓ Android 原生项目已生成"
  
  # ============================================================
  # 关键修复：优化 Gradle 配置以启用构建缓存
  # 这解决 "Build cache is disabled" 导致的构建超时问题
  # ============================================================
  
  info "优化 Gradle 配置..."
  
  # 设置 Gradle 属性文件路径
  GRADLE_PROPERTIES="$ROOT_DIR/client/android/gradle.properties"
  
  # 确保 gradle.properties 存在
  if [ -f "$GRADLE_PROPERTIES" ]; then
    # 备份原始配置
    cp "$GRADLE_PROPERTIES" "$GRADLE_PROPERTIES.backup"
    
    # 追加优化配置（避免重复）
    if ! grep -q "org.gradle.caching=true" "$GRADLE_PROPERTIES"; then
      cat >> "$GRADLE_PROPERTIES" << 'EOF'

# ============================================================
# 扣子平台自动优化：启用 Gradle 构建缓存
# ============================================================
org.gradle.caching=true
org.gradle.parallel=true
org.gradle.daemon=true
org.gradle.configureondemand=true
org.gradle.jvmargs=-Xmx4096m -XX:+HeapDumpOnOutOfMemoryError -Dfile.encoding=UTF-8
android.useAndroidX=true
android.enableJetifier=true
kotlin.incremental=true
android.enableBuildConfigAsBytecode=false
EOF
      info "✓ Gradle 构建缓存已启用"
    else
      info "✓ Gradle 构建缓存已配置"
    fi
  else
    warn "✗ gradle.properties 不存在，跳过 Gradle 配置优化"
  fi
  
  # 验证关键目录是否存在（这是排查 expo-modules-autolinking 问题的关键）
  if [ -d "node_modules/expo-modules-autolinking/android/expo-gradle-plugin/expo-autolinking-plugin/src/main/java" ]; then
    info "✓ expo-modules-autolinking Java 源代码目录存在"
  else
    warn "✗ expo-modules-autolinking Java 源代码目录不存在，尝试修复..."
    # 手动复制 Java 源代码到正确位置
    if ls node_modules/.pnpm/expo-modules-autolinking@*/node_modules/expo-modules-autolinking/android 2>/dev/null; then
      info "从 .pnpm 目录复制 expo-modules-autolinking Android 文件..."
      rm -rf node_modules/expo-modules-autolinking 2>/dev/null || true
      # 使用第一个匹配的目录
      PNM_DIR=$(find node_modules/.pnpm -name "expo-modules-autolinking@*" -type d 2>/dev/null | head -1)
      if [ -n "$PNM_DIR" ]; then
        cp -r "$PNM_DIR/node_modules/expo-modules-autolinking" node_modules/ || true
      fi
    fi
  fi
  
  ls -la android/ | head -10
else
  warn "✗ Android 原生项目目录不存在，跳过 Android 构建"
fi

info "==================== Android 原生项目生成完成！====================\n"

# ============================================================
# Web 静态文件打包
# ============================================================

info "==================== Web 静态文件打包 ===================="
info "开始生成 Web 静态文件..."

# 导出 Web 静态文件
info "正在执行：npx expo export --platform web"
npx expo export --platform web --output-dir ../dist/web || error "Web 静态文件生成失败"

# 验证输出
if [ -d "$ROOT_DIR/dist/web" ]; then
  info "✓ Web 静态文件已生成到 dist/web 目录"
  ls -la "$ROOT_DIR/dist/web" | head -10
else
  error "Web 静态文件目录不存在"
fi

info "==================== Web 静态文件打包完成！====================\n"

info "下一步：执行 ./prod_run.sh 启动服务"
