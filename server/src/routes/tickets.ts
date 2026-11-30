import express, { type Request, type Response } from "express";
import multer from "multer";
import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware, getAuthenticatedUserId, getUserPreferences } from "../middleware/auth.js";
import { globalStorage } from "../storage/global-storage.js";
import { getConfiguredStorageKey } from "../storage/storage-key.js";
import { uploadLimiter } from "../middleware/rate-limit.js";
import { getPool } from "../storage/database/postgres-client.js";
import { linkTicketStorageObjects, recordUploadedObject, refreshUserStorageUsage, StorageQuotaExceededError } from '../storage/object-lifecycle.js';
import { inspectImageBuffer, ImageValidationError } from '../utils/image-security.js';
import { hasValidPrivacyAccess, requirePrivacyAccess } from '../services/privacy-access.js';

console.log('[TICKETS] tickets.ts 模块已加载，路由定义加载中...');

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

// 使用全局 S3 存储实例（已在 index.ts 启动时验证配置）
const storage = globalStorage;

// 辅助函数：为图片key生成签名URL
// 注意：这个函数在票据列表接口中被高频调用，日志已优化为 debug 级别
async function getSignedImageUrl(key: string): Promise<string> {
  try {
    const storageKey = getConfiguredStorageKey(key);
    if (!storageKey) {
      console.warn("[Storage] 已拒绝未配置对象存储的历史图片引用");
      return "";
    }

    // 生成签名URL，有效期30天
    const result = await storage.generatePresignedUrl({
      key: storageKey,
      expireTime: 2592000,
    });
    return result;
  } catch (error) {
    console.error('[getSignedImageUrl] 生成签名URL失败:', error);
    return "";
  }
}

// 辅助函数：批量处理图片URL（优化：并行获取签名URL）
async function processImageUrls(images: any[]): Promise<any[]> {
  if (!images || images.length === 0) return [];
  
  // 预获取所有签名URL（并行）
  const urlPromises = images.map(img => getSignedImageUrl(img.url));
  const thumbnailPromises = images.map(img => getSignedImageUrl(img.thumbnail_url || img.url));
  
  const [urls, thumbnailUrls] = await Promise.all([
    Promise.all(urlPromises),
    Promise.all(thumbnailPromises)
  ]);
  
  // 组装结果
  return images
    .map((img, index) => ({
      ...img,
      url: urls[index],
      thumbnailUrl: thumbnailUrls[index],
    }))
    .filter((img) => Boolean(img.url));
}

/**
 * 上传图片（票据专用）
 * POST /api/v1/tickets/upload-image
 * Body: FormData { file: File }
 */
router.post("/upload-image", authMiddleware, uploadLimiter, upload.single("file"), async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    if (!req.file) {
      return res.status(400).json({ error: "请选择图片" });
    }

    const { buffer, originalname, mimetype } = req.file;
    await inspectImageBuffer(buffer, mimetype);
    const safeOriginalName = originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileName = `tickets/${userId}/${randomUUID()}_${safeOriginalName}`;

    // 上传到对象存储
    const uploadedImageKey = await storage.uploadFile({
      fileContent: buffer,
      fileName,
      contentType: mimetype,
    });
    const imageKey = getConfiguredStorageKey(uploadedImageKey);
    if (!imageKey || imageKey !== fileName) throw new Error("对象存储返回了无效的文件 key");
    try {
      await recordUploadedObject(getPool(), userId, imageKey, buffer.length, mimetype);
    } catch (error) {
      await storage.deleteFile({ fileKey: imageKey }).catch(() => undefined);
      throw error;
    }

    // 生成签名 URL 用于前端展示
    const signedUrl = await storage.generatePresignedUrl({
      key: imageKey,
      expireTime: 2592000, // 30天
    });

    res.json({
      success: true,
      url: signedUrl,      // 可访问的签名 URL
      key: imageKey,       // 存储 key（用于更新/删除）
      thumbnailKey: imageKey,
    });
  } catch (error) {
    if (error instanceof ImageValidationError) {
      return res.status(400).json({ error: error.message });
    }
    if (error instanceof StorageQuotaExceededError) {
      return res.status(413).json({ error: "存储空间不足" });
    }
    console.error("上传图片失败:", error);
    res.status(500).json({ error: "上传图片失败" });
  }
});

/**
 * 创建票据
 * POST /api/v1/tickets
 * Body: { 
 *   title, summary?, ocrText?, collectionId?, location?, ticketDate?, expiryDate?, notes?, isPrivate?, 
 *   tagIds?: string[], tagNames?: string[], 
 *   imageUrls?: string[],  // 图片key数组
 *   deviceId?: string      // 创建设备ID
 * }
 */
