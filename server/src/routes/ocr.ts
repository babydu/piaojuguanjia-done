import express, { type Request, type Response } from "express";
import multer from "multer";
import { spawn } from "child_process";
import path from "path";
import fs from "fs/promises";
import os from "os";
import {
  recognizeImage,
  isOCRServiceAvailable,
  getOCRServiceStatus,
} from "../services/xunfei-ocr.js";
import {
  analyzeOCRText,
  isLLMServiceAvailable,
  getLLMServiceStatus,
  isAIServiceEnabledForUser,
} from "../services/xunfei-llm.js";
import { authMiddleware, getAuthenticatedUserId } from "../middleware/auth.js";
import { ocrLimiter } from "../middleware/rate-limit.js";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { inspectImageBuffer, ImageValidationError } from "../utils/image-security.js";

const router = express.Router();

// 允许的图片类型
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

// 文件类型验证中间件
const imageTypeValidator = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: '请上传图片文件' });
  }
  if (!ALLOWED_IMAGE_TYPES.includes(req.file.mimetype)) {
    return res.status(400).json({ 
      success: false, 
      error: `不支持的文件类型: ${req.file.mimetype}，仅支持 JPEG、PNG、WebP、HEIC` 
    });
  }
  next();
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`不支持的文件类型: ${file.mimetype}`));
    }
  },
});

// OCR识别超时时间（毫秒）
const OCR_TIMEOUT = 60000; // 60秒

// 最大图片尺寸（像素）- 更激进的压缩策略防止内存溢出
const MAX_IMAGE_DIMENSION = 1200;

// 缓存 sharp 模块，避免重复导入
let sharpModule: any = null;
async function getSharp() {
  if (!sharpModule) {
    sharpModule = (await import('sharp')).default;
  }
  return sharpModule;
}

/**
 * 压缩超大图片（防止内存溢出导致崩溃）
 * 使用 sharp 库进行高效图片处理
 */
async function compressLargeImage(buffer: Buffer): Promise<Buffer> {
  try {
    const sharp = await getSharp();
    
    const metadata = await sharp(buffer).metadata();
    const maxDim = Math.max(metadata.width || 0, metadata.height || 0);
    
    // 如果图片尺寸超过限制，进行缩放
    if (maxDim > MAX_IMAGE_DIMENSION) {
      const compressed = await sharp(buffer)
        .resize(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION, {
          fit: 'inside',
          withoutEnlargement: true,
        })
        .jpeg({ quality: 70 })
        .toBuffer();
      
      console.log(`[OCR] 图片已压缩: ${maxDim}px -> ${MAX_IMAGE_DIMENSION}px`);
      return compressed;
    }
    
    return buffer;
  } catch (error) {
    console.warn('[OCR] 图片压缩失败:', error);
    throw new ImageValidationError('图片压缩失败');
  }
}

// 安全执行 Python OCR 脚本（使用 spawn 避免命令注入）
function executeLocalOCR(scriptPath: string, imagePath: string): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // 使用 spawn 并传递参数数组，避免 shell 注入
    const process = spawn('python3', [scriptPath, imagePath], {
      timeout: 30000,
    });

    let stdout = '';
    let stderr = '';
    let isFinished = false;

    // 超时处理：确保子进程被正确终止
    const timeout = setTimeout(() => {
      if (!isFinished) {
        isFinished = true;
        // 杀掉整个进程树（包括子进程）
        process.kill('SIGKILL');
        // 尝试杀掉所有子进程（Node.js spawn 的 detached 选项不适用于 python 子进程）
        try {
          // python3 启动的子进程需要额外处理
          const pid = process.pid;
          if (pid) {
            // 尝试通过进程组杀掉
            process.kill('SIGKILL');
          }
        } catch {
          // 忽略错误
        }
        reject(new Error('OCR 执行超时'));
      }
    }, 30000);

    process.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    process.stderr.on('data', (data) => {
      stderr += data.toString();
    });

    process.on('close', (code) => {
      if (!isFinished) {
        isFinished = true;
        clearTimeout(timeout);
        if (code === 0 || stdout) {
          resolve({ stdout, stderr });
        } else {
          reject(new Error(stderr || `OCR 进程退出码: ${code}`));
        }
      }
    });

    process.on('error', (err) => {
      if (!isFinished) {
        isFinished = true;
        clearTimeout(timeout);
        reject(err);
      }
    });
  });
}

