import { globalStorage } from '../storage/global-storage.js';
import { getConfiguredStorageKey } from '../storage/storage-key.js';
import type { ImageRow, TicketImage } from './types.js';

const storage = globalStorage;

/** 为历史对象 key 生成短期签名 URL；无效 key 或失败时保持旧行为（过滤该图）。 */
export async function getSignedImageUrl(key: string): Promise<string> {
  try {
    const storageKey = getConfiguredStorageKey(key);
    if (!storageKey) {
      console.warn('[Storage] 已拒绝未配置对象存储的历史图片引用');
      return '';
    }
    return await storage.generatePresignedUrl({
      key: storageKey,
      expireTime: 2592000,
    });
  } catch (error) {
    console.error('[getSignedImageUrl] 生成签名URL失败:', error);
    return '';
  }
}

export function normalizeImageRow(row: ImageRow): TicketImage | null {
  if (typeof row.url !== 'string' || !row.url) return null;
  const thumbnailUrl = typeof row.thumbnail_url === 'string' && row.thumbnail_url
    ? row.thumbnail_url
    : row.url;
  return {
    ...row,
    url: row.url,
    thumbnailUrl,
  };
}

export function normalizeCamelImageRow(row: ImageRow): TicketImage | null {
  const url = row.url;
  if (typeof url !== 'string' || !url) return null;
  const thumbnailUrl = typeof row.thumbnailUrl === 'string' && row.thumbnailUrl
    ? row.thumbnailUrl
    : (typeof row.thumbnail_url === 'string' && row.thumbnail_url ? row.thumbnail_url : url);
  return { ...row, url, thumbnailUrl };
}

export async function processImageUrls(images: readonly TicketImage[]): Promise<TicketImage[]> {
  if (!images || images.length === 0) return [];

  const [urls, thumbnailUrls] = await Promise.all([
    Promise.all(images.map((image) => getSignedImageUrl(image.url))),
    Promise.all(images.map((image) => getSignedImageUrl(image.thumbnailUrl || image.url))),
  ]);

  return images
    .map((image, index) => ({
      ...image,
      url: urls[index] ?? '',
      thumbnailUrl: thumbnailUrls[index] ?? '',
    }))
    .filter((image) => Boolean(image.url));
}

export function groupImages(rows: readonly unknown[]): Map<string, TicketImage[]> {
  const map = new Map<string, TicketImage[]>();
  for (const raw of rows) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const row = raw as ImageRow;
    const ticketId = row.ticket_id;
    if (typeof ticketId !== 'string') continue;
    const image = normalizeImageRow(row);
    if (!image) continue;
    const list = map.get(ticketId) || [];
    list.push({
      id: row.id,
      url: image.url,
      thumbnailUrl: image.thumbnailUrl,
      sortOrder: row.sort_order,
    });
    map.set(ticketId, list);
  }
  return map;
}