router.post("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { 
      title, summary, ocrText, collectionId, location, ticketDate, expiryDate, notes, isPrivate, 
      tagIds, tagNames, 
      imageUrls,
       imageKeys: requestedImageKeys,
      deviceId
    } = req.body;

    if (typeof title !== "string" || !title.trim() || title.trim().length > 200) {
      return res.status(400).json({ error: "票据标题需为 1 至 200 个字符" });
    }

    if (
      (summary && (typeof summary !== "string" || summary.length > 5000)) ||
      (ocrText && (typeof ocrText !== "string" || ocrText.length > 20000)) ||
      (notes && (typeof notes !== "string" || notes.length > 10000))
    ) {
      return res.status(400).json({ error: "票据文本内容超出允许长度" });
    }

    const suppliedImageRefs = Array.isArray(requestedImageKeys) && requestedImageKeys.length > 0
      ? requestedImageKeys
      : Array.isArray(imageUrls) ? imageUrls : [];
    const imageRefs = suppliedImageRefs
      .filter((value): value is string => typeof value === "string" && value.length > 0)
      .map(getConfiguredStorageKey);

    if (imageRefs.length === 0 || imageRefs.some((value) => value === null)) {
      return res.status(400).json({ error: "请至少上传一张图片" });
    }
    const imageKeys = imageRefs as string[];
    if (imageKeys.length > 10 || imageKeys.some((value) => value.length > 1024)) {
      return res.status(400).json({ error: "每张票据最多支持 10 张有效图片" });
    }
    const ownedImagePrefixes = [`tickets/${userId}/`, `processed/${userId}/`, `transformed/${userId}/`];
    if (imageKeys.some((key) => !ownedImagePrefixes.some((prefix) => key.startsWith(prefix)))) {
      return res.status(403).json({ error: "图片归属与当前用户不匹配" });
    }

    // 日期格式验证与规范化函数
    const validateAndNormalizeDate = (dateStr: string, fieldName: string): { error?: string; date?: string } => {
      if (!dateStr) return { date: undefined };
      
      // 尝试解析多种日期格式
      const cleanStr = dateStr.trim();
      
      // ISO 格式 (YYYY-MM-DDTHH:mm:ss)
      if (/^\d{4}-\d{2}-\d{2}T/.test(cleanStr)) {
        return { date: cleanStr.split('T')[0] };
      }
      
      // YYYY-MM-DD 或 YYYY-M-D 格式
      const dashMatch = cleanStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (dashMatch) {
        const [, year, month, day] = dashMatch;
        return { date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
      }
      
      // YYYY/MM/DD 或 YYYY/M/D 格式
      const slashMatch = cleanStr.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
      if (slashMatch) {
        const [, year, month, day] = slashMatch;
        return { date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
      }
      
      // 尝试 Date.parse 解析
      const parsed = Date.parse(cleanStr);
      if (!isNaN(parsed)) {
        const date = new Date(parsed);
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        // 检查年份是否合理（1900-2100）
        if (year >= 1900 && year <= 2100) {
          return { date: `${year}-${month}-${day}` };
        }
      }
      
      return { error: `${fieldName}格式无效，请使用 YYYY-MM-DD 格式` };
    };

    // 验证并格式化日期
    let formattedTicketDate: string | null = null;
    let formattedExpiryDate: string | null = null;
    
    if (ticketDate) {
      const result = validateAndNormalizeDate(ticketDate, '票据日期');
      if (result.error) {
        return res.status(400).json({ error: result.error });
      }
      formattedTicketDate = result.date || null;
    }
    
    if (expiryDate) {
      const result = validateAndNormalizeDate(expiryDate, '到期日期');
      if (result.error) {
        return res.status(400).json({ error: result.error });
      }
      formattedExpiryDate = result.date || null;
    }

    const requestedTagIds = Array.isArray(tagIds)
      ? [...new Set(tagIds.filter((tagId): tagId is string => typeof tagId === "string"))]
      : [];
    const uniqueTagNames = Array.isArray(tagNames)
      ? [...new Set(tagNames.filter((name): name is string => typeof name === "string").map((name) => name.trim()).filter(Boolean))]
      : [];
    if (requestedTagIds.length > 20 || uniqueTagNames.length > 20 || uniqueTagNames.some((name) => name.length > 100)) {
      return res.status(400).json({ error: "标签数量或名称长度超出限制" });
    }
    if (collectionId !== undefined && collectionId !== null && typeof collectionId !== "string") {
      return res.status(400).json({ error: "合集参数无效" });
    }

    const pool = getPool();
    const transaction = await pool.connect();
    let ticket: any;
    let createdTags: Array<{ id: string; name: string }> = [];
    const imageRecords = imageKeys.map((url: string, index: number) => ({
      ticket_id: "", url, thumbnail_url: url, sort_order: index,
    }));
    try {
      await transaction.query("BEGIN");
      const { rows: quotas } = await transaction.query(
        "SELECT preferences, ticket_limit FROM users WHERE id = $1 FOR UPDATE", [userId],
      );
      if (quotas.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(401).json({ error: "用户不存在" });
      }
      const preferences = quotas[0].preferences || {};
      if (preferences.cloudBackup !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先在设置中开启云端备份后再保存到云端" });
      }
      if (isPrivate === true && !hasValidPrivacyAccess(req)) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
      }
      if (isPrivate === true && preferences.allowPrivateCloudStorage !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
      }
      const { rows: counts } = await transaction.query(
        "SELECT COUNT(*)::int AS count FROM tickets WHERE user_id = $1", [userId],
      );
      if (quotas[0].ticket_limit >= 0 && counts[0].count >= quotas[0].ticket_limit) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "已达到当前会员等级的票据数量上限" });
      }
      if (collectionId) {
        const { rowCount } = await transaction.query(
          "SELECT 1 FROM collections WHERE id = $1 AND user_id = $2", [collectionId, userId],
        );
        if (rowCount !== 1) {
          await transaction.query("ROLLBACK");
          return res.status(400).json({ error: "所选合集不存在或无权访问" });
        }
      }
      if (requestedTagIds.length > 0) {
        const { rowCount } = await transaction.query(
          "SELECT 1 FROM tags WHERE user_id = $1 AND id = ANY($2::text[])", [userId, requestedTagIds],
        );
        if (rowCount !== requestedTagIds.length) {
          await transaction.query("ROLLBACK");
          return res.status(400).json({ error: "标签不存在或无权访问" });
        }
      }
      const { rows: inserted } = await transaction.query(
        `INSERT INTO tickets
           (title, summary, ocr_text, collection_id, location, ticket_date, expiry_date,
            notes, is_private, device_id, is_cloud_synced, user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11) RETURNING *`,
        [title.trim(), summary || null, ocrText || null, collectionId || null, location || null,
         formattedTicketDate, formattedExpiryDate, notes || null, isPrivate === true, deviceId || null, userId],
      );
      ticket = inserted[0];
      imageRecords.forEach((record) => { record.ticket_id = ticket.id; });
      await transaction.query(
        `INSERT INTO images (ticket_id, user_id, url, thumbnail_url, sort_order)
         SELECT ticket_id, $2::varchar, url, thumbnail_url, sort_order FROM jsonb_to_recordset($1::jsonb)
           AS record(ticket_id text, url text, thumbnail_url text, sort_order int)`,
        [JSON.stringify(imageRecords), userId],
      );
      await linkTicketStorageObjects(transaction, ticket.id, userId, imageKeys);

      const finalTagIds = [...requestedTagIds];
      for (const name of uniqueTagNames) {
        const { rows: tags } = await transaction.query(
          `INSERT INTO tags (name, user_id) VALUES ($1, $2)
           ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
          [name, userId],
        );
        if (!finalTagIds.includes(tags[0].id)) finalTagIds.push(tags[0].id);
      }
      if (finalTagIds.length > 20) throw new Error("标签数量超出限制");
      if (finalTagIds.length > 0) {
        await transaction.query(
          `INSERT INTO ticket_tags (ticket_id, tag_id, user_id)
           SELECT $1, id, $2::varchar FROM tags WHERE id = ANY($3::text[]) AND user_id = $2
           ON CONFLICT DO NOTHING`,
          [ticket.id, userId, finalTagIds],
        );
        const { rows } = await transaction.query(
          "SELECT id, name FROM tags WHERE user_id = $1 AND id = ANY($2::text[])", [userId, finalTagIds],
        );
        createdTags = rows;
      }
      await refreshUserStorageUsage(transaction, userId);
      await transaction.query("COMMIT");
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }

    // Only object keys are persisted. Presigned URLs expire and are created on reads.
    const client = getSupabaseClient();

    res.json({
      success: true,
      ticket: {
        id: ticket.id,
        title: ticket.title,
        summary: ticket.summary,
        ocrText: ticket.ocr_text,
        collectionId: ticket.collection_id,
        location: ticket.location,
        ticketDate: ticket.ticket_date,
        expiryDate: ticket.expiry_date,
        notes: ticket.notes,
        isPrivate: ticket.is_private,
        deviceId: ticket.device_id,
        isCloudSynced: ticket.is_cloud_synced,
        createdAt: ticket.created_at,
        images: await processImageUrls(imageRecords.map((img, index) => ({
          id: `${ticket.id}_${index}`,
          ...img,
        }))),
        tags: createdTags || [],
      },
    });
  } catch (error) {
    console.error("创建票据失败:", error);
    res.status(500).json({ error: "创建票据失败" });
  }
});

/**
 * 获取票据列表
 * GET /api/v1/tickets
 * Query: tagId?, collectionId?, sort?, deviceId?
 */
router.get("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { tagId, collectionId, sort = 'newest' } = req.query;
    const client = getSupabaseClient();

    // 获取用户设置，判断云端存储和私密票据云端存储设置（使用请求级缓存）
    const preferences = await getUserPreferences(req, client);
    const cloudBackup = preferences?.cloudBackup === true;
    const allowPrivateCloudStorage = preferences?.allowPrivateCloudStorage === true;

    if (!cloudBackup) {
      return res.json({ success: true, tickets: [] });
    }

    // 使用原生 SQL 查询票据及其关联数据（PostgreSQL 客户端不支持嵌套关系查询）
    // 构建基础查询条件
    const conditions: string[] = [`t.user_id = $1`];
    const params: any[] = [userId];
    let paramIndex = 2;

    // 排除回收站中的票据
    conditions.push(`t.id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $1)`);

    // 云端存储授权与本次隐私箱解锁必须同时成立，不能信任客户端自报的 deviceId。
    if (!allowPrivateCloudStorage || !hasValidPrivacyAccess(req)) {
      conditions.push("t.is_private = false");
    }

    // 按标签过滤
    if (tagId) {
      conditions.push(`t.id IN (SELECT ticket_id FROM ticket_tags WHERE tag_id = $${paramIndex})`);
      params.push(tagId);
      paramIndex++;
    }

    // 按集合格过滤
    if (collectionId) {
      conditions.push(`t.collection_id = $${paramIndex}`);
      params.push(collectionId);
      paramIndex++;
    }

    // 排序
    const orderDirection = sort === 'oldest' ? 'ASC' : 'DESC';

    // 构建原生 SQL 查询
    const ticketsSql = `
      SELECT 
        t.id,
        t.title,
        t.summary,
        t.ocr_text,
        t.collection_id as ticket_collection_id,
        t.location,
        t.ticket_date,
        t.expiry_date,
        t.notes,
        t.is_private,
        t.device_id,
        t.is_cloud_synced,
        t.created_at,
        c.id as collection_id,
        c.name as collection_name
      FROM tickets t
      LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.created_at ${orderDirection}
    `;

    let tickets: any[] = [];
    try {
      const result = await client.raw(ticketsSql, params);
      tickets = result.rows;
    } catch (error) {
      console.error("获取票据列表失败:", error);
      return res.status(500).json({ error: "获取票据列表失败" });
    }

    const filteredTickets = tickets || [];

    if (filteredTickets.length === 0) {
      return res.json({ success: true, tickets: [] });
    }

    // 获取票据的图片
    const ticketIds = filteredTickets.map((t: any) => t.id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images i JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id WHERE i.ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id AND tg.user_id = tt.user_id
       JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
       WHERE tt.ticket_id IN (${imagesPlaceholders})`,
      ticketIds
    );

    // 优化：用 Map 存储图片和标签，将 O(n*m) 降为 O(n+m)
    const imagesMap = new Map<string, any[]>();
    const tagsMap = new Map<string, any[]>();
    
    if (allImages) {
      allImages.forEach((img: any) => {
        const list = imagesMap.get(img.ticket_id) || [];
        list.push({
          id: img.id,
          url: img.url,
          thumbnailUrl: img.thumbnail_url,
          sortOrder: img.sort_order,
        });
        imagesMap.set(img.ticket_id, list);
      });
    }
    
    if (allTicketTags) {
      allTicketTags.forEach((tt: any) => {
        const list = tagsMap.get(tt.ticket_id) || [];
        list.push({
          id: tt.tag_id,
          name: tt.tag_name,
        });
        tagsMap.set(tt.ticket_id, list);
      });
    }

    // 组装票据数据
    const formattedTickets = await Promise.all(filteredTickets.map(async (ticket: any) => {
      // O(1) 获取当前票据的图片
      const ticketImages = imagesMap.get(ticket.id) || [];
      
      // O(1) 获取当前票据的标签
      const ticketTags = tagsMap.get(ticket.id) || [];

      return {
        id: ticket.id,
        title: ticket.title,
        summary: ticket.summary,
        ocrText: ticket.ocr_text,
        collectionId: ticket.ticket_collection_id,
        location: ticket.location,
        ticketDate: ticket.ticket_date,
        expiryDate: ticket.expiry_date,
        notes: ticket.notes,
        isPrivate: ticket.is_private,
        deviceId: ticket.device_id,
        isCloudSynced: ticket.is_cloud_synced,
        createdAt: ticket.created_at,
        images: await processImageUrls(ticketImages),
        tags: ticketTags,
        // 如果票据有 collection_id，使用票据表的 collection_id（优先）
        // 只有当票据表和 collection 表都存在时才返回 collection 对象
        collection: ticket.ticket_collection_id && ticket.collection_id ? {
          id: ticket.collection_id,
          name: ticket.collection_name,
        } : null,
      };
    }));

    res.json({ success: true, tickets: formattedTickets });
  } catch (error) {
    console.error("获取票据列表失败:", error);
    res.status(500).json({ error: "获取票据列表失败" });
  }
});