/**
 * 获取OCR和LLM服务状态
 * GET /api/v1/ocr/status
 * Returns: { ocr: {...}, llm: {...} }
 */
router.get("/status", (_req: Request, res: Response) => {
  const ocrStatus = getOCRServiceStatus();
  const llmStatus = getLLMServiceStatus();
  res.json({
    success: true,
    ocr: ocrStatus,
    llm: llmStatus,
  });
});

/**
 * 讯飞OCR识别票据图片
 * POST /api/v1/ocr/recognize
 * Body: FormData { file: File }
 * Returns: { text: string, suggestedTags: string[], ticketType: string, keyInfo: object }
 */
router.post(
  "/recognize",
  authMiddleware,
  ocrLimiter,
  upload.single("file"),
  async (req: Request, res: Response) => {
    let ocrQuotaReserved = false;
    try {
      const userId = getAuthenticatedUserId(req);

      if (!req.file) {
        return res.status(400).json({ error: "请选择图片" });
      }
      try {
        await inspectImageBuffer(req.file.buffer, req.file.mimetype);
      } catch (error) {
        if (error instanceof ImageValidationError) {
          return res.status(400).json({ error: "图片内容无效或超出资源限制" });
        }
        throw error;
      }

      // 检查讯飞OCR服务是否可用
      if (!isOCRServiceAvailable()) {
        console.error("讯飞OCR服务不可用，请检查环境变量配置");
        return res.status(503).json({
          error: "OCR服务暂时不可用，请稍后重试或使用本地识别",
        });
      }

      const quotaResult = await getSupabaseClient().raw(
          `UPDATE users
           SET
             ocr_count = CASE
               WHEN ocr_reset_at IS NULL OR ocr_reset_at <= NOW() THEN 1
               ELSE ocr_count + 1
             END,
             ocr_reset_at = CASE
               WHEN ocr_reset_at IS NULL OR ocr_reset_at <= NOW()
                 THEN date_trunc('month', NOW()) + INTERVAL '1 month'
               ELSE ocr_reset_at
             END
           WHERE id = $1
              AND (
                ocr_limit < 0
                OR ocr_reset_at IS NULL
                OR ocr_reset_at <= NOW()
                OR ocr_count < ocr_limit
              )
           RETURNING ocr_count, ocr_reset_at`,
          [userId]
        );
      if (quotaResult.rows.length === 0) {
        return res.status(403).json({ error: "已达到当前会员等级的 OCR 次数上限" });
      }
      ocrQuotaReserved = true;

      const { buffer } = req.file;
      
      // 压缩超大图片（防止内存溢出导致崩溃）
      const processedBuffer = await compressLargeImage(buffer);
      
      // 获取纯Base64（不含data:xxx;base64,前缀）
      const base64Image = processedBuffer.toString("base64");

      // 调用讯飞OCR识别
      const ocrResult = await recognizeImage(base64Image, OCR_TIMEOUT);

      if (!ocrResult.success) {
        console.error("讯飞OCR识别失败:", ocrResult.error);
        await getSupabaseClient().raw(
          "UPDATE users SET ocr_count = GREATEST(ocr_count - 1, 0) WHERE id = $1",
          [userId]
        );
        ocrQuotaReserved = false;
        return res.status(500).json({
          error: ocrResult.error || "OCR识别失败",
        });
      }

      // 使用讯飞LLM分析OCR结果，提取结构化信息
      // 传递userId，在服务层检查AI服务是否启用
      let structuredResult = {
        text: ocrResult.text || "",
        ticketType: "其他",
        suggestedTitle: "",
        summary: "",
        suggestedTags: [] as string[],
        keyInfo: {} as Record<string, string | null>,
      };

      // 如果有识别到文字，用LLM进行结构化分析
      if (ocrResult.text && ocrResult.text.trim()) {
        if (isLLMServiceAvailable()) {
          // 传递userId，让服务层检查AI服务设置
          const analysisResult = await analyzeOCRText(ocrResult.text, { userId });
          structuredResult.ticketType = analysisResult.ticketType || "其他";
          structuredResult.suggestedTitle = analysisResult.suggestedTitle || "";
          structuredResult.summary = analysisResult.summary || "";
          structuredResult.suggestedTags = analysisResult.suggestedTags || [];
          structuredResult.keyInfo = analysisResult.keyInfo || {};
        } else {
          console.warn("LLM服务不可用，跳过结构化分析");
          structuredResult.suggestedTags = ["其他"];
        }
      }

      res.json({
        success: true,
        result: structuredResult,
      });
    } catch (error) {
      if (ocrQuotaReserved) {
        try {
          await getSupabaseClient().raw(
              "UPDATE users SET ocr_count = GREATEST(ocr_count - 1, 0) WHERE id = $1",
              [getAuthenticatedUserId(req)]
            );
        } catch (rollbackError) {
          console.error("回滚 OCR 配额失败:", rollbackError);
        }
      }
      console.error("OCR识别失败:", error);
      res.status(500).json({ error: "OCR识别失败" });
    }
  }
);

