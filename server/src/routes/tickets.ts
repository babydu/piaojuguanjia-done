import express, { type Request, type Response } from "express";
import multer from "multer";
import type { PoolClient } from "pg";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { authMiddleware, getUserPreferences, type AuthRequest } from "../middleware/auth.js";
import { globalStorage } from "../storage/global-storage.js";
import { getConfiguredStorageKey } from "../storage/storage-key.js";
import { uploadLimiter } from "../middleware/rate-limit.js";
import { getPool } from "../storage/database/postgres-client.js";
import { recordUploadedObject, refreshUserStorageUsage } from '../storage/object-lifecycle.js';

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
    const userId = req.userId;

    if (!req.file) {
      return res.status(400).json({ error: "请选择图片" });
    }

    const { buffer, originalname, mimetype } = req.file;
    const safeOriginalName = originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const fileName = `tickets/${userId}/${Date.now()}_${safeOriginalName}`;

    // 上传到对象存储
    const uploadedImageKey = await storage.uploadFile({
      fileContent: buffer,
      fileName,
      contentType: mimetype,
    });
    const imageKey = getConfiguredStorageKey(uploadedImageKey);
    if (!imageKey) throw new Error("对象存储返回了无效的文件 key");
    await recordUploadedObject(getPool(), userId, imageKey, buffer.length, mimetype);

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
    const userId = req.userId;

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
    const ownedImagePrefixes = [`tickets/${userId}/`, `processed/${userId}/`];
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

    const client = getSupabaseClient();

    // 获取用户设置，判断云端存储和私密票据云端存储设置（使用请求级缓存）
    const preferences = await getUserPreferences(req, client);
    const cloudBackup = preferences?.cloudBackup === true;
    const allowPrivateCloudStorage = preferences?.allowPrivateCloudStorage === true;

    if (!cloudBackup) {
      return res.status(403).json({ error: "请先在设置中开启云端备份后再保存到云端" });
    }
    if (isPrivate === true && !allowPrivateCloudStorage) {
      return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
    }

    const { count: ticketCount, error: ticketCountError } = await client
      .from("tickets")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    const { data: quota, error: quotaError } = await client
      .from("users")
      .select("ticket_limit")
      .eq("id", userId)
      .single();

    if (ticketCountError || quotaError || !quota) {
      console.error("读取票据配额失败:", ticketCountError || quotaError);
      return res.status(500).json({ error: "读取票据配额失败" });
    }
    if (quota.ticket_limit >= 0 && (ticketCount || 0) >= quota.ticket_limit) {
      return res.status(403).json({ error: "已达到当前会员等级的票据数量上限" });
    }

    if (collectionId) {
      const { data: collection } = await client
        .from("collections")
        .select("id")
        .eq("id", collectionId)
        .eq("user_id", userId)
        .single();
      if (!collection) {
        return res.status(400).json({ error: "所选合集不存在或无权访问" });
      }
    }

    // 决定是否同步到云端
    const isCloudSynced = true;

    // 创建票据
    const { data: ticket, error: ticketError } = await client
      .from("tickets")
      .insert({
        title: title.trim(),
        summary: summary || null,
        ocr_text: ocrText || null,
        collection_id: collectionId || null,
        location: location || null,
        ticket_date: formattedTicketDate,
        expiry_date: formattedExpiryDate,
        notes: notes || null,
        is_private: isPrivate || false,
        device_id: deviceId || null,
        is_cloud_synced: isCloudSynced,
        user_id: userId,
      })
      .select()
      .single();

    if (ticketError) {
      console.error("创建票据失败:", ticketError);
      return res.status(500).json({ error: "创建票据失败" });
    }

    // Only object keys are persisted. Presigned URLs expire and are created on reads.
    const imageRecords = imageKeys.map((url: string, index: number) => ({
      ticket_id: ticket.id,
      url: url,
      thumbnail_url: url,
      sort_order: index,
    }));

    const { error: imagesError } = await client
      .from("images")
      .insert(imageRecords);

    if (imagesError) {
      console.error("创建图片记录失败:", imagesError);
      await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
      return res.status(500).json({ error: "创建图片记录失败" });
    }

    // 登记票据持有的对象；永久删除时据此仅清理无其他引用的 key。
    try {
      const lifecycle = getPool();
      await lifecycle.query(
       `INSERT INTO storage_objects (user_id, object_key)
         SELECT $1, keys.object_key
         FROM unnest($2::text[]) AS keys(object_key)
         ON CONFLICT (user_id, object_key) DO NOTHING`,
        [userId, imageKeys],
      );
      await lifecycle.query(
        `INSERT INTO ticket_storage_objects (ticket_id, storage_object_id)
         SELECT $1, id
         FROM storage_objects
         WHERE user_id = $2 AND object_key = ANY($3::text[])
         ON CONFLICT DO NOTHING`,
        [ticket.id, userId, imageKeys],
      );
      await refreshUserStorageUsage(lifecycle, userId);
    } catch (error) {
      console.error("登记票据对象失败:", error);
      await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
      return res.status(500).json({ error: "登记票据对象失败" });
    }

    // 处理标签关联
    let finalTagIds: string[] = Array.isArray(tagIds)
      ? [...new Set(tagIds.filter((tagId): tagId is string => typeof tagId === "string"))]
      : [];
    if (finalTagIds.length > 20) {
      await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
      return res.status(400).json({ error: "每张票据最多支持 20 个标签" });
    }
    if (finalTagIds.length > 0) {
      const { data: ownedTags } = await client
        .from("tags")
        .select("id")
        .eq("user_id", userId)
        .in("id", finalTagIds);
      if ((ownedTags || []).length !== finalTagIds.length) {
        await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
        return res.status(400).json({ error: "标签不存在或无权访问" });
      }
    }
    
    if (tagNames && Array.isArray(tagNames) && tagNames.length > 0) {
      const uniqueTagNames = [...new Set(tagNames.filter((tagName): tagName is string => typeof tagName === "string").map((tagName) => tagName.trim()).filter(Boolean))];
      if (uniqueTagNames.length > 20 || uniqueTagNames.some((tagName) => tagName.length > 50)) {
        await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
        return res.status(400).json({ error: "标签数量或名称长度超出限制" });
      }
      for (const tagName of uniqueTagNames) {
        if (!tagName || !tagName.trim()) continue;
        
        const { data: existingTag } = await client
          .from("tags")
          .select("id")
          .eq("name", tagName.trim())
          .eq("user_id", userId)
          .single();
        
        if (existingTag) {
          if (!finalTagIds.includes(existingTag.id)) {
            finalTagIds.push(existingTag.id);
          }
        } else {
          const { data: newTag, error: tagError } = await client
            .from("tags")
            .insert({
              name: tagName.trim(),
              user_id: userId,
            })
            .select()
            .single();
          
          if (tagError) {
            console.error("创建标签失败:", tagError);
            await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
            return res.status(500).json({ error: "创建标签失败" });
          }
          if (newTag) {
            finalTagIds.push(newTag.id);
          }
        }
      }
    }

    if (finalTagIds.length > 0) {
      if (finalTagIds.length > 20) {
        await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
        return res.status(400).json({ error: "每张票据最多支持 20 个标签" });
      }
      const tagRecords = finalTagIds.map((tagId: string) => ({
        ticket_id: ticket.id,
        tag_id: tagId,
      }));

      const { error: ticketTagsError } = await client.from("ticket_tags").insert(tagRecords);
      if (ticketTagsError) {
        console.error("创建票据标签关联失败:", ticketTagsError);
        await client.from("tickets").delete().eq("id", ticket.id).eq("user_id", userId);
        return res.status(500).json({ error: "创建票据标签关联失败" });
      }
    }

    const { data: createdTags } = finalTagIds.length > 0
      ? await client.from("tags").select("id, name").in("id", finalTagIds).eq("user_id", userId)
      : { data: [] as Array<{ id: string; name: string }> };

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
    const userId = req.userId;

    const { tagId, collectionId, sort = 'newest', deviceId } = req.query;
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

    // 根据云端存储设置过滤票据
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
      LEFT JOIN collections c ON t.collection_id = c.id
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

    // 过滤私密票据：如果关闭了私密票据云端存储，只显示当前设备创建的私密票据
    let filteredTickets = tickets || [];
    if (!allowPrivateCloudStorage && deviceId) {
      filteredTickets = filteredTickets.filter((ticket: any) => {
        if (!ticket.is_private) return true;
        return ticket.device_id === deviceId;
      });
    } else if (!allowPrivateCloudStorage) {
      filteredTickets = filteredTickets.filter((ticket: any) => !ticket.is_private);
    }

    if (filteredTickets.length === 0) {
      return res.json({ success: true, tickets: [] });
    }

    // 获取票据的图片
    const ticketIds = filteredTickets.map((t: any) => t.id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images WHERE ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id 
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
    const userId = req.userId;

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
    if (!allowPrivateCloudStorage) {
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
      LEFT JOIN collections c ON t.collection_id = c.id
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
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images WHERE ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id 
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
    const userId = req.userId;

    const client = getSupabaseClient();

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
          t.title as ticket_title
        FROM recycle_bin rb
        JOIN tickets t ON rb.ticket_id = t.id
        WHERE rb.user_id = $1 AND rb.deleted_at >= $2
        ORDER BY rb.deleted_at DESC
      `, [userId, thirtyDaysAgo.toISOString()]);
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
      `SELECT id, ticket_id, url, thumbnail_url FROM images WHERE ticket_id IN (${imagesPlaceholders})`,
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
    const userId = req.userId;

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

router.get("/privacy-box", authMiddleware, async (req: Request, res: Response) => {
  console.log('[PRIVACY-BOX-DEBUG] 请求已到达 /privacy-box 路由');
  try {
    const userId = req.userId;
    const { sort = 'newest' } = req.query;
    const client = getSupabaseClient();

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
      return res.json({ success: true, tickets: [] });
    }

    // Bug 1 Fix: 获取合集名称映射
    const collectionIds = [...new Set(filteredTickets.map((t: any) => t.collection_id).filter(Boolean))];
    const collectionNameMap: Record<string, string> = {};
    if (collectionIds.length > 0) {
      const collPlaceholders = collectionIds.map((_: any, i: number) => `$${i + 1}`).join(', ');
      const { rows: collections } = await client.raw(
        `SELECT id, name FROM collections WHERE id IN (${collPlaceholders})`,
        collectionIds
      );
      (collections || []).forEach((c: any) => {
        collectionNameMap[c.id] = c.name;
      });
    }

    // 获取票据的图片
    const ticketIds = filteredTickets.map((t: any) => t.id);
    const imagesPlaceholders = ticketIds.map((_: any, i: number) => `$${i + 1}`).join(',');
    const { rows: allImages } = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order FROM images WHERE ticket_id IN (${imagesPlaceholders}) ORDER BY ticket_id, sort_order`,
      ticketIds
    );

    // 获取票据的标签
    const { rows: allTicketTags } = await client.raw(
      `SELECT tt.ticket_id, tt.tag_id, tg.name as tag_name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id 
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

    // 组装票据数据
    const formattedTickets = await Promise.all(tickets.map(async (ticket: any) => {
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

    res.json({ success: true, tickets: formattedTickets });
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
    const userId = req.userId;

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
        LEFT JOIN collections c ON t.collection_id = c.id
        WHERE t.id = $1 AND t.user_id = $2
      `, [id, userId]);
      
      if (result.rows.length === 0) {
        return res.status(404).json({ error: "票据不存在" });
      }
      ticket = result.rows[0];
    } catch (error) {
      console.error("获取票据详情失败:", error);
      return res.status(500).json({ error: "获取票据详情失败" });
    }

    // 获取图片
    const { rows: images } = await client.raw(
      `SELECT id, url, thumbnail_url, sort_order FROM images WHERE ticket_id = $1 ORDER BY sort_order`,
      [id]
    );

    // 获取标签
    const { rows: ticketTags } = await client.raw(
      `SELECT tt.tag_id, tg.name 
       FROM ticket_tags tt 
       JOIN tags tg ON tt.tag_id = tg.id 
       WHERE tt.ticket_id = $1`,
      [id]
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
    const userId = req.userId;

    const { id } = req.params;
    const { title, summary, ocrText, collectionId, location, ticketDate, expiryDate, notes, isPrivate, tagIds, tagNames } = req.body;

    const client = getSupabaseClient();
    const preferences = await getUserPreferences(req, client);
    const cloudBackup = preferences?.cloudBackup === true;
    const allowPrivateCloudStorage = preferences?.allowPrivateCloudStorage === true;

    if (!cloudBackup) {
      return res.status(403).json({ error: "请先在设置中开启云端备份后再更新云端票据" });
    }
    if (isPrivate === true && !allowPrivateCloudStorage) {
      return res.status(403).json({ error: "私密票据的云端存储尚未获得授权" });
    }

    const { data: existingTicket } = await client
      .from("tickets")
      .select("id, is_private")
      .eq("id", id)
      .eq("user_id", userId)
      .single();

    if (!existingTicket) {
      return res.status(404).json({ error: "票据不存在" });
    }

    if (title !== undefined && (typeof title !== "string" || !title.trim() || title.trim().length > 200)) {
      return res.status(400).json({ error: "票据标题需为 1 至 200 个字符" });
    }
    const collectionWasUpdated = Object.prototype.hasOwnProperty.call(req.body, "collectionId");
    const tagNamesWereUpdated = Object.prototype.hasOwnProperty.call(req.body, "tagNames");
    const tagsWereUpdated = Object.prototype.hasOwnProperty.call(req.body, "tagIds") ||
      tagNamesWereUpdated;
    if (collectionWasUpdated && collectionId) {
      const { data: collection } = await client
        .from("collections")
        .select("id")
        .eq("id", collectionId)
        .eq("user_id", userId)
        .single();
      if (!collection) {
        return res.status(400).json({ error: "所选合集不存在或无权访问" });
      }
    }
    const requestedTagIds = Array.isArray(tagIds)
      ? [...new Set(tagIds.filter((tagId): tagId is string => typeof tagId === "string"))]
      : [];
    if (tagsWereUpdated && requestedTagIds.length > 20) {
      return res.status(400).json({ error: "每张票据最多支持 20 个标签" });
    }
    if (tagsWereUpdated && requestedTagIds.length > 0) {
      const { data: ownedTags } = await client
        .from("tags")
        .select("id")
        .eq("user_id", userId)
        .in("id", requestedTagIds);
      if ((ownedTags || []).length !== requestedTagIds.length) {
        return res.status(400).json({ error: "标签不存在或无权访问" });
      }
    }
    if (tagNamesWereUpdated && (!Array.isArray(tagNames) || tagNames.length > 20 || tagNames.some((tagName) => typeof tagName !== "string" || !tagName.trim() || tagName.trim().length > 50))) {
      return res.status(400).json({ error: "标签数量或名称长度超出限制" });
    }

    const ticketUpdate: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (title !== undefined) ticketUpdate.title = title.trim();
    if (summary !== undefined) ticketUpdate.summary = summary || null;
    if (ocrText !== undefined) ticketUpdate.ocr_text = ocrText || null;
    if (collectionWasUpdated) ticketUpdate.collection_id = collectionId || null;
    if (location !== undefined) ticketUpdate.location = location || null;
    if (ticketDate !== undefined) ticketUpdate.ticket_date = ticketDate || null;
    if (expiryDate !== undefined) ticketUpdate.expiry_date = expiryDate || null;
    if (notes !== undefined) ticketUpdate.notes = notes || null;
    if (typeof isPrivate === "boolean") ticketUpdate.is_private = isPrivate;

    const { error: updateError } = await client
      .from("tickets")
      .update(ticketUpdate)
      .eq("id", id);

    if (updateError) {
      console.error("更新票据失败:", updateError);
      return res.status(500).json({ error: "更新票据失败" });
    }

    if (!tagsWereUpdated) {
      return res.json({ success: true });
    }

    let finalTagIds = requestedTagIds;
    
    if (tagNames && Array.isArray(tagNames) && tagNames.length > 0) {
      for (const tagName of tagNames) {
        if (!tagName || !tagName.trim()) continue;
        
        const { data: existingTag } = await client
          .from("tags")
          .select("id")
          .eq("name", tagName.trim())
          .eq("user_id", userId)
          .single();
        
        if (existingTag) {
          if (!finalTagIds.includes(existingTag.id)) {
            finalTagIds.push(existingTag.id);
          }
        } else {
          const { data: newTag, error: tagError } = await client
            .from("tags")
            .insert({
              name: tagName.trim(),
              user_id: userId,
            })
            .select()
            .single();
          
          if (tagError) {
            console.error("创建标签失败:", tagError);
            return res.status(500).json({ error: "创建标签失败" });
          }
          if (newTag) {
            finalTagIds.push(newTag.id);
          }
        }
      }
    }

    if (finalTagIds.length > 20) {
      return res.status(400).json({ error: "每张票据最多支持 20 个标签" });
    }

    await client.from("ticket_tags").delete().eq("ticket_id", id);

    if (finalTagIds.length > 0) {
      const tagRecords = finalTagIds.map((tagId: string) => ({
        ticket_id: id,
        tag_id: tagId,
      }));
      const { error: ticketTagsError } = await client.from("ticket_tags").insert(tagRecords);
      if (ticketTagsError) {
        console.error("更新票据标签关联失败:", ticketTagsError);
        return res.status(500).json({ error: "更新票据标签关联失败" });
      }
    }

    res.json({ success: true });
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
    const userId = req.userId;

    const { id } = req.params;
    const client = getSupabaseClient();

    const { data: ticket } = await client
      .from("tickets")
      .select("id")
      .eq("id", id)
      .eq("user_id", userId)
      .single();

    if (!ticket) {
      return res.status(404).json({ error: "票据不存在" });
    }

    // 检查是否已在回收站
    const { data: existingRecycle } = await client
      .from("recycle_bin")
      .select("id")
      .eq("ticket_id", id)
      .single();

    if (existingRecycle) {
      return res.status(400).json({ error: "票据已在回收站中" });
    }

    // 移入回收站
    await client.from("recycle_bin").insert({
      ticket_id: id,
      user_id: userId,
    });

    res.json({ success: true, message: "票据已移入回收站" });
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
    const userId = req.userId;

    const { id } = req.params;
    const client = getSupabaseClient();

    // 检查票据是否在回收站中
    const { data: recycleItem } = await client
      .from("recycle_bin")
      .select("id")
      .eq("ticket_id", id)
      .eq("user_id", userId)
      .single();

    if (!recycleItem) {
      return res.status(404).json({ error: "票据不在回收站中" });
    }

    // 从回收站移除
    await client.from("recycle_bin").delete().eq("ticket_id", id);

    res.json({ success: true, message: "票据已恢复" });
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
    const userId = req.userId;
    const { id } = req.params;
    await transaction.query("BEGIN");

    const { rowCount } = await transaction.query(
      `SELECT 1
       FROM tickets t
       JOIN recycle_bin rb ON rb.ticket_id = t.id
       WHERE t.id = $1 AND t.user_id = $2
       FOR UPDATE OF t, rb`,
      [id, userId],
    );
    if (rowCount !== 1) {
      await transaction.query("ROLLBACK");
      return res.status(404).json({ error: "票据不在回收站中或无权删除" });
    }

    // 只有未被其他票据引用的对象才进入异步删除队列。
    await transaction.query(
      `INSERT INTO storage_delete_outbox (user_id, object_key)
       SELECT so.user_id, so.object_key
       FROM ticket_storage_objects tso
       JOIN storage_objects so ON so.id = tso.storage_object_id
       WHERE tso.ticket_id = $1
         AND NOT EXISTS (
           SELECT 1
           FROM ticket_storage_objects other
           WHERE other.storage_object_id = tso.storage_object_id
             AND other.ticket_id <> $1
         )
       ON CONFLICT (user_id, object_key) DO NOTHING`,
      [id],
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
