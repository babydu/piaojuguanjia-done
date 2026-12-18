/**
 * 备份恢复协调：归档校验、图片解密、票据元数据清洗与增量事务。
 *
 * 不包含 React state；页面只需提供当前 mutation、翻译和结果回调。加密/ZIP
 * 协议仍由 BackupStreamService/JSZip 负责，本模块不改变归档格式。
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import JSZip from 'jszip';
import { encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { normalizeTagNames } from '@/services/local-storage/tag-utils';
import {
  localTicketService,
  StagedRestoreRollbackError,
  type LocalTicketMutationContext,
} from '@/services/local-storage/LocalTicketService';
import type { LocalTicket, TicketFieldDefinition } from '@/services/local-storage/types';
import {
  readRestoredLegacyCloudFields,
  readRestoredLegacyImageFields,
  readRestoredLegacyTicketFields,
  validateBackupArchiveSize,
} from './BackupRestoreValidation';
import {
  expectedBackupPaths,
  getExpectedImagePath,
  resolveBackupTimestamp,
  safeBackupTimestamp,
  type BackupData,
} from './backupValidation';
import { sanitizeRestoredStructuredTicket } from './backupFields';
import { BackupStreamReader } from './BackupStreamService';
import { buildExistingTicketTimestampMap } from './BackupSelection';

export type BackupArchive = JSZip | BackupStreamReader;
export type BackupTranslator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const EncodingType = FileSystem.EncodingType;

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function validateBackupArchive(zip: JSZip, data: BackupData): void {
  const expectedPaths = expectedBackupPaths(data);
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (!expectedPaths.has(path) || path.includes('..') || path.startsWith('/')) {
      throw new Error('备份包含未声明的文件');
    }
  }
  validateBackupArchiveSize(zip.files);
  for (const path of expectedPaths) {
    if (!zip.file(path)) throw new Error('备份缺少声明的图片文件');
  }
}

export function validateStreamArchive(archive: BackupStreamReader, data: BackupData): void {
  const expectedPaths = expectedBackupPaths(data);
  const actualPaths = archive.listEntryNames();
  if (actualPaths.length !== expectedPaths.size || actualPaths.some(path => !expectedPaths.has(path))) {
    throw new Error('备份包含未声明的文件');
  }
  for (const path of expectedPaths) {
    if (!actualPaths.includes(path)) throw new Error('备份缺少声明的图片文件');
  }
}

/** 恢复单个票据的图片与白名单元数据；仍写入暂存目录，不直接发布。 */
export async function restoreBackupTicket(
  ticket: LocalTicket,
  archive: BackupArchive,
  destinationRoot: string,
  mutation: LocalTicketMutationContext,
  fieldDefinitions: readonly TicketFieldDefinition[],
  t: BackupTranslator,
): Promise<void> {
  const isPrivate = ticket.isPrivate === true;
  const sourceImages = Array.isArray(ticket.images) ? ticket.images : [];
  const ticketDir = `${destinationRoot}/${ticket.id}`;
  const imagesDir = `${ticketDir}/images`;
  await FileSystem.makeDirectoryAsync(imagesDir, { intermediates: true });

  for (let index = 0; index < sourceImages.length; index += 1) {
    const expectedFileName = `${index}.jpg`;
    const expectedPath = getExpectedImagePath(ticket, index);
    const plainPath = `${imagesDir}/.${Crypto.randomUUID()}.plain`;
    try {
      if (archive instanceof BackupStreamReader) {
        await archive.extractEntryToFile(expectedPath, plainPath);
      } else {
        const imageFile = archive.file(expectedPath);
        if (!imageFile) throw new Error(t('备份缺少声明的图片文件: {name}', { name: expectedPath }));
        const base64Data = await imageFile.async('base64');
        await FileSystem.writeAsStringAsync(plainPath, base64Data, { encoding: EncodingType.Base64 });
      }
      const localPath = isPrivate ? `${imagesDir}/${expectedFileName}.enc` : `${imagesDir}/${expectedFileName}`;
      if (isPrivate) {
        await encryptFile(plainPath, localPath);
      } else {
        await FileSystem.moveAsync({ from: plainPath, to: localPath });
      }
      const imageInfo = await FileSystem.getInfoAsync(localPath);
      if (!imageInfo.exists) throw new Error(t('恢复图片写入失败: {name}', { name: expectedPath }));
    } finally {
      await FileSystem.deleteAsync(plainPath, { idempotent: true });
    }
  }

  // 外部时间、未知字段和非法结构化值在进入本地存储前清洗；未知 ID 的合法
  // 自定义值继续保留，避免定义暂时缺失时丢失历史数据。
  const nowIso = new Date().toISOString();
  const createdAt = safeBackupTimestamp(ticket.createdAt) ?? nowIso;
  const updatedAt = safeBackupTimestamp(ticket.updatedAt) ?? createdAt;
  const ticketData = sanitizeRestoredStructuredTicket({
    id: ticket.id,
    title: typeof ticket.title === 'string' ? ticket.title : '',
    summary: asOptionalString(ticket.summary),
    ocrText: asOptionalString(ticket.ocrText),
    collectionId: asOptionalString(ticket.collectionId),
    collectionName: ticket.collectionId ? asOptionalString(ticket.collectionName) : undefined,
    location: asOptionalString(ticket.location),
    ticketDate: asOptionalString(ticket.ticketDate),
    expiryDate: asOptionalString(ticket.expiryDate),
    notes: asOptionalString(ticket.notes),
    isPrivate,
    allowLlmProcessing: isPrivate ? ticket.allowLlmProcessing === true : undefined,
    createdAt,
    updatedAt,
    images: sourceImages.map((image, index) => ({
      id: `img_${index}`,
      fileName: `${index}.jpg`,
      localPath: isPrivate ? `images/${index}.jpg.enc` : `images/${index}.jpg`,
      thumbnailPath: undefined,
      sortOrder: index,
      ...readRestoredLegacyImageFields(image),
    })),
    tags: normalizeTagNames(ticket.tags),
    ...readRestoredLegacyTicketFields(ticket),
    amount: ticket.amount,
    currency: ticket.currency,
    customFields: ticket.customFields,
    localPath: ticketDir,
  } as LocalTicket, fieldDefinitions);
  await mutation.writeRestoredTicketMetadata(ticketDir, ticketData, destinationRoot);
}