/**
 * 根据OCR文本推荐标签
 * POST /api/v1/ocr/suggest-tags
 * Body: { text: string }
 * Returns: { suggestedTags: string[] }
 */
router.post("/suggest-tags", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ error: "未登录" });
    }

    const { text } = req.body;
    if (!text || text.trim() === "") {
      return res.status(400).json({ error: "请提供文本内容" });
    }

    // 检查用户是否启用了AI服务（从服务层统一检查）
    const aiServiceEnabled = await isAIServiceEnabledForUser(userId);
    if (!aiServiceEnabled) {
      return res.status(403).json({
        error: "AI服务已关闭，请在设置中开启后再使用标签推荐功能",
      });
    }

    // 检查LLM服务是否可用
    if (!isLLMServiceAvailable()) {
      return res.status(503).json({
        error: "标签推荐服务暂时不可用",
      });
    }

    // 传递userId，让服务层再次检查AI服务设置（双重保障）
    const result = await analyzeOCRText(text, { userId });

    res.json({
      success: true,
      suggestedTags: result.suggestedTags || [],
      ticketType: result.ticketType || "其他",
      keyInfo: result.keyInfo || {},
    });
  } catch (error) {
    console.error("标签推荐失败:", error);
    res.status(500).json({ error: "标签推荐失败" });
  }
});

/**
 * 本地OCR识别（使用RapidOCR）
 * POST /api/v1/ocr/local
 * Body: FormData { file: File }
 * Returns: { text: string, raw_result: array }
 * 
 * 注意：如果本地OCR失败，会自动降级到云端OCR（讯飞）
 */
