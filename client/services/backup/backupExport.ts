/**
 * 备份数据收集与归档生成。
 *
 * 平台差异仅在文件 IO：原生使用随机访问 BackupStreamWriter，Web 使用 JSZip。
 * data.json 统一由 buildBackupData 构造；本模块不处理 WebDAV 或 React state。
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import JSZip from 'jszip';
import { localTicketService, type LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import type { LocalCollection, LocalTag, LocalTicket } from '@/services/local-storage/types';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import {
  validateBackupExportCounts,
  validateBackupExportEntrySize,
  validateBackupExportMetadataSize,
  validateBackupExportSourceSize,
  validateBackupImportFileSize,
} from './BackupRestoreValidation';
import {
  BACKUP_VERSION,
  getExpectedImagePath,
  validateBackup,
  type BackupManifest,
} from './backupValidation';
import { buildBackupData, scopeBackupFieldDefinitions } from './backupFields';
import {
  scopeBackupMetadata,
  selectTicketsForBackup,
  type BackupTimeRange,
} from './BackupSelection';
import { createBackupWriter, type BackupStreamWriter } from './BackupStreamService';
import { NativeBackupFileAdapter } from './NativeBackupFileAdapter';
import { validateBackupArchive } from './backupRestore';
import type { TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';

const EncodingType = FileSystem.EncodingType;

export type BackupTranslator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export interface BackupProgressState {
  current: number;
  total: number;
  stage: string;
}

export interface GatheredBackupData {
  tickets: LocalTicket[];
  collections: LocalCollection[];
  tags: LocalTag[];
  fieldDefinitions: TicketFieldDefinition[];
}

export function yieldToUi(): Promise<void> {
  return new Promise<void>(resolve => {
    setTimeout(resolve, 0);
  });
}

export async function withBackupTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function backupStartTime(range: BackupTimeRange): Date | null {
  const now = new Date();
  const days: Partial<Record<BackupTimeRange, number>> = {
    week: 7,
    month: 30,
    quarter: 90,
    halfyear: 180,
  };
  return days[range] === undefined ? null : new Date(now.getTime() - days[range]! * 24 * 60 * 60 * 1000);
}

/** 在同一个独占 mutation 中读取范围票据及最小化的关联元数据。 */
export async function gatherBackupData(
  timeRange: BackupTimeRange,
  selectedTicketIds: string[] | null,
  mutation: LocalTicketMutationContext,
  t: BackupTranslator,
): Promise<GatheredBackupData> {
  const collections = await mutation.getCollections();
  const tags = await mutation.getTags();
  const settings = await mutation.getSettings();
  const startTime = backupStartTime(timeRange);
  const index = await mutation.getTicketIndex();
  const privacyUnlocked = isPrivacySessionUnlocked();

  if (!privacyUnlocked && timeRange !== 'selected' && index.tickets.some(item => item.isPrivate)) {
    throw new Error(t('本地包含私密票据，请先在隐私箱解锁后再备份'));
  }

  const allItems = privacyUnlocked ? await mutation.getTickets() : index.tickets;
  let scopedItems: typeof allItems;
  if (timeRange === 'selected') {
    scopedItems = selectTicketsForBackup(allItems, selectedTicketIds);
  } else if (startTime) {
    scopedItems = allItems.filter(item => new Date(item.createdAt) >= startTime);
  } else {
    scopedItems = allItems;
  }

  const tickets: LocalTicket[] = [];
  for (const item of scopedItems) {
    const ticket = await mutation.getTicket(item.id);
    if (!ticket) throw new Error(t('无法读取待备份票据: {id}', { id: item.id }));
    tickets.push(ticket);
  }

  const scopedMetadata = scopeBackupMetadata(tickets, collections, tags);
  return {
    tickets,
    ...scopedMetadata,
    fieldDefinitions: scopeBackupFieldDefinitions(
      tickets,
      settings.ticketFieldDefinitions ?? [],
      timeRange === 'all',
    ),
  };
}

export function makeBackupManifest(
  ticketCount: number,
  imageCount: number,
  timeRange: BackupTimeRange,
  t: BackupTranslator,
): BackupManifest {
  return {
    version: BACKUP_VERSION,
    appName: t('票夹管家'),
    exportedAt: new Date().toISOString(),
    ticketCount,
    imageCount,
    platform: Platform.OS,
    backupSource: 'local',
    backupTimeRange: timeRange,
  };
}

function makeBackupDataJson(data: GatheredBackupData): string {
  const backupData = buildBackupData(data);
  const json = JSON.stringify(backupData, null, 2);
  validateBackupExportMetadataSize(json);
  return json;
}