export interface RestoreBackupSummary {
  addedTickets: number;
  updatedTickets: number;
  skippedTickets: number;
  addedImages: number;
  addedCollections: number;
  addedTags: number;
}

export interface RestoreBackupOptions {
  backupData: BackupData;
  archive: BackupArchive;
  mutation: LocalTicketMutationContext;
  fieldDefinitions: readonly TicketFieldDefinition[];
  t: BackupTranslator;
  /** 在首张票据元数据写入前保存合并定义，避免旧类型二次清洗合法值。 */
  saveMergedFieldDefinitions?: () => Promise<void>;
  onAnalyzing?: () => void;
}

export class BackupRestoreFailedError extends Error {
  constructor(
    readonly originalError: unknown,
    readonly preserveRestoreSite: boolean,
  ) {
    super(originalError instanceof Error ? originalError.message : '恢复数据失败');
    this.name = 'BackupRestoreFailedError';
  }
}

/**
 * 增量恢复合集、标签和票据。发布失败/异常时沿用原暂存回滚；若自动回滚
 * 失败，则通过 preserveRestoreSite 通知页面保留现场提示。
 */
export async function restoreBackupIncrementally({
  backupData,
  archive,
  mutation,
  fieldDefinitions,
  t,
  saveMergedFieldDefinitions,
  onAnalyzing,
}: RestoreBackupOptions): Promise<RestoreBackupSummary> {
  if (backupData.tickets.some(ticket => ticket.isPrivate) && !isPrivacySessionUnlocked()) {
    throw new BackupRestoreFailedError(new Error(t('恢复私密票据前请先解锁隐私箱')), false);
  }

  let published = false;
  let stagingRoot: string | null = null;
  const summary: RestoreBackupSummary = {
    addedTickets: 0,
    updatedTickets: 0,
    skippedTickets: 0,
    addedImages: 0,
    addedCollections: 0,
    addedTags: 0,
  };

  try {
    onAnalyzing?.();
    stagingRoot = await mutation.beginStagedRestore();
    await saveMergedFieldDefinitions?.();

    const existingIndex = await mutation.getTicketIndex();
    const existingTicketMap = await buildExistingTicketTimestampMap(
      existingIndex,
      backupData.tickets.map(ticket => ticket.id),
      id => mutation.getTicket(id),
    );

    const existingCollections = await mutation.getCollections();
    const existingCollectionsByName = new Map(existingCollections.map(collection => [collection.name, collection]));
    const collectionIdMap = new Map<string, string>();
    const stagedTicketIds: string[] = [];

    for (const collection of backupData.collections) {
      const existingCollection = existingCollectionsByName.get(collection.name);
      if (existingCollection) {
        collectionIdMap.set(collection.id, existingCollection.id);
      } else {
        const createdCollection = await mutation.createCollection(
          collection.name,
          readRestoredLegacyCloudFields(collection),
          stagingRoot,
          Crypto.randomUUID(),
        );
        existingCollectionsByName.set(createdCollection.name, { ...createdCollection, ticketCount: 0 });
        collectionIdMap.set(collection.id, createdCollection.id);
        summary.addedCollections += 1;
      }
    }

    for (const tag of backupData.tags) {
      const { created } = await mutation.ensureTagForRestore(
        tag.name,
        readRestoredLegacyCloudFields(tag),
        stagingRoot,
        Crypto.randomUUID(),
      );
      if (created) summary.addedTags += 1;
    }

    for (const ticket of backupData.tickets) {
      const backupUpdatedAt = resolveBackupTimestamp(ticket);
      const existing = existingTicketMap.get(ticket.id);
      const ticketDirectory = `${localTicketService.getBaseDir()}/tickets/${ticket.id}`;
      const ticketDirectoryInfo = await FileSystem.getInfoAsync(ticketDirectory);

      const restoredTicket = ticket.collectionId
        ? {
            ...ticket,
            collectionId: collectionIdMap.get(ticket.collectionId),
            collectionName: existingCollectionsByName.get(
              backupData.collections.find(collection => collection.id === ticket.collectionId)?.name || '',
            )?.name,
          }
        : ticket;
      if (ticket.collectionId && !restoredTicket.collectionId) {
        throw new Error(t('备份票据合集引用无效: {id}', { id: ticket.id }));
      }

      if (!existing) {
        if (ticketDirectoryInfo.exists) throw new Error(t('本地票据目录冲突: {id}', { id: ticket.id }));
        await restoreBackupTicket(restoredTicket, archive, stagingRoot, mutation, fieldDefinitions, t);
        stagedTicketIds.push(ticket.id);
        summary.addedTickets += 1;
        summary.addedImages += ticket.images.length;
      } else {
        const existingUpdatedAt = new Date(existing.updatedAt).getTime();
        if (backupUpdatedAt !== null && backupUpdatedAt > existingUpdatedAt) {
          if (!ticketDirectoryInfo.exists) throw new Error(t('本地票据目录缺失: {id}', { id: ticket.id }));
          await restoreBackupTicket(restoredTicket, archive, stagingRoot, mutation, fieldDefinitions, t);
          stagedTicketIds.push(ticket.id);
          summary.updatedTickets += 1;
          summary.addedImages += ticket.images.length;
        } else {
          summary.skippedTickets += 1;
        }
      }
    }

    await mutation.publishStagedRestores(stagingRoot, stagedTicketIds);
    published = true;

    try {
      await FileSystem.deleteAsync(stagingRoot, { idempotent: true });
    } catch (cleanupError) {
      console.error('[Backup] 恢复已完成，但暂存目录清理失败:', cleanupError);
    }
    return summary;
  } catch (error) {
    let preserveRestoreSite = error instanceof StagedRestoreRollbackError;
    if (error instanceof StagedRestoreRollbackError) {
      console.error('[Backup] 保留恢复现场:', error.stagingRoot, error.rollbackErrors);
    }
    if (!published && !preserveRestoreSite && stagingRoot) {
      try {
        await mutation.rollbackStagedRestore(stagingRoot);
      } catch (rollbackError) {
        preserveRestoreSite = true;
        console.error('[Backup] 回滚恢复暂存数据失败，保留现场:', rollbackError);
      }
    }
    throw new BackupRestoreFailedError(error, preserveRestoreSite);
  }
}

export function formatRestoreSummary(
  summary: RestoreBackupSummary,
  t: BackupTranslator,
): string {
  const details: string[] = [];
  if (summary.addedTickets > 0) details.push(t('新增 {count} 张票据', { count: summary.addedTickets }));
  if (summary.updatedTickets > 0) details.push(t('更新 {count} 张票据', { count: summary.updatedTickets }));
  if (summary.skippedTickets > 0) details.push(t('跳过 {count} 张票据', { count: summary.skippedTickets }));
  if (summary.addedCollections > 0) details.push(t('新增 {count} 个合集', { count: summary.addedCollections }));
  if (summary.addedTags > 0) details.push(t('新增 {count} 个标签', { count: summary.addedTags }));
  if (summary.addedImages > 0) details.push(t('{count} 张图片', { count: summary.addedImages }));
  return details.join('，');
}