/**
 * 搜索票据
 * GET /api/v1/tickets/search
 * Query: keyword?, tagId?, collectionId?, sort?
 */
router.get("/search", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { keyword, tagId, collectionId, sort = 'relevance' } = req.query;
    const client = getSupabaseClient();
    const preferences = await getUserPreferences(req, client);
    const cloudBackup = preferences?.cloudBackup === true;
    const allowPrivateCloudStorage = preferences?.allowPrivateCloudStorage === true;

    if (!cloudBackup) {
      return res.json({ success: true, tickets: [] });
    }

    // 构建查询条件
    const conditions: string[] = [`t.user_id = $1`];
    const params: any[] = [userId];
    let paramIndex = 2;

    // 排除回收站中的票据
    conditions.push(`t.id NOT IN (SELECT ticket_id FROM recycle_bin WHERE user_id = $1)`);
    if (!allowPrivateCloudStorage || !hasValidPrivacyAccess(req)) {
      conditions.push("t.is_private = false");
    }

    // Bug 4 Fix: 转义 searchTerm 中的通配符字符防止 LIKE 注入
    if (keyword && typeof keyword === 'string' && keyword.trim()) {
      // 转义 % 和 _ 这两个 SQL LIKE 通配符
      const escapedSearchTerm = keyword.trim().replace(/[%_]/g, '\\$&');
      conditions.push(`(t.title ILIKE $${paramIndex} OR t.ocr_text ILIKE $${paramIndex} OR t.location ILIKE $${paramIndex} OR t.notes ILIKE $${paramIndex})`);
      params.push(`%${escapedSearchTerm}%`);
      paramIndex++;
    }

    // 标签筛选
    if (tagId && typeof tagId === 'string') {
      conditions.push(`t.id IN (SELECT ticket_id FROM ticket_tags WHERE tag_id = $${paramIndex})`);
      params.push(tagId);
      paramIndex++;
    }

    // 合集筛选
    if (collectionId && typeof collectionId === 'string') {
      conditions.push(`t.collection_id = $${paramIndex}`);
      params.push(collectionId);
      paramIndex++;
    }

    // 排序
    const orderDirection = sort === 'oldest' ? 'ASC' : 'DESC';

    // 构建原生 SQL 查询
    const ticketsSql = `
      SELECT 
        t.id,
        t.title,
        t.summary,
        t.ocr_text,
        t.collection_id as ticket_collection_id,
        t.location,
        t.ticket_date,
        t.expiry_date,
        t.notes,
        t.is_private,
        t.created_at,
        c.id as collection_id,
        c.name as collection_name
      FROM tickets t
      LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.created_at ${orderDirection}
    `;

    let tickets: any[] = [];
    try {
      const result = await client.raw(ticketsSql, params);
      tickets = result.rows;
    } catch (error) {
      console.error("搜索票据失败:", error);
      return res.status(500).json({ error: "搜索票据失败" });
    }

    if (tickets.length === 0) {
      return res.json({ success: true, tickets: [] });
    }

    // 获取票据的图片
    const ticketIds = tickets.map((t: any) => t.id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images i JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id WHERE i.ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id AND tg.user_id = tt.user_id
       JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
       WHERE tt.ticket_id IN (${imagesPlaceholders})`,
      ticketIds
    );

    // 组装票据数据
    const formattedTickets = await Promise.all(tickets.map(async (ticket: any) => {
      const ticketImages = (allImages || [])
        .filter((img: any) => img.ticket_id === ticket.id)
        .map((img: any) => ({
          id: img.id,
          url: img.url,
          thumbnailUrl: img.thumbnail_url,
          sortOrder: img.sort_order,
        }));

      const ticketTags = (allTicketTags || [])
        .filter((tt: any) => tt.ticket_id === ticket.id)
        .map((tt: any) => ({
          id: tt.tag_id,
          name: tt.tag_name,
        }));

      return {
        id: ticket.id,
        title: ticket.title,
        summary: ticket.summary,
        ocrText: ticket.ocr_text,
        collectionId: ticket.ticket_collection_id,
        location: ticket.location,
        ticketDate: ticket.ticket_date,
        expiryDate: ticket.expiry_date,
        notes: ticket.notes,
        isPrivate: ticket.is_private,
        createdAt: ticket.created_at,
        images: await processImageUrls(ticketImages),
        tags: ticketTags,
        collection: ticket.ticket_collection_id ? {
          id: ticket.collection_id,
          name: ticket.collection_name,
        } : null,
      };
    }));

    res.json({ success: true, tickets: formattedTickets });
  } catch (error) {
    console.error("搜索票据失败:", error);
    res.status(500).json({ error: "搜索票据失败" });
  }
});

/**
 * 获取回收站票据列表
 * GET /api/v1/tickets/deleted
 */
router.get("/deleted", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();
    const preferences = await getUserPreferences(req, client);

    // 获取回收站票据，30天后自动清理
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // 使用原生 SQL 查询回收站票据及其关联数据
    let deletedTickets: any[] = [];
    try {
      const result = await client.raw(`
        SELECT 
          rb.id,
          rb.ticket_id,
          rb.deleted_at,
          t.id as ticket_id,
          t.title as ticket_title,
          t.is_private
        FROM recycle_bin rb
        JOIN tickets t ON rb.ticket_id = t.id AND t.user_id = rb.user_id
        WHERE rb.user_id = $1 AND rb.deleted_at >= $2
          AND (t.is_private = false OR $3::boolean = true)
        ORDER BY rb.deleted_at DESC
      `, [userId, thirtyDaysAgo.toISOString(), preferences?.allowPrivateCloudStorage === true && hasValidPrivacyAccess(req)]);
      deletedTickets = result.rows;
    } catch (error) {
      console.error("获取回收站失败:", error);
      return res.status(500).json({ error: "获取回收站失败" });
    }

    if (deletedTickets.length === 0) {
      return res.json({ success: true, tickets: [] });
    }

    // 获取票据的图片
    const ticketIds = deletedTickets.map((t: any) => t.ticket_id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url FROM images i JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id WHERE i.ticket_id IN (${imagesPlaceholders})`,
      ticketIds
    );

    // 组装数据
    const formattedTickets = await Promise.all(deletedTickets.map(async (item: any) => ({
      id: item.id,
      ticketId: item.ticket_id,
      deletedAt: item.deleted_at,
      ticket: {
        title: item.ticket_title || null,
        images: await processImageUrls(
          (allImages || [])
            .filter((img: any) => img.ticket_id === item.ticket_id)
            .map((img: any) => ({
              id: img.id,
              url: img.url,
              thumbnailUrl: img.thumbnail_url,
            }))
        ),
      },
    })));

    res.json({ success: true, tickets: formattedTickets });
  } catch (error) {
    console.error("获取回收站失败:", error);
    res.status(500).json({ error: "获取回收站失败" });
  }
});

