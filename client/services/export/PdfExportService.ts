import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { unifiedStorageService } from '@/services/local-storage';
import type { LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { writePdf } from './NativePdfWriter';
import { buildPdfPages, PDF_MAX_IMAGES, PDF_MAX_SINGLE_IMAGE_BYTES, PDF_MAX_TOTAL_IMAGE_BYTES, validatePdfSourceBudget, type PdfContentOptions, type PdfLayoutOptions, type PdfTicketSource } from './pdfLayout';
import type { PdfWriteResult } from './pdfTypes';

const TICKET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EXPORT_TICKETS = 200;

export function parsePdfTicketIds(value: string | string[] | undefined): string[] {
  const raw = Array.isArray(value) ? value.join(',') : value;
  const ids = [...new Set((raw ?? '').split(',').map(id => id.trim()).filter(Boolean))];
  if (ids.length === 0) throw new Error('未选择要导出的票据');
  if (ids.length > MAX_EXPORT_TICKETS) throw new Error('单次最多导出 200 张票据');
  if (ids.some(id => !TICKET_ID_PATTERN.test(id))) throw new Error('所选票据标识无效');
  return ids;
}

async function collectTicketSources(
  ticketIds: readonly string[],
  mutation: LocalTicketMutationContext,
  content: PdfContentOptions,
  onPrivateImageDecrypted: () => void,
): Promise<PdfTicketSource[]> {
  const privacyUnlocked = isPrivacySessionUnlocked();
  const sources: PdfTicketSource[] = [];
  let totalImageBytes = 0;
  for (const id of ticketIds) {
    const ticket = await mutation.getTicket(id);
    if (!ticket) {
      throw new Error(privacyUnlocked
        ? `无法读取所选票据: ${id}`
        : '所选票据不存在或包含未解锁的私密票据，请先解锁隐私箱后重试');
    }
    const orderedImages = content.images
      ? [...ticket.images].sort((a, b) => a.sortOrder - b.sortOrder)
      : [];
    const plannedImageCount = sources.reduce((count, source) => count + source.imageUris.length, orderedImages.length);
    if (plannedImageCount > PDF_MAX_IMAGES) {
      throw new Error(`单次最多导出 ${PDF_MAX_IMAGES} 张票据图片`);
    }
    const plannedImages: Array<{ localPath: string; sourcePath: string }> = [];
    for (const image of orderedImages) {
      const sourcePath = unifiedStorageService.getTicketImageUri(ticket.id, image.localPath);
      const info = await FileSystem.getInfoAsync(sourcePath);
      const size = info.exists && typeof info.size === 'number' ? info.size : 0;
      if (!info.exists || size <= 0) throw new Error('票据图片缺失或无法读取，无法导出 PDF');
      if (size > PDF_MAX_SINGLE_IMAGE_BYTES) {
        throw new Error(`单张票据图片不能超过 ${Math.round(PDF_MAX_SINGLE_IMAGE_BYTES / 1024 / 1024)} MB`);
      }
      totalImageBytes += size;
      if (totalImageBytes > PDF_MAX_TOTAL_IMAGE_BYTES) {
        throw new Error(`所选票据图片总大小不能超过 ${Math.round(PDF_MAX_TOTAL_IMAGE_BYTES / 1024 / 1024)} MB`);
      }
      plannedImages.push({ localPath: image.localPath, sourcePath });
    }
    validatePdfSourceBudget([...sources, { ticket, imageUris: plannedImages.map(image => image.sourcePath) }], content);

    const imageUris: string[] = [];
    for (const image of plannedImages) {
      if (ticket.isPrivate && image.localPath.endsWith('.enc')) onPrivateImageDecrypted();
      const uri = await unifiedStorageService.resolveTicketImageUri(ticket.id, image.localPath);
      if (!/^(?:file|content):\/\//i.test(uri)) throw new Error('票据图片路径无效，无法导出 PDF');
      imageUris.push(uri);
    }
    sources.push({ ticket, imageUris });
  }
  return sources;
}

export interface PdfExportResult extends PdfWriteResult {
  containsPrivate: boolean;
}

/** 只允许删除本服务生成在 PDF 缓存目录内的文件。 */
export async function deletePdfExportFile(uri: string): Promise<void> {
  const directory = `${FileSystem.cacheDirectory}pdf-export/`;
  if (!uri.startsWith(directory) || !uri.endsWith('.pdf') || uri.includes('..')) {
    throw new Error('PDF 缓存路径无效');
  }
  await FileSystem.deleteAsync(uri, { idempotent: true });
}

/** 私密 PDF 在原生写入后和系统分享前都可能遇到隐私锁定，必须再次确认。 */
export async function assertPdfShareAllowed(result: PdfExportResult): Promise<void> {
  if (!result.containsPrivate || isPrivacySessionUnlocked()) return;
  await deletePdfExportFile(result.uri);
  throw new Error('隐私箱已锁定，已取消 PDF 分享并删除缓存文件');
}

export async function exportTicketsToPdf(
  ticketIds: readonly string[],
  mutation: LocalTicketMutationContext,
  options: PdfLayoutOptions,
): Promise<PdfExportResult> {
  const ids = parsePdfTicketIds(ticketIds.join(','));
  let usedPrivateImageCache = false;
  try {
    const sources = await collectTicketSources(ids, mutation, options.content, () => {
      if (usedPrivateImageCache) return;
      usedPrivateImageCache = true;
      unifiedStorageService.retainPrivateImageCache();
    });
    const pages = buildPdfPages(sources, options);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `ticket-export-${timestamp}-${Crypto.randomUUID().slice(0, 8)}.pdf`;
    const written = await writePdf(fileName, pages);
    const result: PdfExportResult = {
      ...written,
      containsPrivate: sources.some(source => source.ticket.isPrivate),
    };
    await assertPdfShareAllowed(result);
    return result;
  } finally {
    if (usedPrivateImageCache) {
      // 原生 writer 完成后释放租约并清理明文；期间隐私锁触发清理也会安全延后。
      await unifiedStorageService.releasePrivateImageCache().catch(() => undefined);
    }
  }
}

/** 仅清理超过 24 小时的 PDF 缓存，避免删除用户正在分享的文件。 */
export async function cleanupOldPdfExports(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<void> {
  const directory = `${FileSystem.cacheDirectory}pdf-export/`;
  try {
    const info = await FileSystem.getInfoAsync(directory);
    if (!info.exists) return;
    const entries = await FileSystem.readDirectoryAsync(directory);
    const cutoff = Date.now() - maxAgeMs;
    for (const entry of entries) {
      if (!entry.endsWith('.pdf')) continue;
      const fileInfo = await FileSystem.getInfoAsync(`${directory}${entry}`);
      if (fileInfo.exists && fileInfo.modificationTime && fileInfo.modificationTime < cutoff) {
        await FileSystem.deleteAsync(`${directory}${entry}`, { idempotent: true });
      }
    }
  } catch {
    // 缓存清理失败不影响导出与分享。
  }
}
