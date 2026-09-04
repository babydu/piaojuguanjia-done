import express, { type Request, type Response } from 'express';
import multer from 'multer';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';
import { authMiddleware } from '../middleware/auth.js';
import { globalStorage } from '../storage/global-storage.js';
import { getConfiguredStorageKey } from '../storage/storage-key.js';
import { uploadLimiter } from '../middleware/rate-limit.js';

const router = express.Router();

// 允许的处理模式白名单
const ALLOWED_MODES = ['auto', 'enhance', 'binarize', 'original', 'document', 'skip'] as const;
type ProcessMode = typeof ALLOWED_MODES[number];

// 允许的命令白名单
const ALLOWED_COMMANDS = ['process', 'transform', 'detect_edges', 'get_size'] as const;
type CommandType = typeof ALLOWED_COMMANDS[number];

// 配置 multer 用于文件上传
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
const MAX_BASE64_IMAGE_BYTES = 20 * 1024 * 1024;

const upload = multer({
  dest: '/tmp/image_processor/',
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    callback(null, ALLOWED_IMAGE_TYPES.has(file.mimetype));
  },
});

// 使用全局 S3 存储实例（已在 index.ts 启动时验证配置）
const storage = globalStorage;

interface ProcessResult {
  success: boolean;
  image?: string;
  error?: string;
  edges_detected?: boolean;
  edges?: number[][];
  original_size?: { width: number; height: number };
  processed_size?: { width: number; height: number };
  size?: { width: number; height: number };
  info?: {
    best_strategy?: string;
    confidence?: number;
    all_strategies?: Array<{
      strategy: string;
      score: number;
      success: boolean;
    }>;
  };
}

/**
 * 验证处理模式是否合法
 */
function validateMode(mode: string): ProcessMode {
  if (ALLOWED_MODES.includes(mode as ProcessMode)) {
    return mode as ProcessMode;
  }
  return 'auto'; // 默认值
}

/**
 * 验证命令是否合法
 */
function validateCommand(cmd: string): CommandType | null {
  if (ALLOWED_COMMANDS.includes(cmd as CommandType)) {
    return cmd as CommandType;
  }
  return null;
}

async function decodeBase64Image(value: unknown): Promise<Buffer> {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Invalid image data');
  }

  const commaIndex = value.indexOf(',');
  const base64Data = commaIndex >= 0 ? value.slice(commaIndex + 1) : value;
  if (base64Data.length > Math.ceil(MAX_BASE64_IMAGE_BYTES * 4 / 3) + 4096 || !/^[A-Za-z0-9+/\s]+=*$/.test(base64Data)) {
    throw new Error('Image data exceeds the allowed limit');
  }

  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_BASE64_IMAGE_BYTES) {
    throw new Error('Image data exceeds the allowed limit');
  }

  const metadata = await sharp(buffer).metadata();
  if (!metadata.format || !['jpeg', 'png', 'webp', 'heif', 'avif'].includes(metadata.format)) {
    throw new Error('Unsupported image format');
  }
  return buffer;
}

/**
 * 验证文件路径是否安全（防止路径遍历攻击）
 */
function validateFilePath(filePath: string): boolean {
  // 检查路径遍历攻击
  if (filePath.includes('..') || filePath.includes('~')) {
    return false;
  }
  // 检查是否是绝对路径且在 /tmp 目录下
  const resolvedPath = path.resolve(filePath);
  return resolvedPath.startsWith('/tmp/');
}

/**
 * 执行新的文档扫描器脚本（使用 spawn 避免 shell 注入）
 */
