export const MAX_BACKUP_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_BACKUP_ENTRY_BYTES = 20 * 1024 * 1024;
export const MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
export const MAX_BACKUP_EXPORT_SOURCE_BYTES = 60 * 1024 * 1024;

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