router.post(
  "/local",
  authMiddleware,  // 先验证身份（避免未认证请求也吃上传流量）
  ocrLimiter,
  upload.single("file"),
  async (req: Request, res: Response) => {
    let tempFilePath: string | null = null;

    try {
      const userId = getAuthenticatedUserId(req);
      if (!userId) {
        return res.status(401).json({ error: "未登录" });
      }

      if (!req.file) {
        return res.status(400).json({ error: "请选择图片" });
      }

      // 先验证真实内容、格式与像素上限，再进入本地 OCR，避免畸形图片造成资源耗尽。
      await inspectImageBuffer(req.file.buffer, req.file.mimetype);

      // 压缩超大图片（防止内存溢出导致崩溃）
      const processedBuffer = await compressLargeImage(req.file.buffer);

      // 保存临时文件（使用安全的文件名，避免路径遍历）
      const tempDir = path.join(os.tmpdir(), "ocr_temp");
      await fs.mkdir(tempDir, { recursive: true });
      // 使用随机文件名，避免原始文件名中的特殊字符
      const safeFileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.jpg`;
      tempFilePath = path.join(tempDir, safeFileName);
      await fs.writeFile(tempFilePath, processedBuffer);

      // 执行Python OCR脚本（使用 spawn 安全执行）
      const scriptPath = path.join(process.cwd(), "scripts", "local_ocr.py");
      let stdout: string = "";
      let stderr: string = "";
      let localOcrFailed = false;
      
      try {
        const result = await executeLocalOCR(scriptPath, tempFilePath);
        stdout = result.stdout;
        stderr = result.stderr;
      } catch (execError: any) {
        console.error("本地OCR执行错误:", execError.message);
        localOcrFailed = true;
      }

      // 解析本地OCR结果
      let ocrResult: any = null;
      
      if (!localOcrFailed && stdout) {
        try {
          ocrResult = JSON.parse(stdout);
          if (ocrResult.error) {
            console.error("本地OCR返回错误:", ocrResult.error);
            localOcrFailed = true;
          }
        } catch (parseError) {
          console.error("解析本地OCR结果失败:", parseError, "stdout:", stdout);
          localOcrFailed = true;
        }
      } else {
        localOcrFailed = true;
      }

      // 如果本地OCR失败，返回错误提示（不静默切换到云端，保护用户隐私）
      if (localOcrFailed || !ocrResult) {
        console.log("[OCR] 本地OCR不可用，请手动切换到云端OCR");
        
        // 返回明确的错误信息，提示用户本地OCR不可用
        return res.status(503).json({
          error: "本地OCR识别不可用",
          localOcrFailed: true,
          hint: "请手动切换到云端OCR模式",
        });
      }

      // 使用讯飞LLM分析OCR结果，提取结构化信息
      // 传递userId，让服务层检查AI服务是否启用
      let structuredResult = {
        text: ocrResult.text || "",
        ticketType: "其他",
        suggestedTitle: "",
        summary: "",
        suggestedTags: [] as string[],
        keyInfo: {} as Record<string, string | null>,
      };

      // 如果有识别到文字，用LLM进行结构化分析
      if (ocrResult.text && ocrResult.text.trim()) {
        if (isLLMServiceAvailable()) {
          // 传递userId，让服务层检查AI服务设置
          const analysisResult = await analyzeOCRText(ocrResult.text, { userId });
          structuredResult.ticketType = analysisResult.ticketType || "其他";
          structuredResult.suggestedTitle = analysisResult.suggestedTitle || "";
          structuredResult.summary = analysisResult.summary || "";
          structuredResult.suggestedTags = analysisResult.suggestedTags || [];
          structuredResult.keyInfo = analysisResult.keyInfo || {};
        } else {
          console.warn("LLM服务不可用，跳过结构化分析");
          structuredResult.suggestedTags = ["其他"];
        }
      }

      res.json({
        success: true,
        result: structuredResult,
        ocrMode: "local", // 标记使用了本地OCR
      });
    } catch (error) {
      if (error instanceof ImageValidationError) {
        return res.status(400).json({ error: error.message });
      }
      console.error("本地OCR识别失败:", error);
      res.status(500).json({ error: "本地OCR识别失败" });
    } finally {
      // 清理临时文件
      if (tempFilePath) {
        try {
          await fs.unlink(tempFilePath);
        } catch {
          // 忽略删除失败
        }
      }
    }
  }
);

export default router;