async function runDocumentScanner(args: string[]): Promise<ProcessResult> {
  // 验证命令
  const command = args[0];
  if (!validateCommand(command)) {
    return { success: false, error: 'Invalid command' };
  }

  // 验证文件路径（第二个参数）
  if (args[1] && !validateFilePath(args[1])) {
    return { success: false, error: 'Invalid file path' };
  }

  // 构建安全的参数数组
  // 不同命令的参数顺序：
  // - process: [command, path, mode]
  // - transform: [command, path, points_json]
  // - detect_edges: [command, path]
  // 注意：Python 脚本使用连字符命令，需要转换
  let safeArgs: string[];
  
  // 命令名转换映射（前端/后端使用下划线，Python 脚本使用连字符）
  const pythonCommand = command === 'detect_edges' ? 'detect-edges' : command;

  if (command === 'transform') {
    // transform 命令：[command, path, points_json]
    safeArgs = [pythonCommand, args[1] || ''];
    if (args[3]) {
      try {
        const points = JSON.parse(args[3]);
        if (Array.isArray(points) && points.length === 4) {
          safeArgs.push(JSON.stringify(points));
        } else {
          return { success: false, error: 'Points must be an array of 4 corners' };
        }
      } catch {
        return { success: false, error: 'Invalid points format' };
      }
    } else {
      return { success: false, error: 'Transform requires points parameter' };
    }
  } else if (command === 'process') {
    // process 命令：[command, path, mode]
    const mode = validateMode(args[2] || 'auto');
    safeArgs = [pythonCommand, args[1] || '', mode];
  } else {
    // detect_edges 等其他命令：[command, path]
    safeArgs = [pythonCommand, args[1] || ''];
  }

  const scriptPath = path.join(process.cwd(), 'scripts/document_scanner.py');
  
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    
    // 使用 spawn 不通过 shell 执行，避免命令注入
    const childProcess = spawn('python3', [scriptPath, ...safeArgs], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    
    childProcess.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    childProcess.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    childProcess.on('close', (code) => {
      if (stderr && !stderr.includes('warning')) {
        console.error('Document scanner stderr:', stderr);
      }
      
      if (code === 0 && stdout) {
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve({ success: false, error: 'Invalid JSON output' });
        }
      } else {
        // 回退到旧的图像处理器
        const oldScriptPath = path.join(process.cwd(), 'scripts/image_processor.py');
        const fallbackProcess = spawn('python3', [oldScriptPath, ...safeArgs], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        
        let fallbackStdout = '';
        let fallbackStderr = '';
        
        fallbackProcess.stdout.on('data', (data) => {
          fallbackStdout += data.toString();
        });
        
        fallbackProcess.stderr.on('data', (data) => {
          fallbackStderr += data.toString();
        });
        
        fallbackProcess.on('close', (fallbackCode) => {
          if (fallbackCode === 0 && fallbackStdout) {
            try {
              resolve(JSON.parse(fallbackStdout));
            } catch {
              resolve({ success: false, error: 'Invalid JSON output from fallback' });
            }
          } else {
              console.error('Document scanner failed:', stderr || fallbackStderr || 'unknown error');
              resolve({ success: false, error: 'Document scanning failed' });
          }
        });
        
        fallbackProcess.on('error', () => {
          resolve({ success: false, error: 'Failed to run fallback processor' });
        });
      }
    });
    
    childProcess.on('error', () => {
      resolve({ success: false, error: 'Failed to run document scanner' });
    });
  });
}

/**
 * 执行图像处理脚本（兼容旧接口）
 */
async function runImageProcessor(args: string[]): Promise<ProcessResult> {
  return runDocumentScanner(args);
}

/**
 * 将处理后的图片上传到对象存储
 */
async function uploadProcessedImage(buffer: Buffer, prefix: string): Promise<{ url: string; key: string }> {
  const key = `${prefix}/${Date.now()}.jpg`;
  
  const uploadedFileKey = await storage.uploadFile({
    fileContent: buffer,
    fileName: key,
    contentType: 'image/jpeg',
  });
  const fileKey = getConfiguredStorageKey(uploadedFileKey);
  if (!fileKey) throw new Error('对象存储返回了无效的文件 key');

  const signedUrl = await storage.generatePresignedUrl({
    key: fileKey,
    expireTime: 2592000,
  });

  return { url: signedUrl, key: fileKey };
}

/**
 * POST /api/v1/image/process
 * 处理票据图片
 * 
 * Body (multipart/form-data):
 * - image: 图片文件
 * - mode: 处理模式 (auto/enhance/binarize)
 */
router.post('/process', authMiddleware, uploadLimiter, upload.single('image'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const mode = req.body.mode || 'auto';
    const inputPath = req.file.path;

    console.log(`Processing image: ${inputPath}, mode: ${mode}`);

    // 调用 Python 脚本处理图片
    const result = await runImageProcessor(['process', inputPath, mode]);

    // 清理临时文件
    try {
      fs.unlinkSync(inputPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Image processing failed' });
    }

    // 将处理后的图片上传到对象存储
    if (result.image) {
      const buffer = Buffer.from(result.image, 'base64');
      const { url, key } = await uploadProcessedImage(buffer, `processed/${req.userId}`);
      
      return res.json({
        success: true,
        url,
        key,
        edgesDetected: result.edges_detected || false,
        edges: result.edges,
        originalSize: result.original_size,
        processedSize: result.processed_size
      });
    }

    return res.status(500).json({ error: 'No processed image returned' });
  } catch (error: any) {
    console.error('Image processing error:', error);
    return res.status(500).json({ error: 'Image processing failed' });
  }
});