/**
 * 获取用户统计数据
 * GET /api/v1/tickets/stats
 */
router.get("/stats", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();

    // 获取回收站中的票据ID列表
    const { data: deletedTickets, error: deletedError } = await client
      .from("recycle_bin")
      .select("ticket_id")
      .eq("user_id", userId);
    
    if (deletedError) {
      console.error('[STATS] 获取回收站数据失败:', deletedError);
    }
    
    const deletedTicketIds = (deletedTickets || []).map((t: any) => t.ticketId || t.ticket_id);

    // 统计票据数量（排除回收站）
    let ticketCount = 0;
    if (deletedTicketIds.length > 0) {
      const { count, error } = await client
        .from("tickets")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .not("id", "in", `(${deletedTicketIds.join(",")})`);
      if (error) console.error('[STATS] 票据计数查询失败:', error);
      ticketCount = count || 0;
    } else {
      const { count, error } = await client
        .from("tickets")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
      if (error) console.error('[STATS] 票据计数查询失败:', error);
      ticketCount = count || 0;
    }

    // 获取用户所有票据ID（排除回收站）
    let userTicketIds: string[] = [];
    if (deletedTicketIds.length > 0) {
      const { data: userTickets } = await client
        .from("tickets")
        .select("id")
        .eq("user_id", userId)
        .not("id", "in", `(${deletedTicketIds.join(",")})`);
      userTicketIds = (userTickets || []).map((t: any) => t.id);
    } else {
      const { data: userTickets } = await client
        .from("tickets")
        .select("id")
        .eq("user_id", userId);
      userTicketIds = (userTickets || []).map((t: any) => t.id);
    }

    // 统计图片数量（从 images 表查询）
    let imageCount = 0;
    if (userTicketIds.length > 0) {
      const { count, error } = await client
        .from("images")
        .select("id", { count: "exact", head: true })
        .in("ticket_id", userTicketIds);
      if (error) console.error('[STATS] 图片计数查询失败:', error);
      imageCount = count || 0;
    }

    // 统计OCR使用次数（统计有 ocr_text 的票据，排除回收站）
    let ocrCount = 0;
    if (deletedTicketIds.length > 0) {
      const { count, error } = await client
        .from("tickets")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .not("ocr_text", "is", null)
        .not("id", "in", `(${deletedTicketIds.join(",")})`);
      if (error) console.error('[STATS] OCR计数查询失败:', error);
      ocrCount = count || 0;
    } else {
      const { count, error } = await client
        .from("tickets")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .not("ocr_text", "is", null);
      if (error) console.error('[STATS] OCR计数查询失败:', error);
      ocrCount = count || 0;
    }

    // 统计存储空间使用量（基于图片数量估算，每张图片平均约500KB）
    const avgImageSizeKB = 500;
    const storageUsedBytes = imageCount * avgImageSizeKB * 1024;

    // 获取用户存储限制
    const { data: user } = await client
      .from("users")
      .select("storage_limit, member_level")
      .eq("id", userId)
      .single();

    const storageLimit = user?.storage_limit || user?.storageLimit || 1073741824; // 默认1GB

    res.json({
      success: true,
      stats: {
        ticketCount: ticketCount,
        imageCount: imageCount,
        ocrCount: ocrCount,
        storageUsed: storageUsedBytes,
        storageLimit: storageLimit,
        memberLevel: user?.member_level || user?.memberLevel || "free",
      },
    });
  } catch (error) {
    console.error("获取统计数据失败:", error);
    res.status(500).json({ error: "获取统计数据失败" });
  }
});