function progressFromStream(
  phase: 'writing' | 'verifying' | 'decrypting' | 'extracting',
  entryName: string | undefined,
  completedBytes: number,
  totalBytes: number | undefined,
  t: BackupTranslator,
  setProgress: (progress: BackupProgressState) => void,
): void {
  const percent = totalBytes ? Math.round(completedBytes / totalBytes * 100) : 0;
  const stage = phase === 'verifying'
    ? t('校验备份完整性 {percent}%', { percent })
    : phase === 'writing' && entryName?.startsWith('images/')
      ? t('打包图片 {percent}%', { percent })
      : phase === 'writing'
        ? t('生成备份文件 {percent}%', { percent })
        : t('正在加密备份...');
  setProgress({ current: 0, total: 0, stage });
}

export interface NativeExportResult {
  fileName: string;
  tempDirectory: string;
  tempPath: string;
  processedImages: number;
}

/** 原生流式导出并校验；分享与失败后的缓存保留由调用方决定。 */
export async function createNativeBackupArchive(options: {
  data: GatheredBackupData;
  timeRange: BackupTimeRange;
  password: string;
  cacheDirectory: string;
  adapter: NativeBackupFileAdapter;
  t: BackupTranslator;
  setProgress: (progress: BackupProgressState) => void;
}): Promise<NativeExportResult> {
  const { data, timeRange, password, cacheDirectory, adapter, t, setProgress } = options;
  const { tickets } = data;
  const totalImages = tickets.reduce((sum, ticket) => sum + ticket.images.length, 0);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `ticket-backup-${timestamp}.ticketbackup`;
  const tempDirectory = `${cacheDirectory}ticketkeeper-${Crypto.randomUUID()}/`;
  const tempPath = `${tempDirectory}${fileName}`;
  await FileSystem.makeDirectoryAsync(tempDirectory, { intermediates: true });

  let writer: BackupStreamWriter | undefined;
  let archiveVerified = false;
  let processedImages = 0;
  let sourceImageBytes = 0;
  try {
    const manifest = makeBackupManifest(tickets.length, totalImages, timeRange, t);
    const backupData = buildBackupData(data);
    const manifestJson = JSON.stringify(manifest, null, 2);
    const backupDataJson = makeBackupDataJson(data);
    validateBackup(manifest, backupData);

    writer = await createBackupWriter(adapter, tempPath, password || undefined, {
      onProgress: item => progressFromStream(
        item.phase, item.entryName, item.completedBytes, item.totalBytes, t, setProgress,
      ),
    });
    await writer.addText('manifest.json', manifestJson);
    await writer.addText('data.json', backupDataJson);

    for (const ticket of tickets) {
      for (let index = 0; index < ticket.images.length; index += 1) {
        const image = ticket.images[index];
        setProgress({
          current: processedImages + 1,
          total: totalImages,
          stage: t('读取图片 {current}/{total}', { current: processedImages + 1, total: totalImages }),
        });
        await yieldToUi();
        const imageUri = await withBackupTimeout(
          localTicketService.resolveTicketImageUri(ticket.id, image.localPath),
          30_000,
          t('读取图片路径超时 {id}/{path}', { id: ticket.id, path: image.localPath }),
        );
        const info = await withBackupTimeout(
          FileSystem.getInfoAsync(imageUri),
          30_000,
          t('检查图片信息超时 {id}/{path}', { id: ticket.id, path: image.localPath }),
        );
        if (!info.exists || typeof info.size !== 'number') throw new Error(t('备份图片不存在或大小未知'));
        sourceImageBytes += info.size;
        validateBackupExportSourceSize(sourceImageBytes);
        validateBackupExportEntrySize(info.size);
        await writer.addFileFromPath(getExpectedImagePath(ticket, index), imageUri, info.size);
        processedImages += 1;
        await yieldToUi();
      }
    }

    await writer.closeAndVerify();
    archiveVerified = true;
    writer = undefined;
    const outputInfo = await FileSystem.getInfoAsync(tempPath);
    if (!outputInfo.exists) throw new Error(t('备份文件写入失败'));
    validateBackupImportFileSize(outputInfo.size);
    return { fileName, tempDirectory, tempPath, processedImages };
  } catch (error) {
    const verified = archiveVerified || writer?.isVerified === true;
    await writer?.close().catch(() => undefined);
    if (verified) {
      // 与旧流程一致：已通过完整性校验的文件不能被当作失败临时文件删除。
      throw new Error(t('备份文件已通过完整性校验，但保存或分享未完成；已保留缓存副本，请重试导出'));
    }
    await FileSystem.deleteAsync(tempDirectory, { idempotent: true }).catch(() => undefined);
    throw error;
  }
}

