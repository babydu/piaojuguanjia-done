import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { unifiedStorageService } from '@/services/local-storage';
import type { LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import { getPrivacySessionGeneration, isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { writePdf } from './NativePdfWriter';
import { buildPdfPages, PDF_MAX_IMAGES, PDF_MAX_SINGLE_IMAGE_BYTES, PDF_MAX_TOTAL_IMAGE_BYTES, validatePdfSourceBudget, type PdfContentOptions, type PdfLayoutOptions, type PdfTicketSource } from './pdfLayout';
import type { PdfWriteResult } from './pdfTypes';

const TICKET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EXPORT_TICKETS = 200;
const PDF_EXPORT_DIRECTORY = `${FileSystem.cacheDirectory}pdf-export/`;
const PDF_EXPIRY_MANIFEST = `${PDF_EXPORT_DIRECTORY}.expiry.json`;
const PDF_RETENTION_MS = 5 * 60 * 1000;

interface PdfExpiryManifest {
  version: 1;
  files: Record<string, number>;
}

interface PrivatePdfResources {
  generation: number;
  release?: () => Promise<void>;
}

// 不改变 PdfExportResult 的公开结构；资源与会话代次仅随本次导出结果传递。
const privatePdfResources = new WeakMap<PdfExportResult, PrivatePdfResources>();
let pdfMetadataTail: Promise<void> = Promise.resolve();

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
      // 公开票也可能异常引用密文；只要实际解析密文，就必须持有缓存租约并标记 PDF 为私密。
      if (image.localPath.endsWith('.enc') || sourcePath.endsWith('.enc')) onPrivateImageDecrypted();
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

function getPdfFileName(uri: string): string {
  if (!uri.startsWith(PDF_EXPORT_DIRECTORY) || !uri.endsWith('.pdf') || uri.includes('..')) {
    throw new Error('PDF 缓存路径无效');
  }
  const fileName = uri.slice(PDF_EXPORT_DIRECTORY.length);
  if (!fileName || /[/\\]/.test(fileName)) throw new Error('PDF 缓存路径无效');
  return fileName;
}

function runPdfMetadataTask<T>(task: () => Promise<T>): Promise<T> {
  const result = pdfMetadataTail.then(task, task);
  pdfMetadataTail = result.then(() => undefined, () => undefined);
  return result;
}

async function readPdfExpiryManifest(): Promise<PdfExpiryManifest> {
  try {
    const raw = await FileSystem.readAsStringAsync(PDF_EXPIRY_MANIFEST, { encoding: FileSystem.EncodingType.UTF8 });
    const parsed = JSON.parse(raw) as Partial<PdfExpiryManifest> | null;
    if (parsed?.version !== 1 || !parsed.files || typeof parsed.files !== 'object') return { version: 1, files: {} };
    const files: Record<string, number> = {};
    for (const [name, expiresAt] of Object.entries(parsed.files)) {
      if (name.endsWith('.pdf') && !/[/\\]/.test(name) && typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
        files[name] = expiresAt;
      }
    }
    return { version: 1, files };
  } catch {
    // manifest 损坏或尚未创建时，仍可用修改时间执行兼容清理。
    return { version: 1, files: {} };
  }
}

async function writePdfExpiryManifest(manifest: PdfExpiryManifest): Promise<void> {
  await FileSystem.writeAsStringAsync(PDF_EXPIRY_MANIFEST, JSON.stringify(manifest), { encoding: FileSystem.EncodingType.UTF8 });
}

async function updatePdfExpiry(uri: string, expiresAt: number | null): Promise<void> {
  const fileName = getPdfFileName(uri);
  await runPdfMetadataTask(async () => {
    const manifest = await readPdfExpiryManifest();
    if (expiresAt === null) delete manifest.files[fileName];
    else manifest.files[fileName] = expiresAt;
    await writePdfExpiryManifest(manifest);
  });
}

/** 只允许删除本服务生成在 PDF 缓存目录内的文件。 */
export async function deletePdfExportFile(uri: string): Promise<void> {
  getPdfFileName(uri);
  await FileSystem.deleteAsync(uri, { idempotent: true });
  await updatePdfExpiry(uri, null).catch(() => undefined);
}

async function assertPrivatePdfShareAllowed(uri: string, containsPrivate: boolean, generation?: number): Promise<void> {
  if (!containsPrivate) return;
  const unlocked = isPrivacySessionUnlocked();
  if (unlocked && (generation === undefined || generation === getPrivacySessionGeneration())) return;
  await deletePdfExportFile(uri);
  throw new Error('隐私箱已锁定，已取消 PDF 分享并删除缓存文件');
}

/** 私密 PDF 在原生写入后和系统分享前都可能遇到隐私锁定，必须再次确认。 */
export async function assertPdfShareAllowed(result: PdfExportResult): Promise<void> {
  await assertPrivatePdfShareAllowed(result.uri, result.containsPrivate, privatePdfResources.get(result)?.generation);
}

/** 释放本次导出转移给分享流程的缓存租约；重复调用安全。 */
export async function releasePdfExportResources(result: PdfExportResult): Promise<void> {
  const resources = privatePdfResources.get(result);
  if (!resources) return;
  privatePdfResources.delete(result);
  await resources.release?.().catch(() => undefined);
}

/** 将隐私检查与系统分享放在同一租约生命周期内，缩小检查到 shareAsync 的窗口。 */
export async function sharePdfExport(result: PdfExportResult, share: () => Promise<void>): Promise<void> {
  let shareStarted = false;
  try {
    await assertPdfShareAllowed(result);
    shareStarted = true;
    await share();
  } finally {
    // 分享返回后重新计算 5 分钟，避免长时间分享耗光导出时登记的保留期。
    if (shareStarted) await updatePdfExpiry(result.uri, Date.now() + PDF_RETENTION_MS).catch(() => undefined);
    await releasePdfExportResources(result);
  }
}

export async function exportTicketsToPdf(
  ticketIds: readonly string[],
  mutation: LocalTicketMutationContext,
  options: PdfLayoutOptions,
): Promise<PdfExportResult> {
  const ids = parsePdfTicketIds(ticketIds.join(','));
  const privacyGeneration = getPrivacySessionGeneration();
  let usedPrivateImageCache = false;
  let leaseTransferred = false;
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
    const containsPrivate = usedPrivateImageCache || sources.some(source => source.ticket.isPrivate);
    const result: PdfExportResult = { ...written, containsPrivate };
    // 先持久化到期时间；即使分享后的 JS 定时器随进程死亡，下次启动仍会清理。
    await updatePdfExpiry(result.uri, Date.now() + PDF_RETENTION_MS).catch(() => undefined);
    await assertPrivatePdfShareAllowed(result.uri, containsPrivate, privacyGeneration);
    if (containsPrivate) {
      let released = false;
      privatePdfResources.set(result, {
        generation: privacyGeneration,
        ...(usedPrivateImageCache ? {
          release: async () => {
            if (released) return;
            released = true;
            await unifiedStorageService.releasePrivateImageCache().catch(() => undefined);
          },
        } : {}),
      });
      leaseTransferred = usedPrivateImageCache;
    }
    return result;
  } finally {
    if (usedPrivateImageCache && !leaseTransferred) {
      await unifiedStorageService.releasePrivateImageCache().catch(() => undefined);
    }
  }
}

/** 按持久化到期记录清理 PDF；旧文件回退到修改时间，过期 .tmp 同样清理。 */
export async function cleanupOldPdfExports(maxAgeMs: number = 24 * 60 * 60 * 1000): Promise<void> {
  try {
    await runPdfMetadataTask(async () => {
      const info = await FileSystem.getInfoAsync(PDF_EXPORT_DIRECTORY);
      if (!info.exists) return;
      const entries = await FileSystem.readDirectoryAsync(PDF_EXPORT_DIRECTORY);
      const manifest = await readPdfExpiryManifest();
      const now = Date.now();
      const cutoff = now - maxAgeMs;
      let changed = false;
      for (const entry of entries) {
        if (entry === '.expiry.json') continue;
        const isPdf = entry.endsWith('.pdf');
        if (!isPdf && !entry.endsWith('.tmp')) continue;
        const path = `${PDF_EXPORT_DIRECTORY}${entry}`;
        const fileInfo = await FileSystem.getInfoAsync(path);
        if (!fileInfo.exists) {
          if (Object.prototype.hasOwnProperty.call(manifest.files, entry)) {
            delete manifest.files[entry];
            changed = true;
          }
          continue;
        }
        const recordedExpiry = isPdf ? manifest.files[entry] : undefined;
        const expired = typeof recordedExpiry === 'number'
          ? recordedExpiry <= now
          : Boolean(fileInfo.modificationTime && fileInfo.modificationTime < cutoff);
        if (expired) {
          await FileSystem.deleteAsync(path, { idempotent: true });
          delete manifest.files[entry];
          changed = true;
        }
      }
      for (const [name, expiresAt] of Object.entries(manifest.files)) {
        if (!entries.includes(name) || expiresAt <= now) {
          delete manifest.files[name];
          changed = true;
        }
      }
      if (changed || Object.keys(manifest.files).length > 0) await writePdfExpiryManifest(manifest);
    });
  } catch {
    // 缓存清理失败不影响导出与分享。
  }
}
