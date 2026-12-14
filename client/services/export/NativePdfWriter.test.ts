import { NativeModules, Platform } from 'react-native';

import { writePdf } from './NativePdfWriter';
import type { PdfRenderElement, PdfRenderPage, PdfWriteResult } from './pdfTypes';

jest.mock('react-native', () => ({
  NativeModules: {
    TicketKeeperPdf: {
      writePdf: jest.fn(),
    },
  },
  Platform: { OS: 'android' },
}));

const nativeWritePdf = NativeModules.TicketKeeperPdf.writePdf as jest.Mock;
const mutablePlatform = Platform as { OS: string };
const originalNativeWriter = NativeModules.TicketKeeperPdf;

const elements: PdfRenderElement[] = [
  {
    type: 'text',
    text: 'TicketKeeper PDF',
    x: 40,
    y: 40,
    width: 300,
    fontSize: 16,
    lineHeight: 22,
    color: '#FF112233',
    bold: true,
    align: 'left',
    maxLines: 2,
  },
  {
    type: 'image',
    uri: 'file:///tmp/receipt.jpg',
    x: 40,
    y: 80,
    width: 120,
    height: 160,
  },
  {
    type: 'line',
    x1: 40,
    y1: 260,
    x2: 340,
    y2: 260,
    color: '#112233',
    strokeWidth: 1,
  },
];

function createPage(overrides: Partial<PdfRenderPage> = {}): PdfRenderPage {
  return {
    width: 595,
    height: 842,
    elements,
    ...overrides,
  };
}

describe('NativePdfWriter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mutablePlatform.OS = 'android';
    NativeModules.TicketKeeperPdf = originalNativeWriter;
  });

  afterEach(() => {
    // 平台对象可能被其他原生桥测试共享，失败用例也必须还原。
    mutablePlatform.OS = 'android';
    NativeModules.TicketKeeperPdf = originalNativeWriter;
  });

  it('calls TicketKeeperPdf.writePdf with the original file name and pages', async () => {
    const pages = [createPage()];
    const result: PdfWriteResult = {
      uri: 'file:///data/user/0/com.ticketkeeper.app/cache/pdf-export/receipt.pdf',
      pageCount: 1,
      byteSize: 1234,
    };
    nativeWritePdf.mockResolvedValueOnce(result);

    await expect(writePdf('receipt.pdf', pages)).resolves.toBe(result);
    expect(nativeWritePdf).toHaveBeenCalledTimes(1);
    expect(nativeWritePdf).toHaveBeenCalledWith('receipt.pdf', pages);
  });

  it('propagates the native rejection unchanged', async () => {
    const error = new Error('PDF 文件已存在，请更换文件名');
    nativeWritePdf.mockRejectedValueOnce(error);

    await expect(writePdf('receipt.pdf', [createPage()])).rejects.toBe(error);
    expect(nativeWritePdf).toHaveBeenCalledWith('receipt.pdf', [createPage()]);
  });

  it.each(['ios', 'web'])('rejects clearly on the %s platform', async (platform) => {
    mutablePlatform.OS = platform;

    await expect(writePdf('receipt.pdf', [createPage()])).rejects.toThrow('本地 PDF 写入仅支持 Android');
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });

  it('reports an unavailable native module on Android', async () => {
    delete NativeModules.TicketKeeperPdf;

    await expect(writePdf('receipt.pdf', [createPage()])).rejects.toThrow(
      '本地 PDF 写入模块不可用，请重新构建 Android 应用',
    );
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('rejects an empty file name before invoking native code', async (fileName) => {
    await expect(writePdf(fileName, [createPage()])).rejects.toThrow('PDF 文件名不能为空');
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });

  it('rejects an empty page list before invoking native code', async () => {
    await expect(writePdf('receipt.pdf', [])).rejects.toThrow('PDF 页面不能为空');
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });

  it.each([
    { width: 0, height: 842 },
    { width: 595.5, height: 842 },
    { width: 595, height: Number.NaN },
    { width: 595, height: Number.POSITIVE_INFINITY },
    { width: 71, height: 842 },
    { width: 595, height: 2001 },
  ])('rejects invalid page dimensions %# before invoking native code', async (dimensions) => {
    await expect(writePdf('receipt.pdf', [createPage(dimensions)])).rejects.toThrow();
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });

  it('rejects empty page elements before invoking native code', async () => {
    await expect(writePdf('receipt.pdf', [createPage({ elements: [] })])).rejects.toThrow(
      '第 1 页绘制元素数量必须为 1-500',
    );
    expect(nativeWritePdf).not.toHaveBeenCalled();
  });
});
