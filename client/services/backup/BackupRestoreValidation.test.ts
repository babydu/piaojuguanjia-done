import {
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_EXPORT_SOURCE_BYTES,
  MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES,
  validateBackupArchiveSize,
  validateBackupImportFileSize,
  validateBackupExportSourceSize,
  validateBackupExportCounts,
  validateBackupExportEntrySize,
  validateBackupExportMetadataSize,
  readRestoredLegacyCloudFields,
  readRestoredLegacyImageFields,
  readRestoredLegacyTicketFields,
} from './BackupRestoreValidation';

describe('BackupRestoreValidation', () => {
  it('接受限制范围内的备份文件与归档条目', () => {
    expect(() => validateBackupImportFileSize(MAX_BACKUP_FILE_BYTES)).not.toThrow();
    expect(() => validateBackupArchiveSize({
      'manifest.json': { _data: { uncompressedSize: 1024 } },
      'images/local/ticket/0.jpg': { _data: { uncompressedSize: 2048 } },
    })).not.toThrow();
  });

  it('拒绝超出加密文件大小限制的导入', () => {
    expect(() => validateBackupImportFileSize(MAX_BACKUP_FILE_BYTES + 1)).toThrow('备份文件大小超出限制');
  });

  it('拒绝总解压大小超出限制的归档', () => {
    const entries = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => [
        `image-${index}.bin`,
        { _data: { uncompressedSize: 20 * 1024 * 1024 } },
      ]),
    );

    expect(() => validateBackupArchiveSize(entries)).toThrow('备份解压后的总大小超出限制');
  });

  it('拒绝没有可验证大小的归档条目', () => {
    expect(() => validateBackupArchiveSize({
      'manifest.json': { _data: {} },
    })).toThrow('备份包含超出限制的文件');
  });

  it('拒绝导出源图片总大小超过限制', () => {
    expect(() => validateBackupExportSourceSize(MAX_BACKUP_EXPORT_SOURCE_BYTES + 1)).toThrow('待备份图片总大小超出限制');
  });

  it('校验导出票数、图片数、单图与元数据大小', () => {
    expect(() => validateBackupExportCounts(10_000, 50_000)).not.toThrow();
    expect(() => validateBackupExportCounts(10_001, 0)).toThrow('待备份票据数量超出限制');
    expect(() => validateBackupExportCounts(0, 50_001)).toThrow('待备份图片数量超出限制');
    expect(() => validateBackupExportEntrySize(20 * 1024 * 1024)).not.toThrow();
    expect(() => validateBackupExportEntrySize(20 * 1024 * 1024 + 1)).toThrow('单张备份图片超出大小限制');
    expect(() => validateBackupExportMetadataSize('{}')).not.toThrow();
    const encodeSpy = jest.spyOn(TextEncoder.prototype, 'encode').mockReturnValue({
      byteLength: MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES + 1,
    } as Uint8Array);
    expect(() => validateBackupExportMetadataSize('{}')).toThrow('待备份元数据超出大小限制');
    encodeSpy.mockRestore();
  });

  it('有界保留合集与标签共用的历史云字段', () => {
    expect(readRestoredLegacyCloudFields({ isCloudSynced: true, cloudId: 'collection-cloud-id' })).toEqual({
      isCloudSynced: true,
      cloudId: 'collection-cloud-id',
    });
    expect(readRestoredLegacyCloudFields({ isCloudSynced: 1, cloudId: 'x'.repeat(513) })).toEqual({
      isCloudSynced: false,
      cloudId: undefined,
    });
    expect(readRestoredLegacyCloudFields(null)).toEqual({ isCloudSynced: false, cloudId: undefined });
  });

  it('恢复时有界保留历史云字段，并规范时间格式', () => {
    expect(readRestoredLegacyTicketFields({
      isCloudSynced: true,
      cloudId: 'legacy-cloud-id',
      lastSyncAt: '2026-01-02T08:00:00+08:00',
      tagIds: ['cloud-tag-1', 'cloud-tag-2'],
    })).toEqual({
      isCloudSynced: true,
      cloudId: 'legacy-cloud-id',
      lastSyncAt: '2026-01-02T00:00:00.000Z',
      tagIds: ['cloud-tag-1', 'cloud-tag-2'],
    });
    expect(readRestoredLegacyImageFields({
      cloudUrl: 'https://legacy.example.com/image.jpg',
      cloudThumbnailUrl: 'https://legacy.example.com/thumb.jpg',
    })).toEqual({
      cloudUrl: 'https://legacy.example.com/image.jpg',
      cloudThumbnailUrl: 'https://legacy.example.com/thumb.jpg',
    });
  });

  it('丢弃畸形、超长或未来时间的兼容字段', () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(readRestoredLegacyTicketFields({
      isCloudSynced: 'true',
      cloudId: 'x'.repeat(513),
      lastSyncAt: future,
      tagIds: ['valid', 42, 'x'.repeat(201)],
    })).toEqual({
      isCloudSynced: false,
      cloudId: undefined,
      lastSyncAt: undefined,
      tagIds: ['valid'],
    });
    expect(readRestoredLegacyImageFields({ cloudUrl: 'x'.repeat(2049) })).toEqual({
      cloudUrl: undefined,
      cloudThumbnailUrl: undefined,
    });
  });
});
