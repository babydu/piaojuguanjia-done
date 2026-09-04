#!/usr/bin/env python3
"""
本地OCR服务脚本 - 使用RapidOCR
用法: python local_ocr.py <image_path>
输出: JSON格式的识别结果

依赖检查顺序:
1. rapidocr_onnxruntime (首选)
2. rapidocr_onnx (备选)
3. 其他OCR库
"""

import sys
import json
import os

def check_and_import_ocr():
    """检查并导入可用的OCR库"""
    # 尝试按顺序导入OCR库
    ocr_libs = [
        ('rapidocr_onnxruntime', 'RapidOCR'),
        ('rapidocr_onnx', 'RapidOCR'),
    ]
    
    for lib_name, class_name in ocr_libs:
        try:
            module = __import__(lib_name)
            ocr_class = getattr(module, class_name)
            print(json.dumps({"status": "ok", "ocr_lib": lib_name}), file=sys.stderr)
            return ocr_class
        except ImportError as e:
            print(f"无法导入 {lib_name}: {e}", file=sys.stderr)
            continue
        except Exception as e:
            print(f"导入 {lib_name} 时出错: {e}", file=sys.stderr)
            continue
    
    # 所有OCR库都不可用
    print(json.dumps({
        "error": "OCR库不可用",
        "details": "未找到可用的OCR库，请安装 rapidocr-onnxruntime 或 rapidocr-onnx",
        "hint": "运行: pip install rapidocr-onnxruntime"
    }), file=sys.stderr)
    return None

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "请提供图片路径"}))
        sys.exit(1)
    
    image_path = sys.argv[1]
    
    if not os.path.exists(image_path):
        print(json.dumps({"error": f"图片文件不存在: {image_path}"}))
        sys.exit(1)
    
    try:
        # 检查并导入OCR库
        RapidOCR = check_and_import_ocr()
        if RapidOCR is None:
            sys.exit(1)
        
        # 初始化OCR引擎
        ocr = RapidOCR()
        
        # 执行OCR识别
        result, elapse = ocr(image_path)
        
        if result is None or len(result) == 0:
            print(json.dumps({"text": "", "raw_result": []}))
            return
        
        # 提取文本
        texts = []
        for item in result:
            if item and len(item) >= 2:
                text = item[1]  # item[1] 是识别的文本
                if text:
                    texts.append(text)
        
        full_text = "\n".join(texts)
        
        # 返回结果
        output = {
            "text": full_text,
            "raw_result": [
                {
                    "text": item[1] if len(item) > 1 else "",
                    "confidence": float(item[2]) if len(item) > 2 and item[2] is not None else 0.0,
                    "box": list(item[0]) if len(item) > 0 and item[0] is not None else []
                }
                for item in result if item
            ],
            "elapse": elapse
        }
        
        print(json.dumps(output, ensure_ascii=False))
        
    except Exception as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__":
    # 设置内存限制（防止大图片导致 OOM）
    try:
        import resource
        # 限制最大内存使用为 512MB
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    except (ImportError, ValueError, AttributeError):
        # Windows 或某些环境不支持 resource 模块
        pass
    
    try:
        main()
    except MemoryError:
        print(json.dumps({"error": "内存不足，请尝试使用更小的图片"}))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"error": f"OCR处理异常: {str(e)}"}), file=sys.stderr)
        sys.exit(1)