/**
 * 获取私密票据列表（隐私箱）
 * GET /api/v1/tickets/privacy-box
 */
// ============================================================
console.log('[TICKETS] 即将注册 /privacy-box 路由');

router.get("/privacy-box", authMiddleware, requirePrivacyAccess, async (req: Request, res: Response) => {
  console.log('[PRIVACY-BOX-DEBUG] 请求已到达 /privacy-box 路由');
  try {
    const userId = getAuthenticatedUserId(req);
    const { sort = 'newest' } = req.query;
    const client = getSupabaseClient();
    const preferences = await getUserPreferences(req, client);

    // 云私密票据由服务端存储和读取，当前没有实现客户端端到端加密。
    if (preferences?.allowPrivateCloudStorage !== true) {
      return res.status(403).json({
        error: "请先开启私密票据云端存储；当前云私密票据为服务端存储，并非端到端加密",
        code: "PRIVATE_CLOUD_STORAGE_DISABLED",
        e2ee: false,
      });
    }

    console.log('[PRIVACY-BOX-DEBUG] userId:', userId, 'sort:', sort);

    // 排序
    const orderDirection = sort === 'oldest' ? 'asc' : 'desc';

    // Bug 2 Fix: 排除回收站中的票据
    console.log('[privacy-box] 执行查询前');
    const { data: tickets, error: ticketsError } = await client
      .from("tickets")
      .select(`
        id,
        title,
        summary,
        ocr_text,
        collection_id,
        location,
        ticket_date,
        expiry_date,
        notes,
        is_private,
        device_id,
        is_cloud_synced,
        created_at
      `)
      .eq("user_id", userId)
      .eq("is_private", true)
      .order("created_at", { ascending: orderDirection === 'asc' });

    // Bug 2 Fix: 在内存中过滤回收站的票据（由于 Supabase 客户端的链式 API 限制）
    const recycleBinSql = `
      SELECT ticket_id FROM recycle_bin WHERE user_id = $1
    `;
    const { rows: recycleBinRows } = await client.raw(recycleBinSql, [userId]);
    const recycleBinIds = new Set((recycleBinRows || []).map((r: any) => r.ticket_id));
    const filteredTickets = (tickets || []).filter((t: any) => !recycleBinIds.has(t.id));

    console.log('[privacy-box] 查询结果:', JSON.stringify({ ticketCount: filteredTickets.length, ticketsError }));

    if (ticketsError) {
      console.error("获取私密票据列表失败:", ticketsError);
      return res.status(500).json({ error: "获取私密票据列表失败" });
    }

    // Bug 2 Fix: 使用过滤后的票据进行后续处理
    if (filteredTickets.length === 0) {
      return res.json({
        success: true,
        tickets: [],
        privacy: {
          e2ee: false,
          storage: "server-managed",
          notice: "云私密票据当前不是端到端加密，服务端可读取内容",
        },
      });
    }

    // Bug 1 Fix: 获取合集名称映射
    const collectionIds = [...new Set(filteredTickets.map((t: any) => t.collection_id).filter(Boolean))];
    const collectionNameMap: Record<string, string> = {};
    if (collectionIds.length > 0) {
      const collPlaceholders = collectionIds.map((_: any, i: number) => `$${i + 1}`).join(', ');
      const { rows: collections } = await client.raw(
        `SELECT id, name FROM collections WHERE id IN (${collPlaceholders}) AND user_id = $${collectionIds.length + 1}`,
        [...collectionIds, userId]
      );
      (collections || []).forEach((c: any) => {
        collectionNameMap[c.id] = c.name;
      });
    }

    // 获取票据的图片
    const ticketIds = filteredTickets.map((t: any) => t.id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images i JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id WHERE i.ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id AND tg.user_id = tt.user_id
       JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
       WHERE tt.ticket_id IN (${imagesPlaceholders})`,
      ticketIds
    );

    // 用 Map 存储图片和标签
    const imagesMap = new Map<string, any[]>();
    const tagsMap = new Map<string, any[]>();

    if (allImages) {
      allImages.forEach((img: any) => {
        const list = imagesMap.get(img.ticket_id) || [];
        list.push({
          id: img.id,
          url: img.url,
          thumbnailUrl: img.thumbnail_url,
          sortOrder: img.sort_order,
        });
        imagesMap.set(img.ticket_id, list);
      });
    }

    if (allTicketTags) {
      allTicketTags.forEach((tt: any) => {
        const list = tagsMap.get(tt.ticket_id) || [];
        list.push({
          id: tt.tag_id,
          name: tt.tag_name,
        });
        tagsMap.set(tt.ticket_id, list);
      });
    }

    // 组装票据数据（必须使用已排除回收站的集合）
    const formattedTickets = await Promise.all(filteredTickets.map(async (ticket: any) => {
      const ticketImages = imagesMap.get(ticket.id) || [];
      const ticketTags = tagsMap.get(ticket.id) || [];

      return {
        id: ticket.id,
        title: ticket.title,
        summary: ticket.summary,
        ocrText: ticket.ocr_text,
        collectionId: ticket.collection_id,
        location: ticket.location,
        ticketDate: ticket.ticket_date,
        expiryDate: ticket.expiry_date,
        notes: ticket.notes,
        isPrivate: ticket.is_private,
        deviceId: ticket.device_id,
        isCloudSynced: ticket.is_cloud_synced,
        createdAt: ticket.created_at,
        images: await processImageUrls(ticketImages),
        tags: ticketTags,
        // Bug 1 Fix: 使用 collection_id 和 collection_name 映射
        collection: ticket.collection_id ? {
          id: ticket.collection_id,
          name: collectionNameMap[ticket.collection_id] || null,
        } : null,
      };
    }));

    res.json({
      success: true,
      tickets: formattedTickets,
      privacy: {
        e2ee: false,
        storage: "server-managed",
        notice: "云私密票据当前不是端到端加密，服务端可读取内容",
      },
    });
  } catch (error) {
    console.error("获取私密票据列表失败:", error);
    res.status(500).json({ error: "获取私密票据列表失败" });
  }
});

// 获取单个票据
// GET /api/v1/tickets/:id
router.get("/:id", authMiddleware, async (req: Request, res: Response) => {
  console.log('[/:id] 请求到达，params.id:', req.params.id);
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const client = getSupabaseClient();

    // 使用原生 SQL 查询票据详情
    let ticket: any = null;
    try {
      const result = await client.raw(`
        SELECT 
          t.id,
          t.title,
          t.summary,
          t.ocr_text,
          t.collection_id as ticket_collection_id,
          t.location,
          t.ticket_date,
          t.expiry_date,
          t.notes,
          t.is_private,
          t.created_at,
          c.id as collection_id,
          c.name as collection_name
        FROM tickets t
        LEFT JOIN collections c ON t.collection_id = c.id AND c.user_id = t.user_id
        WHERE t.id = $1 AND t.user_id = $2
          AND NOT EXISTS (
            SELECT 1 FROM recycle_bin rb
            WHERE rb.ticket_id = t.id AND rb.user_id = t.user_id
          )
      `, [id, userId]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({ error: "票据不存在" });
      }
      ticket = result.rows[0];
    } catch (error) {
      console.error("获取票据详情失败:", error);
      return res.status(500).json({ error: "获取票据详情失败" });
    }

    if (ticket.is_private) {
      if (!hasValidPrivacyAccess(req)) {
        return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
      }
      const preferences = await getUserPreferences(req, client);
      if (preferences?.allowPrivateCloudStorage !== true) {
        return res.status(403).json({
          error: "请先开启私密票据云端存储；当前云私密票据为服务端存储，并非端到端加密",
          code: "PRIVATE_CLOUD_STORAGE_DISABLED",
          e2ee: false,
        });
      }
    }

    // 获取图片
    const { rows: images } = await client.raw(
      `SELECT i.id, i.url, i.thumbnail_url, i.sort_order FROM images i
       JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id
       WHERE i.ticket_id = $1 AND i.user_id = $2 ORDER BY i.sort_order`,
      [id, userId]
    );

    // 获取标签
    const { rows: ticketTags } = await client.raw(
      `SELECT tt.tag_id, tg.name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id AND tg.user_id = tt.user_id
       JOIN tickets t ON t.id = tt.ticket_id AND t.user_id = tt.user_id
       WHERE tt.ticket_id = $1 AND tt.user_id = $2`,
      [id, userId]
    );

    // 组装数据
    const collectionResult = ticket.ticket_collection_id ? {
      id: ticket.collection_id,
      name: ticket.collection_name,
    } : null;

    const processedImages = await processImageUrls(
      (images || []).map((img: any) => ({
        id: img.id,
        url: img.url,
        thumbnailUrl: img.thumbnail_url,
        sortOrder: img.sort_order,
      }))
    );

    res.json({
      success: true,
      ...(ticket.is_private ? {
        privacy: {
          e2ee: false,
          storage: "server-managed",
          notice: "云私密票据当前不是端到端加密，服务端可读取内容",
        },
      } : {}),
      ticket: {
        id: ticket.id,
        title: ticket.title,
        summary: ticket.summary,
        ocrText: ticket.ocr_text,
        collectionId: ticket.ticket_collection_id,
        location: ticket.location,
        ticketDate: ticket.ticket_date,
        expiryDate: ticket.expiry_date,
        notes: ticket.notes,
        isPrivate: ticket.is_private,
        createdAt: ticket.created_at,
        images: processedImages,
        tags: (ticketTags || []).map((tt: any) => ({
          id: tt.tag_id,
          name: tt.name,
        })),
        collection: collectionResult,
      },
    });
  } catch (error) {
    console.error("获取票据详情失败:", error);
    res.status(500).json({ error: "获取票据详情失败" });
  }
});

/**
 * 更新票据
 * PUT /api/v1/tickets/:id
 */
router.put("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const { title, summary, ocrText, collectionId, location, ticketDate, expiryDate, notes, isPrivate, tagIds, tagNames } = req.body;

    if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 200)) {
      return res.status(400).json({ error: "票据标题需为 1 至 200 个字符" });
    }
    if (
      (summary !== undefined && (typeof summary !== "string" || summary.length > 5000)) ||
      (ocrText !== undefined && (typeof ocrText !== "string" || ocrText.length > 20000)) ||
      (notes !== undefined && (typeof notes !== "string" || notes.length > 10000)) ||
      (location !== undefined && (typeof location !== "string" || location.length > 200))
    ) {
      return res.status(400).json({ error: "票据文本内容超出允许长度" });
    }
    const collectionWasUpdated = Object.prototype.hasOwnProperty.call(req.body, "collectionId");
    const tagNamesWereUpdated = Object.prototype.hasOwnProperty.call(req.body, "tagNames");
    const tagsWereUpdated = tagNamesWereUpdated || Object.prototype.hasOwnProperty.call(req.body, "tagIds");
    if (tagsWereUpdated && tagIds !== undefined && !Array.isArray(tagIds)) {
      return res.status(400).json({ error: "标签参数无效" });
    }
    const requestedTagIds = Array.isArray(tagIds)
      ? [...new Set(tagIds.filter((tagId): tagId is string => typeof tagId === "string"))]
      : [];
    const uniqueTagNames = Array.isArray(tagNames)
      ? [...new Set(tagNames.filter((name): name is string => typeof name === "string").map((name) => name.trim()).filter(Boolean))]
      : [];
    if (tagNamesWereUpdated && (!Array.isArray(tagNames) || uniqueTagNames.length > 20 || uniqueTagNames.some((name) => name.length > 100))) {
      return res.status(400).json({ error: "标签数量或名称长度超出限制" });
    }
    if (requestedTagIds.length > 20) return res.status(400).json({ error: "每张票据最多支持 20 个标签" });

    const transaction = await getPool().connect();
    try {
      await transaction.query("BEGIN");
      const { rows: users } = await transaction.query(
        "SELECT preferences FROM users WHERE id = $1 FOR UPDATE", [userId],
      );
      const { rows: tickets } = await transaction.query(
        `SELECT id, is_private FROM tickets t WHERE id = $1 AND user_id = $2
         AND NOT EXISTS (SELECT 1 FROM recycle_bin rb WHERE rb.ticket_id = t.id AND rb.user_id = t.user_id)
         FOR UPDATE OF t`, [id, userId],
      );
      if (users.length !== 1 || tickets.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(404).json({ error: "票据不存在" });
      }
      const preferences = users[0].preferences || {};
      if (preferences.cloudBackup !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先在设置中开启云端备份后再更新云端票据" });
      }
      if ((tickets[0].is_private || isPrivate === true) && !hasValidPrivacyAccess(req)) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
      }
      if ((tickets[0].is_private || isPrivate === true) && preferences.allowPrivateCloudStorage !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
      }
      if (collectionWasUpdated && collectionId) {
        const { rowCount } = await transaction.query(
          "SELECT 1 FROM collections WHERE id = $1 AND user_id = $2", [collectionId, userId],
        );
        if (rowCount !== 1) {
          await transaction.query("ROLLBACK");
          return res.status(400).json({ error: "所选合集不存在或无权访问" });
        }
      }
      if (requestedTagIds.length > 0) {
        const { rowCount } = await transaction.query(
          "SELECT 1 FROM tags WHERE user_id = $1 AND id = ANY($2::text[])", [userId, requestedTagIds],
        );
        if (rowCount !== requestedTagIds.length) {
          await transaction.query("ROLLBACK");
          return res.status(400).json({ error: "标签不存在或无权访问" });
        }
      }
      const assignments: string[] = ["updated_at = NOW()"];
      const values: unknown[] = [];
      const add = (column: string, value: unknown) => { assignments.push(`${column} = $${values.length + 1}`); values.push(value); };
      if (title !== undefined) add("title", title.trim());
      if (summary !== undefined) add("summary", summary || null);
      if (ocrText !== undefined) add("ocr_text", ocrText || null);
      if (collectionWasUpdated) add("collection_id", collectionId || null);
      if (location !== undefined) add("location", location || null);
      if (ticketDate !== undefined) add("ticket_date", ticketDate || null);
      if (expiryDate !== undefined) add("expiry_date", expiryDate || null);
      if (notes !== undefined) add("notes", notes || null);
      if (typeof isPrivate === "boolean") add("is_private", isPrivate);
      await transaction.query(
        `UPDATE tickets SET ${assignments.join(", ")} WHERE id = $${values.length + 1} AND user_id = $${values.length + 2}`,
        [...values, id, userId],
      );
      if (tagsWereUpdated) {
        const finalTagIds = [...requestedTagIds];
        for (const name of uniqueTagNames) {
          const { rows } = await transaction.query(
            `INSERT INTO tags (name, user_id) VALUES ($1, $2)
             ON CONFLICT (user_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name, userId],
          );
          if (!finalTagIds.includes(rows[0].id)) finalTagIds.push(rows[0].id);
        }
        if (finalTagIds.length > 20) throw new Error("标签数量超出限制");
        await transaction.query("DELETE FROM ticket_tags WHERE ticket_id = $1 AND user_id = $2", [id, userId]);
        if (finalTagIds.length > 0) {
          await transaction.query(
            `INSERT INTO ticket_tags (ticket_id, tag_id, user_id)
             SELECT $1, id, $2::varchar FROM tags WHERE id = ANY($3::text[]) AND user_id = $2`,
            [id, userId, finalTagIds],
          );
        }
      }
      await transaction.query("COMMIT");
      res.json({ success: true });
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }
  } catch (error) {
    console.error("更新票据失败:", error);
    res.status(500).json({ error: "更新票据失败" });
  }
});

