import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import multer from 'multer';
import { getAuthenticatedUserId } from '../middleware/auth.js';
import { globalStorage } from '../storage/global-storage.js';
import { getConfiguredStorageKey } from '../storage/storage-key.js';
import { getPool } from '../storage/database/postgres-client.js';
import {
  recordUploadedObject,
  StorageQuotaExceededError,
} from '../storage/object-lifecycle.js';
import { inspectImageBuffer, ImageValidationError } from '../utils/image-security.js';

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

export const uploadTicketImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`不支持的文件类型: ${file.mimetype}`));
    }
  },
});

export async function uploadImageHandler(req: Request, res: Response): Promise<void> {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!req.file) {
      res.status(400).json({ error: '请选择图片' });
      return;
    }

    const { buffer, originalname, mimetype } = req.file;
    await inspectImageBuffer(buffer, mimetype);
    const safeOriginalName = originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileName = `tickets/${userId}/${randomUUID()}_${safeOriginalName}`;

    const uploadedImageKey = await globalStorage.uploadFile({
      fileContent: buffer,
      fileName,
      contentType: mimetype,
    });
    const imageKey = getConfiguredStorageKey(uploadedImageKey);
    if (!imageKey || imageKey !== fileName) throw new Error('对象存储返回了无效的文件 key');

    try {
      await recordUploadedObject(getPool(), userId, imageKey, buffer.length, mimetype);
    } catch (error) {
      await globalStorage.deleteFile({ fileKey: imageKey }).catch(() => undefined);
      throw error;
    }

    const signedUrl = await globalStorage.generatePresignedUrl({
      key: imageKey,
      expireTime: 2592000,
    });

    res.json({
      success: true,
      url: signedUrl,
      key: imageKey,
      thumbnailKey: imageKey,
    });
  } catch (error) {
    if (error instanceof ImageValidationError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof StorageQuotaExceededError) {
      res.status(413).json({ error: '存储空间不足' });
      return;
    }
    console.error('上传图片失败:', error);
    res.status(500).json({ error: '上传图片失败' });
  }
}