export interface WebExportResult {
  fileName: string;
  zipContent: string;
  processedImages: number;
}

/** Web JSZip 导出，返回尚未加密/包装的 base64 ZIP；加密协议由页面统一处理。 */
export async function createWebBackupArchive(options: {
  data: GatheredBackupData;
  timeRange: BackupTimeRange;
  t: BackupTranslator;
  setProgress: (progress: BackupProgressState) => void;
}): Promise<WebExportResult> {
  const { data, timeRange, t, setProgress } = options;
  const { tickets } = data;
  const totalImages = tickets.reduce((sum, ticket) => sum + ticket.images.length, 0);
  const zip = new JSZip();
  const manifest = makeBackupManifest(tickets.length, totalImages, timeRange, t);
  zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });
  const backupData = buildBackupData(data);
  zip.file('data.json', makeBackupDataJson(data), { compression: 'DEFLATE' });

  const imagesFolder = zip.folder('images');
  let processedImages = 0;
  let sourceImageBytes = 0;

  for (const ticket of tickets) {
    if (ticket.images.length === 0) continue;
    const ticketFolder = imagesFolder?.folder(`local/${ticket.id}`);
    for (let index = 0; index < ticket.images.length; index += 1) {
      const image = ticket.images[index];
      try {
        setProgress({
          current: processedImages + 1,
          total: totalImages,
          stage: t('读取图片 {current}/{total}', { current: processedImages + 1, total: totalImages }),
        });
        await yieldToUi();
        const imageUri = await withBackupTimeout(
          localTicketService.resolveTicketImageUri(ticket.id, image.localPath),
          30_000,
          t('读取图片路径超时 {id}/{path}', { id: ticket.id, path: image.localPath }),
        );
        setProgress({
          current: processedImages + 1,
          total: totalImages,
          stage: t('检查图片 {current}/{total}', { current: processedImages + 1, total: totalImages }),
        });
        await yieldToUi();
        const imageInfo = await withBackupTimeout(
          FileSystem.getInfoAsync(imageUri),
          30_000,
          t('检查图片信息超时 {id}/{path}', { id: ticket.id, path: image.localPath }),
        );
        if (!imageInfo.exists || typeof imageInfo.size !== 'number') {
          throw new Error(t('备份图片不存在或大小未知'));
        }
        sourceImageBytes += imageInfo.size;
        validateBackupExportSourceSize(sourceImageBytes);
        validateBackupExportEntrySize(imageInfo.size);
        setProgress({
          current: processedImages + 1,
          total: totalImages,
          stage: t('打包图片 {current}/{total}', { current: processedImages + 1, total: totalImages }),
        });
        await yieldToUi();
        const base64 = await withBackupTimeout(
          FileSystem.readAsStringAsync(imageUri, { encoding: EncodingType.Base64 }),
          60_000,
          t('读取图片内容超时 {id}/{path}', { id: ticket.id, path: image.localPath }),
        );
        ticketFolder?.file(`${index}.jpg`, base64, { base64: true, compression: 'STORE' });
        processedImages += 1;
        await yieldToUi();
      } catch (error) {
        throw new Error(error instanceof Error
          ? t(error.message)
          : t('无法读取备份图片 {id}/{path}', { id: ticket.id, path: image.localPath }));
      }
    }
  }

  setProgress({ current: 0, total: totalImages, stage: t('生成备份文件...') });
  await yieldToUi();
  const zipContent = await zip.generateAsync({
    type: 'base64',
    compression: 'STORE',
  }, metadata => {
    const percent = Math.max(0, Math.min(100, Math.round(metadata.percent || 0)));
    setProgress({
      current: Math.min(totalImages, Math.round((percent / 100) * totalImages)),
      total: totalImages,
      stage: t('生成备份文件 {percent}%', { percent }),
    });
  });

  setProgress({ current: 0, total: 0, stage: t('校验备份完整性...') });
  await yieldToUi();
  const verificationZip = await JSZip.loadAsync(zipContent, { base64: true, checkCRC32: true });
  const verificationManifest = JSON.parse(await verificationZip.file('manifest.json')!.async('string'));
  const verificationData = JSON.parse(await verificationZip.file('data.json')!.async('string'));
  validateBackup(verificationManifest, verificationData);
  validateBackupArchive(verificationZip, verificationData);

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return {
    fileName: `ticket-backup-${timestamp}.ticketbackup`,
    zipContent,
    processedImages,
  };
}

export function validateExportCounts(data: GatheredBackupData): number {
  const imageCount = data.tickets.reduce((sum, ticket) => sum + ticket.images.length, 0);
  validateBackupExportCounts(data.tickets.length, imageCount);
  return imageCount;
}
