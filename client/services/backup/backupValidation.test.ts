import {
  BACKUP_VERSION,
  expectedBackupPaths,
  getExpectedImagePath,
  resolveBackupTimestamp,
  safeBackupTimestamp,
  validateBackup,
  type BackupData,
  type BackupManifest,
} from './backupValidation';

const ticketId = '11111111-1111-4111-8111-111111111111';
const now = Date.parse('2026-12-14T00:00:00.000Z');

function makeData(overrides: Partial<BackupData> = {}): BackupData {
  return {
    tickets: [{
      id: ticketId,
      title: '测试票据',
      images: [{ id: 'img-1', uri: 'file:///tmp/a.jpg', sortOrder: 0 }],
      tags: ['餐饮'],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    } as BackupData['tickets'][number]],
    collections: [],
    tags: [],
    ...overrides,
  };
}

function makeManifest(data: BackupData): BackupManifest {
  return {
    version: BACKUP_VERSION,
    appName: '票夹管家',
    exportedAt: '2026-12-03T00:00:00.000Z',
    ticketCount: data.tickets.length,
    imageCount: data.tickets.reduce((sum, ticket) => sum + ticket.images.length, 0),
    platform: 'android',
    backupSource: 'local',
    backupTimeRange: 'all',
  };
}

describe('backupValidation', () => {
  it('接受清单与数据一致的合法备份', () => {
    const data = makeData();
    expect(() => validateBackup(makeManifest(data), data)).not.toThrow();
  });

  it('拒绝票据数量或图片数量不一致', () => {
    const data = makeData();
    expect(() => validateBackup({ ...makeManifest(data), ticketCount: 2 }, data)).toThrow('票据数量');
    expect(() => validateBackup({ ...makeManifest(data), imageCount: 0 }, data)).toThrow('图片数量');
  });

  it('拒绝重复票据 ID、非法 ID 与无效标签', () => {
    const data = makeData();
    const duplicate = makeData({ tickets: [data.tickets[0], data.tickets[0]] });
    expect(() => validateBackup(makeManifest(duplicate), duplicate)).toThrow('重复票据');
    const badId = makeData({ tickets: [{ ...data.tickets[0], id: '../escape' }] });
    expect(() => validateBackup(makeManifest(badId), badId)).toThrow('无效票据');
    const badTag = makeData({ tickets: [{ ...data.tickets[0], tags: [42 as unknown as string] }] });
    expect(() => validateBackup(makeManifest(badTag), badTag)).toThrow('无效标签');
  });

  it('未来/非法时间戳不参与增量恢复基准', () => {
    expect(safeBackupTimestamp('2026-12-15T00:00:00.000Z', now)).toBeNull();
    expect(safeBackupTimestamp('not-a-date', now)).toBeNull();
    expect(safeBackupTimestamp('2026-12-02T00:00:00.000Z', now)).toBe('2026-12-02T00:00:00.000Z');
    expect(resolveBackupTimestamp({
      updatedAt: 'future',
      createdAt: '2026-12-01T00:00:00.000Z',
    })).toBe(Date.parse('2026-12-01T00:00:00.000Z'));
  });

  it('生成与导出一致的图片路径和完整归档集合', () => {
    const data = makeData();
    expect(getExpectedImagePath(data.tickets[0], 0)).toBe(`images/local/${ticketId}/0.jpg`);
    expect([...expectedBackupPaths(data)]).toEqual([
      'manifest.json',
      'data.json',
      `images/local/${ticketId}/0.jpg`,
    ]);
  });
});
