import {
  getFileExtension,
  isSafeRelativeImagePath,
  isSafeRestoreStagingRoot,
  isSafeTicketId,
} from './storagePaths';

describe('storagePaths', () => {
  it('只接受票据目录内的单层图片文件名', () => {
    expect(isSafeRelativeImagePath('images/original_0.jpg')).toBe(true);
    expect(isSafeRelativeImagePath('images/thumb_a.enc')).toBe(true);
    expect(isSafeRelativeImagePath('../outside.jpg')).toBe(false);
    expect(isSafeRelativeImagePath('images/../outside.jpg')).toBe(false);
    expect(isSafeRelativeImagePath('images/nested/original.jpg')).toBe(false);
    expect(isSafeRelativeImagePath('trash/original.jpg')).toBe(false);
  });

  it('只接受安全票据 ID', () => {
    expect(isSafeTicketId('00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isSafeTicketId('ticket_1')).toBe(true);
    expect(isSafeTicketId('../ticket')).toBe(false);
    expect(isSafeTicketId('a/b')).toBe(false);
  });

  it('恢复暂存根目录必须位于当前用户的 import-staging 下且只有一级 ID', () => {
    const baseDir = 'file:///docs/TicketManager';
    expect(isSafeRestoreStagingRoot(baseDir, `${baseDir}/import-staging/restore-1`)).toBe(true);
    expect(isSafeRestoreStagingRoot(baseDir, `${baseDir}/import-staging/../tickets`)).toBe(false);
    expect(isSafeRestoreStagingRoot(baseDir, `${baseDir}/import-staging/nested/root`)).toBe(false);
    expect(isSafeRestoreStagingRoot(baseDir, 'file:///docs/other/import-staging/restore-1')).toBe(false);
  });

  it('从 URI 提取小写扩展名并忽略查询参数', () => {
    expect(getFileExtension('file:///image.JPG?token=abc')).toBe('jpg');
    expect(getFileExtension('file:///image')).toBeNull();
  });
});
