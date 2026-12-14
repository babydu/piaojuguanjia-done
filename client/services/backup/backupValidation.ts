import type { LocalCollection, LocalTag, LocalTicket } from '@/services/local-storage';
import {
  MAX_BACKUP_IMAGES,
  MAX_BACKUP_TICKETS,
} from './BackupRestoreValidation';

export const BACKUP_VERSION = 2;
export const MAX_BACKUP_COLLECTIONS = 10_000;
export const MAX_BACKUP_TAGS = 20_000;
export const BACKUP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface BackupManifest {
  version: number;
  appName: string;
  exportedAt: string;
  ticketCount: number;
  imageCount: number;
  platform: string;
  backupSource: 'local';
  backupTimeRange: string;
}

export interface BackupData {
  tickets: LocalTicket[];
  collections: LocalCollection[];
  tags: LocalTag[];
}

/** 仅接受合法且不晚于当前时间的 ISO 时间，未来时间视为伪造。 */
export function safeBackupTimestamp(value: unknown, now = Date.now()): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > now) return null;
  return new Date(parsed).toISOString();
}

/**
 * 增量恢复的基准时间：只接受合法且不晚于当前时间的 updatedAt / createdAt。
 * 两者都不可信时返回 null，调用方据此跳过对已有票据的覆盖。
 */
export function resolveBackupTimestamp(ticket: Pick<LocalTicket, 'updatedAt' | 'createdAt'>): number | null {
  const updated = safeBackupTimestamp(ticket.updatedAt);
  if (updated) return Date.parse(updated);
  const created = safeBackupTimestamp(ticket.createdAt);
  if (created) return Date.parse(created);
  return null;
}

export function getExpectedImagePath(ticket: Pick<LocalTicket, 'id'>, imageIndex: number): string {
  return `images/local/${ticket.id}/${imageIndex}.jpg`;
}

export function validateBackup(
  manifest: unknown,
  data: unknown,
): asserts manifest is BackupManifest & { version: number } & Record<string, unknown> {
  if (!manifest || typeof manifest !== 'object' || !data || typeof data !== 'object') {
    throw new Error('备份文件内容无效');
  }

  const typedManifest = manifest as Record<string, unknown>;
  const typedData = data as Partial<BackupData>;
  if (typedManifest.version !== BACKUP_VERSION || typedManifest.backupSource !== 'local') {
    throw new Error('备份版本或来源不受支持');
  }
  if (!Array.isArray(typedData.tickets) || !Array.isArray(typedData.collections) || !Array.isArray(typedData.tags)) {
    throw new Error('备份数据结构无效');
  }
  if (
    typedData.tickets.length > MAX_BACKUP_TICKETS ||
    typedData.collections.length > MAX_BACKUP_COLLECTIONS ||
    typedData.tags.length > MAX_BACKUP_TAGS ||
    !Number.isInteger(typedManifest.imageCount) || Number(typedManifest.imageCount) > MAX_BACKUP_IMAGES
  ) {
    throw new Error('备份文件超出容量限制');
  }
  if (typedData.tickets.length !== typedManifest.ticketCount) {
    throw new Error('备份票据数量与清单不一致');
  }
  if (typedData.tickets.some(ticket => !ticket || !BACKUP_ID_PATTERN.test(ticket.id) || typeof ticket.title !== 'string' || ticket.title.length > 500 || !Array.isArray(ticket.images) || !Array.isArray(ticket.tags))) {
    throw new Error('备份包含无效票据');
  }
  const ticketIds = new Set<string>();
  for (const ticket of typedData.tickets) {
    if (ticketIds.has(ticket.id)) throw new Error('备份包含重复票据');
    ticketIds.add(ticket.id);
    if (ticket.tags.some(tag => typeof tag !== 'string' || tag.length > 200)) {
      throw new Error('备份包含无效标签');
    }
  }
  if (typedData.collections.some(collection => !collection || typeof collection.name !== 'string' || !collection.name.trim() || collection.name.length > 200)) {
    throw new Error('备份包含无效合集');
  }
  if (typedData.tags.some(tag => !tag || typeof tag.name !== 'string' || !tag.name.trim() || tag.name.length > 200)) {
    throw new Error('备份包含无效标签');
  }
  const imageCount = typedData.tickets.reduce((total, ticket) => total + ticket.images.length, 0);
  if (imageCount !== typedManifest.imageCount) {
    throw new Error('备份图片数量与清单不一致');
  }
}

export function expectedBackupPaths(data: BackupData): Set<string> {
  const expectedPaths = new Set(['manifest.json', 'data.json']);
  for (const ticket of data.tickets) {
    ticket.images.forEach((_, imageIndex) => expectedPaths.add(getExpectedImagePath(ticket, imageIndex)));
  }
  return expectedPaths;
}