/**
 * POST /api/v1/image/transform
 * 使用指定四个点进行透视矫正
 * 
 * Body (multipart/form-data):
 * - image: 图片文件
 * - points: 四个角点的 JSON 字符串 [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]
 */
router.post('/transform', authMiddleware, uploadLimiter, upload.single('image'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    if (!req.body.points) {
      return res.status(400).json({ error: 'No points provided' });
    }

    const inputPath = req.file.path;
    let points;
    
    try {
      points = JSON.parse(req.body.points);
    } catch (e) {
      return res.status(400).json({ error: 'Invalid points format' });
    }

    console.log(`Transforming image with points:`, points);

    // 调用 Python 脚本进行透视矫正
    // 注意：参数顺序为 [command, filePath, mode, points]
    const result = await runImageProcessor([
      'transform', 
      inputPath, 
      '',  // mode 参数为空（transform 不需要 mode）
      JSON.stringify(points)
    ]);

    // 清理临时文件
    try {
      fs.unlinkSync(inputPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Image transformation failed' });
    }

    // 将处理后的图片上传到对象存储
    if (result.image) {
      const buffer = Buffer.from(result.image, 'base64');
      const { url, key } = await uploadProcessedImage(buffer, 'transformed');
      
      return res.json({
        success: true,
        url,
        key,
        originalSize: result.original_size,
        processedSize: result.processed_size
      });
    }

    return res.status(500).json({ error: 'No transformed image returned' });
  } catch (error: any) {
    console.error('Image transformation error:', error);
    return res.status(500).json({ error: 'Image transformation failed' });
  }
});

/**
 * POST /api/v1/image/base64-process
 * 使用 Base64 图片进行处理（适用于前端直接传递）
 * 
 * Body:
 * - image: Base64 编码的图片（可含 data:image/xxx;base64, 前缀）
 * - mode: 处理模式 (auto/enhance/binarize)
 */
