import express, { type Request, type Response } from 'express';
import { authMiddleware, getAuthenticatedUserId, getUserPreferences } from '../middleware/auth.js';
import { hasValidPrivacyAccess } from '../services/privacy-access.js';
import { getSupabaseClient } from '../storage/database/supabase-client.js';
import { listTickets } from './query-service.js';
import { processImageUrls } from './images.js';
import { mapTicketBase } from './serialization.js';
import { assertTicketRow, isUnknownRecord, type TicketRow, type UnknownRecord } from './types.js';

const router = express.Router();

router.get('/', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const tickets = await listTickets(req, userId, {
      tagId: req.query.tagId,
      collectionId: req.query.collectionId,
      sort: req.query.sort ?? 'newest',
      mode: 'list',
    });
    res.json({ success: true, tickets });
  } catch (error) {
    console.error('获取票据列表失败:', error);
    res.status(500).json({ error: '获取票据列表失败' });
  }
});

router.get('/search', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const tickets = await listTickets(req, userId, {
      tagId: req.query.tagId,
      collectionId: req.query.collectionId,
      sort: req.query.sort ?? 'relevance',
      keyword: req.query.keyword,
      mode: 'search',
    });
    res.json({ success: true, tickets });
  } catch (error) {
    console.error('搜索票据失败:', error);
    res.status(500).json({ error: '搜索票据失败' });
  }
});

interface DeletedTicketRow extends TicketRow {
  recycleId: string;
  ticketId: string;
  deletedAt: unknown;
  title: string | null;
}

function readDeletedRows(rows: readonly unknown[]): DeletedTicketRow[] {
  const result: DeletedTicketRow[] = [];
  for (const raw of rows) {
    if (!isUnknownRecord(raw)) continue;
    const recycleId = raw.id;
    const ticketId = raw.ticket_id;
    if (typeof recycleId !== 'string' || typeof ticketId !== 'string') continue;
    result.push({
      ...raw,
      id: recycleId,
      recycleId,
      ticketId,
      deletedAt: raw.deleted_at ?? null,
      title: typeof raw.ticket_title === 'string' ? raw.ticket_title : null,
    });
  }
  return result;
}

router.get('/deleted', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const client = getSupabaseClient();
    const preferences = await getUserPreferences(req, client);
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const canViewPrivate = preferences.allowPrivateCloudStorage === true && hasValidPrivacyAccess(req);

    const result = await client.raw(`
      SELECT
        rb.id, rb.ticket_id, rb.deleted_at,
        t.id AS current_ticket_id, t.title AS ticket_title, t.is_private,
        t.summary, t.ocr_text, t.collection_id, t.location, t.ticket_date,
        t.expiry_date, t.notes, t.device_id, t.is_cloud_synced,
        t.created_at, t.updated_at, t.amount, t.currency, t.custom_fields
      FROM recycle_bin rb
      JOIN tickets t ON rb.ticket_id = t.id AND t.user_id = rb.user_id
      WHERE rb.user_id = $1 AND rb.deleted_at >= $2
        AND (t.is_private = false OR $3::boolean = true)
      ORDER BY rb.deleted_at DESC
    `, [userId, thirtyDaysAgo.toISOString(), canViewPrivate]);
    const deletedTickets = readDeletedRows(result.rows);
    if (deletedTickets.length === 0) {
      res.json({ success: true, tickets: [] });
      return;
    }

    const ticketIds = deletedTickets.map((ticket) => ticket.ticketId);
    const placeholders = ticketIds.map((_id, index) => `$${index + 1}`).join(',');
    const imagesResult = await client.raw(
      `SELECT id, ticket_id, url, thumbnail_url, sort_order
       FROM images i JOIN tickets t ON t.id = i.ticket_id AND t.user_id = i.user_id
       WHERE i.ticket_id IN (${placeholders})`,
      ticketIds,
    );
    const imagesMap = new Map<string, Array<{
      id: unknown; url: string; thumbnailUrl: string; sortOrder: unknown;
    }>>();
    for (const row of imagesResult.rows) {
      if (!isUnknownRecord(row) || typeof row.ticket_id !== 'string' || typeof row.url !== 'string') continue;
      const list = imagesMap.get(row.ticket_id) || [];
      list.push({
        id: row.id,
        url: row.url,
        thumbnailUrl: typeof row.thumbnail_url === 'string' && row.thumbnail_url ? row.thumbnail_url : row.url,
        sortOrder: row.sort_order,
      });
      imagesMap.set(row.ticket_id, list);
    }

    const tickets = await Promise.all(deletedTickets.map(async (item) => {
      const row = assertTicketRow({ ...item, id: item.ticketId });
      const base = mapTicketBase(row);
      const images = await processImageUrls(imagesMap.get(item.ticketId) || []);
      return {
        id: item.recycleId,
        ticketId: item.ticketId,
        deletedAt: item.deletedAt,
        ticket: {
          ...base,
          // 回收站旧响应只含 title/images；新增字段按任务要求统一提供，其他详细字段保持可用。
          images: images.map((image) => ({
            id: image.id,
            url: image.url,
            thumbnailUrl: image.thumbnailUrl,
            sortOrder: image.sortOrder,
          })),
        },
      };
    }));
    res.json({ success: true, tickets });
  } catch (error) {
    console.error('获取回收站失败:', error);
    res.status(500).json({ error: '获取回收站失败' });
  }
});

