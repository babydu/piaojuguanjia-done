import type { LocalTicket } from '@/services/local-storage/types';
import type { LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  getInfoAsync: jest.fn(),
  readDirectoryAsync: jest.fn(),
  deleteAsync: jest.fn(),
}));
jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => 'abcdef12-3456-7890-abcd-ef1234567890'),
}));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: {
    getTicketImageUri: jest.fn((_id: string, path: string) => `file:///images/${path}`),
    resolveTicketImageUri: jest.fn(),
    retainPrivateImageCache: jest.fn(),
    releasePrivateImageCache: jest.fn(async () => undefined),
    clearPrivateImageCache: jest.fn(async () => undefined),
  },
}));
jest.mock('@/services/security/PrivacySession', () => ({
  isPrivacySessionUnlocked: jest.fn(() => true),
}));
jest.mock('./NativePdfWriter', () => ({ writePdf: jest.fn() }));

import {
  cleanupOldPdfExports,
  exportTicketsToPdf,
  parsePdfTicketIds,
} from './PdfExportService';
import { DEFAULT_PDF_CONTENT, buildPdfPages } from './pdfLayout';
import type { PdfWriteResult } from './pdfTypes';

const fileSystem = jest.requireMock('expo-file-system/legacy') as {
  getInfoAsync: jest.Mock;
  readDirectoryAsync: jest.Mock;
  deleteAsync: jest.Mock;
};
const storageMock = jest.requireMock('@/services/local-storage').unifiedStorageService as {
  getTicketImageUri: jest.Mock;
  resolveTicketImageUri: jest.Mock;
  retainPrivateImageCache: jest.Mock;
  releasePrivateImageCache: jest.Mock;
  clearPrivateImageCache: jest.Mock;
};
const privacyMock = jest.requireMock('@/services/security/PrivacySession') as {
  isPrivacySessionUnlocked: jest.Mock;
};
const writerMock = jest.requireMock('./NativePdfWriter') as { writePdf: jest.Mock };

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ticket = (overrides: Partial<LocalTicket> = {}): LocalTicket => ({
  id: ID_A,
  title: '测试票据',
  ocrText: '识别内容',
  isPrivate: false,
  isCloudSynced: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  images: [
    { id: 'image-2', fileName: 'back.jpg', localPath: 'back.jpg', sortOrder: 2 },
    { id: 'image-1', fileName: 'front.jpg', localPath: 'front.jpg', sortOrder: 1 },
  ],
  tags: [],
  ...overrides,
});
const mutationWith = (getTicket: jest.Mock) => ({ getTicket }) as unknown as LocalTicketMutationContext;
const options = {
  content: { ...DEFAULT_PDF_CONTENT, basicInfo: false },
  margin: 'standard' as const,
  layout: 'auto' as const,
};
const result: PdfWriteResult = { uri: 'file:///cache/pdf-export/test.pdf', pageCount: 1, byteSize: 1234 };

