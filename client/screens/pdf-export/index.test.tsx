import React from 'react';
import { Platform, Text, View } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import PdfExportRoute from '../../app/pdf-export';
import PdfExportScreen from './index';

let mockSearchParams: { ticketIds?: string | string[] } = {
  ticketIds: '123e4567-e89b-42d3-a456-426614174000',
};

jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeSearchParams: () => mockSearchParams,
}));

jest.mock('@expo/vector-icons', () => {
  const ReactModule = require('react');
  const { Text: MockText } = require('react-native');
  return {
    FontAwesome6: (props: { name: string }) => ReactModule.createElement(MockText, null, props.name),
  };
});

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/components/Screen', () => {
  const ReactModule = require('react');
  const { View: MockView } = require('react-native');
  return { Screen: ({ children }: { children: React.ReactNode }) => ReactModule.createElement(MockView, null, children) };
});
jest.mock('@/components/AppHeader', () => {
  const ReactModule = require('react');
  const { View: MockView } = require('react-native');
  return { __esModule: true, default: () => ReactModule.createElement(MockView) };
});
jest.mock('@/components/Motion', () => {
  const ReactModule = require('react');
  const { Pressable: MockPressable } = require('react-native');
  return { PressableScale: MockPressable };
});
jest.mock('@/contexts/AppOperationContext', () => ({
  useAppOperation: () => ({ runExclusive: jest.fn(async (_label: string, operation: (mutation: unknown) => Promise<unknown>) => operation({})) }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: { backgroundRoot: '#fff', textSecondary: '#666' } }),
}));
jest.mock('@/services/export/PdfExportService', () => ({
  sharePdfExport: jest.fn(async (_result: unknown, share: () => Promise<void>) => share()),
  cleanupOldPdfExports: jest.fn(),
  deletePdfExportFile: jest.fn(async () => undefined),
  exportTicketsToPdf: jest.fn(),
  parsePdfTicketIds: (value: string | string[]) => {
    const raw = Array.isArray(value) ? value.join(',') : value;
    const ids = [...new Set((raw ?? '').split(',').map(id => id.trim()).filter(Boolean))];
    if (ids.length === 0) throw new Error('未选择要导出的票据');
    return ids;
  },
}));

const sharingMock = jest.requireMock('expo-sharing') as {
  isAvailableAsync: jest.Mock;
  shareAsync: jest.Mock;
};
const pdfServiceMock = jest.requireMock('@/services/export/PdfExportService') as {
  deletePdfExportFile: jest.Mock;
  exportTicketsToPdf: jest.Mock;
  sharePdfExport: jest.Mock;
};

describe('PdfExportScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.replaceProperty(Platform, 'OS', 'android');
    mockSearchParams = { ticketIds: '123e4567-e89b-42d3-a456-426614174000' };
    sharingMock.isAvailableAsync.mockResolvedValue(true);
    sharingMock.shareAsync.mockResolvedValue(undefined);
    pdfServiceMock.exportTicketsToPdf.mockResolvedValue({
      uri: 'file:///cache/pdf-export/test.pdf',
      pageCount: 1,
      byteSize: 1234,
      containsPrivate: false,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('registers the PDF screen through the Expo Router app route', () => {
    expect(PdfExportRoute).toBe(PdfExportScreen);
  });

  it('renders the selected-ticket summary and export controls', async () => {
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PdfExportRoute />);
    });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContainEqual(
      '已选择 1 张票据，将在本机生成 A4 PDF，不会上传票据数据。',
    );
    expect(tree.root.findAll(node => node.props.accessibilityLabel === '生成并分享 PDF').length).toBeGreaterThan(0);
    expect(tree.root.findAllByType(View).length).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('展示列表分享传入的多张票据，并保持导出按钮可用', async () => {
    mockSearchParams = {
      ticketIds: [
        '123e4567-e89b-42d3-a456-426614174000',
        '123e4567-e89b-42d3-a456-426614174001',
      ],
    };
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PdfExportRoute />);
    });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContainEqual(
      '已选择 2 张票据，将在本机生成 A4 PDF，不会上传票据数据。',
    );
    const exportButton = tree.root.findAll(node => node.props.accessibilityLabel === '生成并分享 PDF')[0];
    expect(exportButton.props.disabled).toBe(false);
    await act(async () => tree.unmount());
  });

  it('缺少路由选择时明确提示并禁用导出，不再显示可分享的 0 张状态', async () => {
    mockSearchParams = {};
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PdfExportRoute />);
    });
    expect(tree.root.findAllByType(Text).some(node => node.props.children === '未选择要导出的票据')).toBe(true);
    const exportButton = tree.root.findAll(node => node.props.accessibilityLabel === '生成并分享 PDF')[0];
    expect(exportButton.props.disabled).toBe(true);
    await act(async () => tree.unmount());
  });

  it('系统分享完成后延迟删除本次明文 PDF 缓存，避免接收方读取竞态', async () => {
    jest.useFakeTimers();
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PdfExportRoute />);
    });
    const exportButton = tree.root.findAll(node => node.props.accessibilityLabel === '生成并分享 PDF')[0];
    await act(async () => { await exportButton.props.onPress(); });

    expect(sharingMock.shareAsync).toHaveBeenCalledWith('file:///cache/pdf-export/test.pdf', expect.any(Object));
    expect(pdfServiceMock.sharePdfExport).toHaveBeenCalledWith(expect.objectContaining({ containsPrivate: false }), expect.any(Function));
    expect(pdfServiceMock.deletePdfExportFile).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(pdfServiceMock.deletePdfExportFile).toHaveBeenCalledWith('file:///cache/pdf-export/test.pdf');
    expect(pdfServiceMock.deletePdfExportFile.mock.invocationCallOrder[0])
      .toBeGreaterThan(sharingMock.shareAsync.mock.invocationCallOrder[0]);
    await act(async () => tree.unmount());
  });

  it('用户取消或系统分享失败时也延迟清理本次 PDF 缓存', async () => {
    jest.useFakeTimers();
    sharingMock.shareAsync.mockRejectedValue(new Error('share cancelled'));
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<PdfExportRoute />);
    });
    const exportButton = tree.root.findAll(node => node.props.accessibilityLabel === '生成并分享 PDF')[0];
    await act(async () => { await exportButton.props.onPress(); });

    expect(pdfServiceMock.deletePdfExportFile).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(pdfServiceMock.deletePdfExportFile).toHaveBeenCalledWith('file:///cache/pdf-export/test.pdf');
    await act(async () => tree.unmount());
  });
});
