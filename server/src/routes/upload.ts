import express, { type Request, type Response } from "express";
import multer from "multer";
import { authMiddleware, getAuthenticatedUserId } from "../middleware/auth.js";
import { globalStorage } from "../storage/global-storage.js";
import { getConfiguredStorageKey } from "../storage/storage-key.js";
import { uploadLimiter } from "../middleware/rate-limit.js";
import { getPool } from "../storage/database/postgres-client.js";
import { recordUploadedObject, StorageQuotaExceededError } from "../storage/object-lifecycle.js";
import { inspectImageBuffer, ImageValidationError } from "../utils/image-security.js";

const router = express.Router();

// 允许的文件类型（图片和常见文档）
const ALLOWED_FILE_TYPES = [
  // 图片
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  // 文档
  'application/pdf',
  'application/msword', // .doc
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
];

const isAllowedDocument = (buffer: Buffer, mimetype: string): boolean => {
  if (mimetype === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mimetype === 'application/msword') {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  }
  if (mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  }
  return false;
};

// 文件类型验证中间件
const fileTypeValidator = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: '请选择文件' });
  }
  if (!ALLOWED_FILE_TYPES.includes(req.file.mimetype)) {
    return res.status(400).json({ 
      success: false, 
      error: `不支持的文件类型: ${req.file.mimetype}` 
    });
  }
  next();
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_FILE_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`不支持的文件类型: ${file.mimetype}`));
    }
  },
});

// 使用全局 S3 存储实例（已在 index.ts 启动时验证配置）
const storage = globalStorage;

/**
 * 通用文件上传接口
 * POST /api/v1/upload
 * Body: FormData { file: File }
 * Returns: { success: true, url: string, key: string }
 */
router.post("/", authMiddleware, uploadLimiter, upload.single("file"), fileTypeValidator, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    if (!req.file) {
      return res.status(400).json({ error: "请选择文件" });
    }

    const { buffer, originalname, mimetype } = req.file;
    if (mimetype.startsWith('image/')) {
      try {
        await inspectImageBuffer(buffer, mimetype);
      } catch (error) {
        if (error instanceof ImageValidationError) {
          return res.status(400).json({ error: "图片内容无效或超出资源限制" });
        }
        throw error;
      }
    } else if (!isAllowedDocument(buffer, mimetype)) {
      return res.status(400).json({ error: "文档内容与声明格式不符" });
    }
    const safeOriginalName = originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileName = `uploads/${userId}/${Date.now()}_${safeOriginalName}`;

    // 上传到对象存储
    const uploadedFileKey = await storage.uploadFile({
      fileContent: buffer,
      fileName,
      contentType: mimetype,
    });
    const fileKey = getConfiguredStorageKey(uploadedFileKey);
    if (!fileKey) throw new Error("对象存储返回了无效的文件 key");

    try {
      await recordUploadedObject(getPool(), userId, fileKey, buffer.length, mimetype);
    } catch (error) {
      const storage = globalStorage as unknown as {
        deleteFile?: (input: { fileKey: string }) => Promise<boolean>;
        deleteObject?: (input: { fileKey: string }) => Promise<boolean>;
      };
      const deleteFile = storage.deleteFile || storage.deleteObject;
      if (deleteFile) await deleteFile.call(storage, { fileKey }).catch(() => false);
      if (error instanceof StorageQuotaExceededError) {
        return res.status(413).json({ error: "存储空间不足" });
      }
      throw error;
    }

    const signedUrl = await storage.generatePresignedUrl({
      key: fileKey,
      expireTime: 2592000,
    });

    console.log(`File uploaded successfully: ${fileKey}`);

    // 返回文件key和签名URL
    res.json({
      success: true,
      url: signedUrl,  // 前端展示用的签名URL
      key: fileKey,    // 持久化存储用的key
    });
  } catch (error) {
    console.error("上传文件失败:", error);
    res.status(500).json({ error: "上传文件失败" });
  }
});

export default router;
