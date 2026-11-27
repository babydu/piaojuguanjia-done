export const MAX_BACKUP_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_BACKUP_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_BACKUP_EXPORT_SOURCE_BYTES = 60 * 1024 * 1024;
export const MAX_BACKUP_TICKETS = 10_000;
export const MAX_BACKUP_IMAGES = 50_000;

type ArchiveEntry = {
  dir?: boolean;
  _data?: {
    uncompressedSize?: number;
  };
};

export function validateBackupImportFileSize(size: number | null | undefined): void {
  if (size !== undefined && size !== null && (!Number.isFinite(size) || size < 1 || size > MAX_BACKUP_FILE_BYTES)) {
    throw new Error('备份文件大小超出限制');
  }
}

export function validateBackupExportSourceSize(size: number): void {
  if (!Number.isFinite(size) || size < 0 || size > MAX_BACKUP_EXPORT_SOURCE_BYTES) {
    throw new Error('待备份图片总大小超出限制');
  }
}

export function validateBackupExportCounts(ticketCount: number, imageCount: number): void {
  if (!Number.isInteger(ticketCount) || ticketCount < 0 || ticketCount > MAX_BACKUP_TICKETS) {
    throw new Error('待备份票据数量超出限制');
  }
  if (!Number.isInteger(imageCount) || imageCount < 0 || imageCount > MAX_BACKUP_IMAGES) {
    throw new Error('待备份图片数量超出限制');
  }
}

export function validateBackupExportEntrySize(size: number): void {
  if (!Number.isFinite(size) || size < 0 || size > MAX_BACKUP_ENTRY_BYTES) {
    throw new Error('单张备份图片超出大小限制');
  }
}

export function validateBackupExportMetadataSize(json: string): void {
  if (new TextEncoder().encode(json).byteLength > MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES) {
    throw new Error('待备份元数据超出大小限制');
  }
}

export function validateBackupArchiveSize(entries: Record<string, ArchiveEntry>): void {
  let totalUncompressedBytes = 0;

  for (const entry of Object.values(entries)) {
    if (entry.dir) continue;

    const size = entry._data?.uncompressedSize;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0 || size > MAX_BACKUP_ENTRY_BYTES) {
      throw new Error('备份包含超出限制的文件');
    }

    totalUncompressedBytes += size;
    if (totalUncompressedBytes > MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('备份解压后的总大小超出限制');
    }
  }
}

type LegacyTicketFields = {
  isCloudSynced?: unknown;
  cloudId?: unknown;
  lastSyncAt?: unknown;
  tagIds?: unknown;
};

export type RestoredLegacyTicketFields = {
  isCloudSynced: boolean;
  cloudId?: string;
  lastSyncAt?: string;
  tagIds?: string[];
};

function boundedCompatString(value: unknown, maxLength: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : undefined;
}

export type RestoredLegacyCloudFields = {
  isCloudSynced: boolean;
  cloudId?: string;
};

/** 清洗旧合集、标签和票据共用的历史云字段；不触发任何云端操作。 */
export function readRestoredLegacyCloudFields(value: unknown): RestoredLegacyCloudFields {
  const fields = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    isCloudSynced: fields.isCloudSynced === true,
    cloudId: boundedCompatString(fields.cloudId, 512),
  };
}

/** 旧备份中的云字段不再参与业务，但恢复时必须有界保留，避免兼容数据被静默丢弃。 */
export function readRestoredLegacyTicketFields(ticket: LegacyTicketFields): RestoredLegacyTicketFields {
  const lastSyncAt = typeof ticket.lastSyncAt === 'string' ? Date.parse(ticket.lastSyncAt) : Number.NaN;
  const tagIds = Array.isArray(ticket.tagIds)
    ? ticket.tagIds
        .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200)
        .slice(0, 1000)
    : [];

  return {
    ...readRestoredLegacyCloudFields(ticket),
    lastSyncAt: Number.isFinite(lastSyncAt) && lastSyncAt <= Date.now()
      ? new Date(lastSyncAt).toISOString()
      : undefined,
    tagIds: tagIds.length > 0 ? tagIds : undefined,
  };
}

export function readRestoredLegacyImageFields(image: unknown): { cloudUrl?: string; cloudThumbnailUrl?: string } {
  if (!image || typeof image !== 'object') return {};
  const value = image as Record<string, unknown>;
  return {
    cloudUrl: boundedCompatString(value.cloudUrl, 2048),
    cloudThumbnailUrl: boundedCompatString(value.cloudThumbnailUrl, 2048),
  };
}