/**
 * 删除票据（移入回收站）
 * DELETE /api/v1/tickets/:id
 */
router.delete("/:id", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const transaction = await getPool().connect();
    try {
      await transaction.query("BEGIN");
      const { rows: users } = await transaction.query(
        "SELECT preferences FROM users WHERE id = $1 FOR UPDATE", [userId],
      );
      const { rows } = await transaction.query(
        "SELECT is_private FROM tickets WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, userId],
      );
      if (users.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(401).json({ error: "用户不存在" });
      }
      if (rows.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(404).json({ error: "票据不存在" });
      }
      if (rows[0].is_private && !hasValidPrivacyAccess(req)) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
      }
      if (rows[0].is_private && users[0].preferences?.allowPrivateCloudStorage !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
      }
      const { rowCount } = await transaction.query(
        `INSERT INTO recycle_bin (ticket_id, user_id) VALUES ($1, $2)
         ON CONFLICT (ticket_id) DO NOTHING`, [id, userId],
      );
      await transaction.query("COMMIT");
      if (rowCount !== 1) return res.status(400).json({ error: "票据已在回收站中" });
      res.json({ success: true, message: "票据已移入回收站" });
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }
  } catch (error) {
    console.error("删除票据失败:", error);
    res.status(500).json({ error: "删除票据失败" });
  }
});