router.post('/base64-process', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  try {
    const { image, mode = 'auto' } = req.body;

    if (!image) {
      return res.status(400).json({ error: 'No image data provided' });
    }

    // 将 Base64 保存为临时文件
    const buffer = await decodeBase64Image(image);
    const tempPath = `/tmp/image_processor/${Date.now()}_input.jpg`;
    
    // 确保目录存在
    const dir = path.dirname(tempPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    fs.writeFileSync(tempPath, buffer);

    console.log(`Processing base64 image, mode: ${mode}`);

    // 调用 Python 脚本处理图片
    const result = await runImageProcessor(['process', tempPath, mode]);

    // 清理临时文件
    try {
      fs.unlinkSync(tempPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Image processing failed' });
    }

    // 将处理后的图片上传到对象存储
    if (result.image) {
      const processedBuffer = Buffer.from(result.image, 'base64');
      const { url, key } = await uploadProcessedImage(processedBuffer, 'processed');
      
      return res.json({
        success: true,
        url,
        key,
        edgesDetected: result.edges_detected || false,
        edges: result.edges,
        originalSize: result.original_size,
        processedSize: result.processed_size
      });
    }

    return res.status(500).json({ error: 'No processed image returned' });
  } catch (error: any) {
    console.error('Base64 image processing error:', error);
    return res.status(500).json({ error: 'Image processing failed' });
  }
});

/**
 * POST /api/v1/image/detect-edges
 * 仅检测图片边缘（不进行透视矫正）
 * 
 * Body (multipart/form-data):
 * - image: 图片文件
 */
router.post('/detect-edges', authMiddleware, uploadLimiter, upload.single('image'), async (req: Request, res: Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const inputPath = req.file.path;

    console.log(`Detecting edges for: ${inputPath}`);

    // 使用 detect_edges 命令检测边缘
    const result = await runImageProcessor(['detect_edges', inputPath]);

    // 清理临时文件
    try {
      fs.unlinkSync(inputPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Edge detection failed' });
    }

    return res.json({
      success: true,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size
    });
  } catch (error: any) {
    console.error('Edge detection error:', error);
    return res.status(500).json({ error: 'Edge detection failed' });
  }
});

/**
 * POST /api/v1/image/base64-detect-edges
 * 使用 Base64 图片进行边缘检测（仅返回边框坐标，不处理图片）
 * 
 * Body:
 * - image: Base64 编码的图片（可含 data:image/xxx;base64, 前缀）
 */
router.post('/base64-detect-edges', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  try {
    const { image } = req.body;

    if (!image) {
      return res.status(400).json({ error: 'No image data provided' });
    }

    // 将 Base64 保存为临时文件
    const buffer = await decodeBase64Image(image);
    const tempPath = `/tmp/image_processor/${Date.now()}_detect.jpg`;
    
    // 确保目录存在
    const dir = path.dirname(tempPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    fs.writeFileSync(tempPath, buffer);

    console.log(`[Scanner] Detecting edges for base64 image`);

    // 使用 detect_edges 命令进行边缘检测
    const result = await runDocumentScanner(['detect_edges', tempPath]);

    // 清理临时文件
    try {
      fs.unlinkSync(tempPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Edge detection failed' });
    }

    return res.json({
      success: true,
      edgesDetected: result.edges_detected || false,
      edges: result.edges,
      originalSize: result.original_size,
      info: result.info,
    });
  } catch (error: any) {
    console.error('Base64 edge detection error:', error);
    return res.status(500).json({ error: 'Edge detection failed' });
  }
});

/**
 * POST /api/v1/image/base64-transform
 * 使用用户确认的四点坐标进行透视矫正
 * 
 * Body:
 * - image: Base64 编码的图片
 * - points: 四个角点的数组 [[x1,y1], [x2,y2], [x3,y3], [x4,y4]]
 *           支持相对坐标（0-1 范围）或像素坐标
 * - useRelativeCoords: 可选，如果为 true，points 被视为相对坐标
 */
router.post('/base64-transform', authMiddleware, uploadLimiter, async (req: Request, res: Response) => {
  try {
    const { image, points, useRelativeCoords } = req.body;

    if (!image) {
      return res.status(400).json({ error: 'No image data provided' });
    }

    if (!points || !Array.isArray(points) || points.length !== 4) {
      return res.status(400).json({ error: 'Invalid points: need 4 corner points' });
    }

    // 将 Base64 保存为临时文件
    const buffer = await decodeBase64Image(image);
    const tempPath = `/tmp/image_processor/${Date.now()}_transform.jpg`;
    
    // 确保目录存在
    const dir = path.dirname(tempPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    fs.writeFileSync(tempPath, buffer);

    // 如果使用相对坐标，需要获取图片尺寸并转换为像素坐标
    let pixelPoints = points;
    if (useRelativeCoords) {
      // 获取图片尺寸
      const sizeResult = await runImageProcessor(['get_size', tempPath]);
      if (sizeResult.success && sizeResult.size) {
        const { width, height } = sizeResult.size;
        pixelPoints = points.map(([x, y]) => [
          Math.round(x * width),
          Math.round(y * height)
        ]);
        console.log(`[Transform] 相对坐标转像素: ${width}x${height}`, points, '->', pixelPoints);
      } else {
        console.warn('[Transform] 无法获取图片尺寸，使用原始坐标');
      }
    }

    console.log(`Transforming image with points:`, pixelPoints);

    // 调用 Python 脚本进行透视矫正
    // 参数顺序：[command, filePath, mode, points]
    const result = await runImageProcessor([
      'transform', 
      tempPath, 
      '',  // mode 参数为空（transform 不需要 mode）
      JSON.stringify(pixelPoints)
    ]);

    // 清理临时文件
    try {
      fs.unlinkSync(tempPath);
    } catch (e) {
      console.error('Failed to cleanup temp file:', e);
    }

    if (!result.success) {
      return res.status(422).json({ error: 'Image transformation failed' });
    }

    // 将处理后的图片上传到对象存储
    if (result.image) {
      const processedBuffer = Buffer.from(result.image, 'base64');
      const { url, key } = await uploadProcessedImage(processedBuffer, 'transformed');
      
      return res.json({
        success: true,
        url,
        key,
        originalSize: result.original_size,
        processedSize: result.processed_size
      });
    }

    return res.status(500).json({ error: 'No transformed image returned' });
  } catch (error: any) {
    console.error('Base64 transform error:', error);
    return res.status(500).json({ error: 'Image transformation failed' });
  }
});

export default router;