function idFromRow(row: unknown, snakeKey = 'id'): string | null {
  if (!isUnknownRecord(row)) return null;
  const value = row[snakeKey] ?? row[snakeKey.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())];
  return typeof value === 'string' ? value : null;
}

router.get('/stats', authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const client = getSupabaseClient();
    const deletedResponse = await client
      .from<UnknownRecord>('recycle_bin')
      .select('ticket_id')
      .eq('user_id', userId);
    if (deletedResponse.error) console.error('[STATS] 获取回收站数据失败:', deletedResponse.error);
    const deletedTickets = Array.isArray(deletedResponse.data) ? deletedResponse.data : [];

    const deletedTicketIds = deletedTickets
      .map((row) => idFromRow(row, 'ticket_id'))
      .filter((id): id is string => Boolean(id));
    const deletedFilter = deletedTicketIds.length > 0
      ? { column: 'id', value: `(${deletedTicketIds.join(',')})` }
      : null;

    let ticketCount = 0;
    let countQuery = client.from<UnknownRecord>('tickets').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    if (deletedFilter) countQuery = countQuery.not(deletedFilter.column, 'in', deletedFilter.value);
    const countResult = await countQuery;
    if (countResult.error) console.error('[STATS] 票据计数查询失败:', countResult.error);
    ticketCount = countResult.count || 0;

    let idsQuery = client.from<UnknownRecord>('tickets').select('id').eq('user_id', userId);
    if (deletedFilter) idsQuery = idsQuery.not('id', 'in', deletedFilter.value);
    const idsResponse = await idsQuery;
    const userTickets = Array.isArray(idsResponse.data) ? idsResponse.data : [];
    const userTicketIds = userTickets.map((row) => idFromRow(row)).filter((id): id is string => Boolean(id));

    let imageCount = 0;
    if (userTicketIds.length > 0) {
      const { count, error } = await client
        .from<UnknownRecord>('images')
        .select('id', { count: 'exact', head: true })
        .in('ticket_id', userTicketIds);
      if (error) console.error('[STATS] 图片计数查询失败:', error);
      imageCount = count || 0;
    }

    let ocrCount = 0;
    let ocrQuery = client.from<UnknownRecord>('tickets')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .not('ocr_text', 'is', null);
    if (deletedFilter) ocrQuery = ocrQuery.not('id', 'in', deletedFilter.value);
    const ocrResult = await ocrQuery;
    if (ocrResult.error) console.error('[STATS] OCR计数查询失败:', ocrResult.error);
    ocrCount = ocrResult.count || 0;

    const storageUsedBytes = imageCount * 500 * 1024;
    const { data: user } = await client
      .from<UnknownRecord>('users')
      .select('storage_limit, member_level')
      .eq('id', userId)
      .single();
    const userRecord = isUnknownRecord(user) ? user : {};
    const storageLimit = typeof userRecord.storage_limit === 'number'
      ? userRecord.storage_limit
      : typeof userRecord.storageLimit === 'number' ? userRecord.storageLimit : 1073741824;
    const memberLevel = typeof userRecord.member_level === 'string'
      ? userRecord.member_level
      : typeof userRecord.memberLevel === 'string' ? userRecord.memberLevel : 'free';

    res.json({
      success: true,
      stats: {
        ticketCount,
        imageCount,
        ocrCount,
        storageUsed: storageUsedBytes,
        storageLimit,
        memberLevel,
      },
    });
  } catch (error) {
    console.error('获取统计数据失败:', error);
    res.status(500).json({ error: '获取统计数据失败' });
  }
});

export default router;