/**
 * 恢复票据
 * POST /api/v1/tickets/:id/restore
 */
router.post("/:id/restore", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const { id } = req.params;
    const transaction = await getPool().connect();
    try {
      await transaction.query("BEGIN");
      const { rows: users } = await transaction.query(
        "SELECT preferences FROM users WHERE id = $1 FOR UPDATE", [userId],
      );
      const { rows } = await transaction.query(
        `SELECT t.is_private FROM recycle_bin rb JOIN tickets t ON t.id = rb.ticket_id
         WHERE rb.ticket_id = $1 AND rb.user_id = $2 AND t.user_id = rb.user_id
         FOR UPDATE OF t, rb`, [id, userId],
      );
      if (users.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(401).json({ error: "用户不存在" });
      }
      if (rows.length !== 1) {
        await transaction.query("ROLLBACK");
        return res.status(404).json({ error: "票据不在回收站中" });
      }
      if (rows[0].is_private && !hasValidPrivacyAccess(req)) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
      }
      if (rows[0].is_private && users[0].preferences?.allowPrivateCloudStorage !== true) {
        await transaction.query("ROLLBACK");
        return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
      }
      await transaction.query("DELETE FROM recycle_bin WHERE ticket_id = $1 AND user_id = $2", [id, userId]);
      await transaction.query("COMMIT");
      res.json({ success: true, message: "票据已恢复" });
    } catch (error) {
      await transaction.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      transaction.release();
    }
  } catch (error) {
    console.error("恢复票据失败:", error);
    res.status(500).json({ error: "恢复票据失败" });
  }
});