describe('PdfExportService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    privacyMock.isPrivacySessionUnlocked.mockReturnValue(true);
    storageMock.resolveTicketImageUri.mockImplementation(async (_id: string, path: string) => `file:///images/${path}`);
    writerMock.writePdf.mockResolvedValue(result);
    fileSystem.getInfoAsync.mockImplementation(async (path: string) =>
      path.startsWith('file:///images/') ? { exists: true, size: 1024 } : { exists: false },
    );
    fileSystem.readDirectoryAsync.mockResolvedValue([]);
    fileSystem.deleteAsync.mockResolvedValue(undefined);
  });

  it('清洗、去重并校验导出票据 ID', () => {
    expect(parsePdfTicketIds(` ${ID_A}, ${ID_A} ,${ID_B} `)).toEqual([ID_A, ID_B]);
    expect(parsePdfTicketIds([`${ID_A},${ID_B}`])).toEqual([ID_A, ID_B]);
    expect(parsePdfTicketIds([ID_A, ID_B, ID_A])).toEqual([ID_A, ID_B]);
    expect(() => parsePdfTicketIds('')).toThrow('未选择');
    expect(() => parsePdfTicketIds('ticket-1')).toThrow('标识无效');
    expect(() => parsePdfTicketIds(Array.from({ length: 201 }, (_, index) =>
      `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    ).join(','))).toThrow('最多导出 200 张');
  });

  it('按 sortOrder 解析图片并调用原生 writer 生成 A4 页面', async () => {
    const getTicket = jest.fn().mockResolvedValue(ticket());

    await expect(exportTicketsToPdf([ID_A], mutationWith(getTicket), options)).resolves.toEqual({
      ...result,
      containsPrivate: false,
    });
    expect(getTicket).toHaveBeenCalledWith(ID_A);
    expect(storageMock.resolveTicketImageUri.mock.calls.map(call => call[1])).toEqual(['front.jpg', 'back.jpg']);
    expect(writerMock.writePdf).toHaveBeenCalledTimes(1);
    const [fileName, pages] = writerMock.writePdf.mock.calls[0] as [string, import('./pdfTypes').PdfRenderPage[]];
    expect(fileName).toMatch(/^ticket-export-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-abcdef12\.pdf$/);
    expect(pages[0]).toMatchObject({ width: 595, height: 842 });
    expect(pages[0].elements.filter(element => element.type === 'image').map(element => element.uri)).toEqual([
      'file:///images/front.jpg',
      'file:///images/back.jpg',
    ]);
  });

  it('未启用图片时不读取图片，并保留所选文字内容', async () => {
    await exportTicketsToPdf([ID_A], mutationWith(jest.fn().mockResolvedValue(ticket())), {
      ...options,
      content: { images: false, basicInfo: false, ocrText: true, summary: false, notes: false },
    });

    expect(storageMock.resolveTicketImageUri).not.toHaveBeenCalled();
    const pages = writerMock.writePdf.mock.calls[0][1] as import('./pdfTypes').PdfRenderPage[];
    expect(pages[0].elements.some(element => element.type === 'text' && element.text === '识别内容')).toBe(true);
  });

  it('私密图片原生写入完成后才释放缓存租约', async () => {
    const privateTicket = ticket({
      isPrivate: true,
      images: [{ id: 'private-image', fileName: 'private.jpg', localPath: 'private.jpg.enc', sortOrder: 0 }],
    });
    let finishWrite!: (value: PdfWriteResult) => void;
    writerMock.writePdf.mockImplementation(() => new Promise<PdfWriteResult>(resolve => { finishWrite = resolve; }));
    const exporting = exportTicketsToPdf([ID_A], mutationWith(jest.fn().mockResolvedValue(privateTicket)), options);
    await new Promise<void>(resolve => setImmediate(resolve));

    expect(storageMock.retainPrivateImageCache).toHaveBeenCalledTimes(1);
    expect(storageMock.releasePrivateImageCache).not.toHaveBeenCalled();
    finishWrite(result);
    await expect(exporting).resolves.toEqual({ ...result, containsPrivate: true });
    expect(storageMock.releasePrivateImageCache).toHaveBeenCalledTimes(1);
    expect(storageMock.releasePrivateImageCache.mock.invocationCallOrder[0])
      .toBeGreaterThan(writerMock.writePdf.mock.invocationCallOrder[0]);
  });

  it('私密 PDF 写入期间锁定会话时删除文件并取消分享', async () => {
    const privateTicket = ticket({
      isPrivate: true,
      images: [{ id: 'private-image', fileName: 'private.jpg', localPath: 'private.jpg.enc', sortOrder: 0 }],
    });
    privacyMock.isPrivacySessionUnlocked
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);

    await expect(exportTicketsToPdf(
      [ID_A],
      mutationWith(jest.fn().mockResolvedValue(privateTicket)),
      options,
    )).rejects.toThrow('隐私箱已锁定');
    expect(fileSystem.deleteAsync).toHaveBeenCalledWith(result.uri, { idempotent: true });
    expect(storageMock.releasePrivateImageCache).toHaveBeenCalledTimes(1);
  });

  it('锁定态无法读取私密票据时提示先解锁', async () => {
    privacyMock.isPrivacySessionUnlocked.mockReturnValue(false);
    await expect(exportTicketsToPdf(
      [ID_A],
      mutationWith(jest.fn().mockResolvedValue(null)),
      options,
    )).rejects.toThrow('请先解锁隐私箱');
    expect(writerMock.writePdf).not.toHaveBeenCalled();
  });

  it('超长单段文本在进入排版前拒绝，避免无界消耗内存', () => {
    expect(() => buildPdfPages([{ ticket: ticket({ notes: '长'.repeat(100_001) }), imageUris: [] }], {
      ...options,
      content: { images: false, basicInfo: false, ocrText: false, summary: false, notes: true },
    })).toThrow('不能超过 100000 个字符');
  });

  it('创建第 201 页时立即停止排版', () => {
    expect(() => buildPdfPages([{ ticket: ticket({ notes: '行\n'.repeat(30_000) }), imageUris: [] }], {
      ...options,
      content: { images: false, basicInfo: false, ocrText: false, summary: false, notes: true },
    })).toThrow('最多支持 200 页');
  });

  it('图片 URI 无效或缺失时不生成 PDF', async () => {
    storageMock.resolveTicketImageUri.mockResolvedValue('https://example.test/image.jpg');
    await expect(exportTicketsToPdf(
      [ID_A],
      mutationWith(jest.fn().mockResolvedValue(ticket())),
      options,
    )).rejects.toThrow('图片路径无效');
    expect(writerMock.writePdf).not.toHaveBeenCalled();
  });

  it('解析图片前拒绝超过累计图片预算的选择', async () => {
    const manyImages = ticket({
      images: Array.from({ length: 1001 }, (_, index) => ({
        id: `image-${index}`,
        fileName: `${index}.jpg`,
        localPath: `${index}.jpg`,
        sortOrder: index,
      })),
    });
    await expect(exportTicketsToPdf([ID_A], mutationWith(jest.fn().mockResolvedValue(manyImages)), {
      ...options,
      content: { images: true, basicInfo: false, ocrText: false, summary: false, notes: false },
    })).rejects.toThrow('最多导出 1000 张票据图片');
    expect(storageMock.resolveTicketImageUri).not.toHaveBeenCalled();
    expect(writerMock.writePdf).not.toHaveBeenCalled();
  });

  it('解析图片前拒绝超过累计字节预算的选择', async () => {
    const manyImages = ticket({
      images: Array.from({ length: 257 }, (_, index) => ({
        id: `image-${index}`,
        fileName: `${index}.jpg`,
        localPath: `${index}.jpg`,
        sortOrder: index,
      })),
    });
    fileSystem.getInfoAsync.mockResolvedValue({ exists: true, size: 1024 * 1024 });
    await expect(exportTicketsToPdf([ID_A], mutationWith(jest.fn().mockResolvedValue(manyImages)), {
      ...options,
      content: { images: true, basicInfo: false, ocrText: false, summary: false, notes: false },
    })).rejects.toThrow('图片总大小不能超过 256 MB');
    expect(storageMock.resolveTicketImageUri).not.toHaveBeenCalled();
    expect(writerMock.writePdf).not.toHaveBeenCalled();
  });

  it('仅删除超过 24 小时的 PDF 缓存，保留新文件和其他文件', async () => {
    const now = Date.now();
    const cutoff = now - 24 * 60 * 60 * 1000;
    fileSystem.getInfoAsync.mockImplementation(async (path: string) => {
      if (path === 'file:///cache/pdf-export/') return { exists: true, isDirectory: true };
      if (path.endsWith('/old.pdf')) return { exists: true, modificationTime: cutoff - 1 };
      if (path.endsWith('/fresh.pdf')) return { exists: true, modificationTime: cutoff + 60_000 };
      return { exists: true, modificationTime: cutoff - 1 };
    });
    fileSystem.readDirectoryAsync.mockResolvedValue(['old.pdf', 'fresh.pdf', 'note.txt', 'writing.tmp']);

    await cleanupOldPdfExports();

    expect(fileSystem.deleteAsync.mock.calls).toEqual([
      ['file:///cache/pdf-export/old.pdf', { idempotent: true }],
    ]);
  });

  it('缓存清理失败不影响导出服务', async () => {
    fileSystem.getInfoAsync.mockRejectedValue(new Error('cache unavailable'));
    await expect(cleanupOldPdfExports()).resolves.toBeUndefined();
  });
});