/**
 * 彻底删除票据
 * DELETE /api/v1/tickets/:id/permanent
 */
router.delete("/:id/permanent", authMiddleware, async (req: Request, res: Response) => {
  let transaction: PoolClient | undefined;
  try {
    transaction = await getPool().connect();
    const userId = getAuthenticatedUserId(req);
    const { id } = req.params;
    await transaction.query("BEGIN");

    const { rows: tickets } = await transaction.query(
      `SELECT t.is_private, u.preferences
       FROM tickets t
       JOIN recycle_bin rb ON rb.ticket_id = t.id AND rb.user_id = t.user_id
       JOIN users u ON u.id = t.user_id
       WHERE t.id = $1 AND t.user_id = $2
       FOR UPDATE OF t, rb, u`,
      [id, userId],
    );
    if (tickets.length !== 1) {
      await transaction.query("ROLLBACK");
      return res.status(404).json({ error: "票据不在回收站中或无权删除" });
    }
    if (tickets[0].is_private && !hasValidPrivacyAccess(req)) {
      await transaction.query("ROLLBACK");
      return res.status(403).json({ error: "请先验证隐私箱密码", code: "PRIVACY_ACCESS_REQUIRED" });
    }
    if (tickets[0].is_private && tickets[0].preferences?.allowPrivateCloudStorage !== true) {
      await transaction.query("ROLLBACK");
      return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
    }

    // 只有未被其他票据引用的对象才进入异步删除队列。
    await transaction.query(
      `INSERT INTO storage_delete_outbox (user_id, object_key)
       SELECT so.user_id, so.object_key
       FROM ticket_storage_objects tso
       JOIN storage_objects so ON so.id = tso.storage_object_id
       WHERE tso.ticket_id = $1 AND tso.user_id = $2
         AND NOT EXISTS (
           SELECT 1
           FROM ticket_storage_objects other
           WHERE other.storage_object_id = tso.storage_object_id
             AND other.ticket_id <> $1
         )
       ON CONFLICT (user_id, object_key) DO UPDATE
         SET status = 'pending', attempts = 0, next_attempt_at = NOW(), last_error = NULL,
             completed_at = NULL, lease_token = NULL, lease_until = NULL`,
      [id, userId],
    );

    await transaction.query("DELETE FROM recycle_bin WHERE ticket_id = $1 AND user_id = $2", [id, userId]);
    await transaction.query("DELETE FROM tickets WHERE id = $1 AND user_id = $2", [id, userId]);
    await transaction.query("COMMIT");

    res.json({ success: true, message: "票据已彻底删除" });
  } catch (error) {
    await transaction?.query("ROLLBACK").catch(() => undefined);
    console.error("彻底删除票据失败:", error);
    res.status(500).json({ error: "彻底删除票据失败" });
  } finally {
    transaction?.release();
  }
});




export default router;
