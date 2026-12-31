import React from 'react';
import { Alert, AppState, FlatList, Platform, Text } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import type { LocalTicket } from '@/services/local-storage';
import PdfExportRoute from '../../app/pdf-export';
import PdfExportScreen, { Thumbnail } from './index';
import { validateExport } from '@/services/export/exportModel';

let mockSearchParams: { ticketIds?: string | string[]; imageId?: string; format?: string };
let mockPrivate = false;
let mockImageCount = 2;
const mockResolveImage = jest.fn(async (_id: string, _path: string) => 'file:///synthetic-thumbnail.jpg');
const mockReleaseImage = jest.fn(async () => undefined);
const mockRetainImage = jest.fn();
let mockLocked = false;
let mockGeneration = 1;
const mockListeners = new Set<(unlocked: boolean) => void>();
const mockRender = jest.fn(); const mockPreview = jest.fn(); const mockDeliver = jest.fn(); const mockCancel = jest.fn();
const mockPick = jest.fn(); const mockForget = jest.fn(); const mockCleanup = jest.fn(); const mockConstruct = jest.fn();
const mockProgress = jest.fn();
let mockOperationActive = false;
const mockRunExclusive = async (_label: string, action: (value: unknown) => Promise<unknown>) => {
  mockOperationActive = true;
  try { return await action({ getTicketForExport: async (id: string) => mockTicket(id) }); }
  finally { mockOperationActive = false; }
};
const mockTicket = (id: string): LocalTicket => ({ id, title: `合成票据`, createdAt: '1', updatedAt: '1', isPrivate: mockPrivate, isCloudSynced: false, tags: [], images: mockImageCount === 2 ? [
  { id: 'front', fileName: 'front.jpg', localPath: 'front.jpg', sortOrder: 1 }, { id: 'back', fileName: 'back.jpg', localPath: 'back.jpg', sortOrder: 2 },
] : Array.from({ length: mockImageCount }, (_, i) => ({ id: `image-${i}`, fileName: `${i}.jpg`, localPath: `images/${i}.jpg`, thumbnailPath: `images/thumb-${i}.jpg`, sortOrder: i })) });
jest.mock('expo-router', () => ({ useFocusEffect: (cb: () => void) => require('react').useEffect(cb, [cb]) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeSearchParams: () => mockSearchParams }));
jest.mock('expo-crypto', () => ({ randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' }));
jest.mock('expo-image', () => ({ Image: require('react-native').View }));
jest.mock('@react-native-community/slider', () => ({ __esModule: true, default: require('react-native').View }));
jest.mock('@/components/Screen', () => ({ Screen: require('react-native').View }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: require('react-native').View }));
jest.mock('@/components/Motion', () => ({ PressableScale: require('react-native').Pressable }));
jest.mock('@/contexts/AppOperationContext', () => ({ useAppOperation: () => ({ runExclusive: mockRunExclusive, updateOperationProgress: mockProgress }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: { backgroundRoot: '#fff', textSecondary: '#666' } }) }));
jest.mock('expo-file-system/legacy', () => ({ getInfoAsync: async () => ({ exists: true, size: 1024 }) }));
jest.mock('@/services/local-storage', () => ({ unifiedStorageService: { retainPrivateImageCache: () => mockRetainImage(), releasePrivateImageCache: () => mockReleaseImage(), resolveTicketImageUri: (id: string, path: string) => mockResolveImage(id, path), getTicketImageUri: (_id: string, path: string) => `file:///${path}` } }));
jest.mock('@/services/security/PrivacyPasswordService', () => ({ verifyPrivacyPassword: async () => true }));
jest.mock('@/services/security/PrivacySession', () => ({
  getPrivacySessionGeneration: () => mockGeneration,
  getPrivacySessionDeadline: () => mockLocked ? 0 : Date.now() + 300000,
  subscribePrivacySession: (listener: (value: boolean) => void) => { mockListeners.add(listener); return () => mockListeners.delete(listener); },
  unlockPrivacySession: () => { mockLocked = false; mockGeneration += 1; mockListeners.forEach(listener => listener(true)); },
}));
jest.mock('@/services/export/PdfExportService', () => ({ parsePdfTicketIds: (value?: string | string[]) => {
  const ids = [...new Set((Array.isArray(value) ? value.join(',') : value || '').split(',').filter(Boolean))];
  if (!ids.length) throw new Error('未选择要导出的票据'); return ids;
} }));
jest.mock('@/services/export/NativeExport', () => ({ exportBridge: () => ({ pickDestination: mockPick, forgetDestination: mockForget, cleanupStatus: () => mockCleanup() }) }));
jest.mock('@/services/export/ExportSession', () => ({
  exportSnapshots: (tickets: LocalTicket[]) => tickets.map(ticket => ({ id: ticket.id, updatedAt: ticket.updatedAt, isPrivate: ticket.isPrivate, encrypted: false })),
  ExportSession: jest.fn().mockImplementation((...args: unknown[]) => { mockConstruct(...args); return { render: mockRender, preview: mockPreview, deliver: mockDeliver, cancel: mockCancel }; }),
}));

const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState')!;
let tree: renderer.ReactTestRenderer;
const control = (label: string) => tree.root.findAll(node => node.props.accessibilityLabel === label && node.props.onPress)[0];
const press = async (label: string) => { await act(async () => { control(label).props.onPress(); }); };
const mount = async () => { await act(async () => { tree = renderer.create(<PdfExportRoute />); }); };
const lock = () => { mockLocked = true; mockGeneration += 1; mockListeners.forEach(listener => listener(false)); };
beforeEach(() => {
  jest.useFakeTimers(); jest.clearAllMocks(); mockListeners.clear(); mockPrivate = false; mockLocked = false; mockGeneration = 1; mockImageCount = 2;
  mockForget.mockResolvedValue({ residual: 0, recoveryLimited: 0 });
  mockCleanup.mockResolvedValue({ residual: 0, recoveryLimited: 0 });
  mockResolveImage.mockReset().mockResolvedValue('file:///synthetic-thumbnail.jpg');
  jest.replaceProperty(Platform, 'OS', 'android'); Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: 'active' });
  mockSearchParams = { ticketIds: '123e4567-e89b-42d3-a456-426614174000' };
  mockRender.mockImplementation(async () => ({ id: 'task', pages: 2, count: 1, bytes: 1234, expiresAt: Date.now() + 300000 }));
  mockPreview.mockResolvedValue('file:///actual-output-preview.jpg'); mockCancel.mockResolvedValue(undefined); mockDeliver.mockResolvedValue('opened'); mockPick.mockResolvedValue('destination-token');
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _body, buttons) => { buttons?.[1]?.onPress?.(); });
});
afterEach(async () => { if (tree) await act(async () => tree.unmount()); jest.useRealTimers(); jest.restoreAllMocks(); Object.defineProperty(AppState, 'currentState', originalAppState); });

it('keeps the existing route while defaults change to image-only merged PDF', async () => {
  expect(PdfExportRoute).toBe(PdfExportScreen); await mount(); await press('生成实际预览');
  expect(mockConstruct.mock.calls[0][1][0].imageIds).toEqual(['front', 'back']);
  expect(mockConstruct.mock.calls[0][2]).toMatchObject({ format: 'pdf', layout: 'single', content: { basicInfo: false }, watermark: { enabled: false } });
  expect(mockDeliver).not.toHaveBeenCalled(); expect(mockPreview).toHaveBeenCalledWith(0);
});
it('current-image route only selects its stable image ID and defaults to JPEG', async () => {
  mockSearchParams.imageId = 'back'; await mount(); await press('生成实际预览');
  expect(mockConstruct.mock.calls[0][1][0].imageIds).toEqual(['back']); expect(mockConstruct.mock.calls[0][2].format).toBe('images');
});
it('batch route preserves ticket group order', async () => {
  mockSearchParams.ticketIds = ['b', 'a']; await mount(); await press('生成实际预览');
  expect(mockConstruct.mock.calls[0][1].map((group: { ticketId: string }) => group.ticketId)).toEqual(['b', 'a']);
});
it('missing selection and non-Android platform cannot render', async () => {
  mockSearchParams = {}; await mount(); expect(control('生成实际预览')).toBeUndefined(); expect(mockRender).not.toHaveBeenCalled();
  await act(async () => tree.unmount()); jest.replaceProperty(Platform, 'OS', 'ios'); await mount();
  expect(tree.root.findAllByType(Text).some(node => node.props.children === '当前版本仅支持 Android 本地导出')).toBe(true);
});
it('changing format invalidates preview and prevents stale external delivery', async () => {
  await mount(); await press('生成实际预览'); expect(control('系统分享')).toBeDefined();
  await press('独立 JPEG 图片'); expect(control('系统分享')).toBeUndefined(); expect(mockCancel).toHaveBeenCalled();
});
it('watermark changes debounce actual rendering and never retain stale preview', async () => {
  await mount(); await press('生成实际预览');
  const toggle = tree.root.findAll(node => node.props.accessibilityLabel === '用途水印（可关闭）' && node.props.onValueChange)[0];
  await act(async () => { toggle.props.onValueChange(true); });
  expect(control('系统分享')).toBeUndefined();
  const input = tree.root.findAll(node => node.props.accessibilityLabel === '水印用途文字，最多60字')[0];
  await act(async () => { input.props.onChangeText('仅用于测试'); });
  await act(async () => { jest.advanceTimersByTime(650); });
  expect(mockRender).toHaveBeenCalledTimes(2);
  expect(mockConstruct.mock.calls[1][2].watermark).toMatchObject({ enabled: true, text: '仅用于测试', transparency: 75, density: 'medium' });
});
it('SAF return that locks privacy requires explicit unlock, regeneration and confirmation', async () => {
  mockPrivate = true; mockPick.mockImplementation(async () => { lock(); return 'destination-token'; });
  await mount(); await press('生成实际预览'); await press('选择保存位置');
  expect(mockDeliver).not.toHaveBeenCalled(); expect(control('系统分享')).toBeUndefined();
  const input = tree.root.findAll(node => node.props.accessibilityLabel === '隐私箱密码')[0];
  await act(async () => { input.props.onChangeText('synthetic-password'); }); await press('解锁');
  expect(mockRender).toHaveBeenCalledTimes(1); expect(mockDeliver).not.toHaveBeenCalled();
  await press('生成实际预览'); await press('确认保存／重试未成功项');
  expect(Alert.alert).toHaveBeenCalledWith('确认导出未加密副本', expect.any(String), expect.any(Array), expect.any(Object));
  expect(mockDeliver).toHaveBeenCalledWith(expect.any(Object), 'destination-token');
});
it('cancelling picker or confirmation never saves or shares', async () => {
  mockPick.mockResolvedValue(null); await mount(); await press('生成实际预览'); await press('选择保存位置');
  expect(control('确认保存／重试未成功项')).toBeUndefined();
  jest.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => { buttons?.[0]?.onPress?.(); }); await press('系统分享');
  expect(mockDeliver).not.toHaveBeenCalled();
});
it.each([51, 1000])('virtualizes %i metadata rows and only resolves selected visible thumbnails', async count => {
  mockImageCount = count; mockPrivate = true; await mount();
  const list = tree.root.findByType(FlatList);
  expect(list.props.initialNumToRender).toBe(8); expect(list.props.windowSize).toBe(3);
  expect(mockResolveImage).not.toHaveBeenCalled();
  const id = mockSearchParams.ticketIds as string;
  await act(async () => { list.props.onViewableItemsChanged({ viewableItems: [1, 2, 3].map(i => ({ key: `${id}/image-${i}` })) }); });
  expect(mockResolveImage.mock.calls.length).toBeGreaterThan(0);
  expect(mockResolveImage.mock.calls.length).toBeLessThanOrEqual(3);
  expect(mockResolveImage.mock.calls.every((call: unknown[]) => String(call[1]).includes('thumb-'))).toBe(true);
  await act(async () => { list.props.onViewableItemsChanged({ viewableItems: [] }); });
  expect(mockReleaseImage.mock.calls.length).toBe(mockRetainImage.mock.calls.length);
  await act(async () => lock()); expect(tree.root.findByType(FlatList).props.data).toHaveLength(0);
});
it.each(['offscreen', 'lock'] as const)('drops late private thumbnail results after %s and releases exactly one lease', async reason => {
  mockPrivate = true; mockImageCount = 51;
  const ticket = mockTicket('synthetic'); const image = ticket.images[0];
  let finish!: (value: string) => void;
  mockResolveImage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { tree = renderer.create(<Thumbnail ticket={ticket} image={image} visible />); });
  expect(mockRetainImage).toHaveBeenCalledTimes(1);
  await act(async () => {
    if (reason === 'lock') lock(); else tree.update(<Thumbnail ticket={ticket} image={image} visible={false} />);
  });
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  await act(async () => { finish('file:///late-synthetic.jpg'); });
  expect(tree.root.findAll(node => node.props.source?.uri)).toHaveLength(0);
  expect(mockReleaseImage).toHaveBeenCalledTimes(1);
});
it.each([false, true])('missing thumbnail or legacy original alias (%s) never resolves the full original', async alias => {
  const ticket = mockTicket('synthetic');
  const image = { ...ticket.images[0], thumbnailPath: alias ? ticket.images[0].localPath : undefined };
  await act(async () => { tree = renderer.create(<Thumbnail ticket={ticket} image={image} visible />); });
  expect(mockResolveImage).not.toHaveBeenCalled(); expect(mockRetainImage).not.toHaveBeenCalled();
});
it.each([51, 1000])('single-image entry keeps %i virtual metadata rows and explicit add/remove/all/clear plus ID-card selection', async count => {
  mockImageCount = count; mockPrivate = true; mockSearchParams.imageId = `image-${count - 1}`; await mount();
  const list = () => tree.root.findByType(FlatList);
  const selected = () => list().props.data[0].group.imageIds;
  const toggleFirst = async (value: boolean) => { await act(async () => {
    tree.root.findAll(node => node.props.accessibilityLabel === '选择 图片 1' && node.props.onValueChange)[0].props.onValueChange(value);
  }); };
  expect(list().props.data).toHaveLength(count + 1);
  expect(list().props.initialNumToRender).toBe(8); expect(list().props.windowSize).toBe(3);
  expect(selected()).toEqual([`image-${count - 1}`]);
  expect(tree.root.findAllByType(Thumbnail).length).toBeLessThan(count);
  const id = mockSearchParams.ticketIds as string;
  // Visible but unselected rows, and the selected offscreen row, must resolve nothing.
  await act(async () => { list().props.onViewableItemsChanged({ viewableItems: [{ key: `${id}/image-1` }] }); });
  expect(mockResolveImage).not.toHaveBeenCalled(); expect(mockRetainImage).not.toHaveBeenCalled();
  await press('生成实际预览'); expect(mockConstruct.mock.calls[0][1][0].imageIds).toEqual([`image-${count - 1}`]);
  await toggleFirst(true); expect(selected()).toEqual([`image-${count - 1}`, 'image-0']);
  expect(mockResolveImage).not.toHaveBeenCalled(); // Newly selected image is still offscreen.
  await toggleFirst(false); expect(selected()).toEqual([`image-${count - 1}`]);
  await press('全选图片'); expect(selected()).toHaveLength(count); expect(selected()[0]).toBe(`image-${count - 1}`);
  expect(mockResolveImage.mock.calls.every((call: string[]) => call[1] === 'images/thumb-1.jpg')).toBe(true);
  await press('清除图片'); expect(selected()).toEqual([]);
  expect(mockReleaseImage.mock.calls.length).toBe(mockRetainImage.mock.calls.length);
  await toggleFirst(true);
  await act(async () => { tree.root.findAll(node => node.props.accessibilityLabel === '选择 图片 2' && node.props.onValueChange)[0].props.onValueChange(true); });
  await press('合并 PDF'); await press('证件正反面'); await press('指定为正面'); await press('生成实际预览');
  const last = mockConstruct.mock.calls[mockConstruct.mock.calls.length - 1];
  expect(last[1][0]).toMatchObject({ imageIds: ['image-0', 'image-1'], frontImageId: 'image-0' });
  expect(last[2]).toMatchObject({ format: 'pdf', layout: 'id-card' });
  expect(() => validateExport(last[1], last[2])).not.toThrow();
});
it('page selection keeps thumbnail concurrency at two and drops queued/late work on clear', async () => {
  mockImageCount = 1000; mockPrivate = true; mockSearchParams.imageId = 'image-0';
  let active = 0; let peak = 0; const finish: Array<() => void> = [];
  mockResolveImage.mockImplementation(() => new Promise(resolve => {
    active += 1; peak = Math.max(peak, active);
    finish.push(() => { active -= 1; resolve('file:///late-thumb.jpg'); });
  }));
  await mount(); await press('全选图片');
  const list = tree.root.findByType(FlatList); const id = mockSearchParams.ticketIds as string;
  await act(async () => { list.props.onViewableItemsChanged({ viewableItems: [0, 1, 2, 3, 4].map(i => ({ key: `${id}/image-${i}` })) }); });
  expect(mockResolveImage).toHaveBeenCalledTimes(2); expect(peak).toBe(2);
  await press('清除图片'); expect(mockReleaseImage).toHaveBeenCalledTimes(2);
  await act(async () => { finish.forEach(done => done()); });
  expect(active).toBe(0); expect(mockResolveImage).toHaveBeenCalledTimes(2);
  expect(tree.root.findAll(node => node.props.source?.uri === 'file:///late-thumb.jpg')).toHaveLength(0);
});
it('reports unavailable persistent permission immediately after selecting a destination', async () => {
  await mount(); await press('生成实际预览');
  mockCleanup.mockResolvedValue({ residual: 0, recoveryLimited: 1 });
  await press('选择保存位置');
  expect(tree.root.findAllByType(Text).some(node => node.props.children === '持久访问或授权释放未确认：1。重启后自动清理可能受限，请检查系统文件位置。')).toBe(true);
  expect(mockDeliver).not.toHaveBeenCalled();
});
it('cancelling save confirmation releases owned empty destination and shows cleanup failures', async () => {
  await mount(); await press('生成实际预览'); await press('选择保存位置');
  mockForget.mockResolvedValue({ residual: 1, recoveryLimited: 0 });
  jest.mocked(Alert.alert).mockImplementation((_title, _body, buttons) => { buttons?.[0]?.onPress?.(); });
  await press('确认保存／重试未成功项');
  expect(mockForget).toHaveBeenCalledWith('destination-token'); expect(mockDeliver).not.toHaveBeenCalled();
  expect(control('确认保存／重试未成功项')).toBeUndefined();
  expect(tree.root.findAllByType(Text).some(node => node.props.children === '未能确认清理的目标数量：1，请检查系统文件位置。')).toBe(true);
});
it('keeps exclusive progress open until the first actual preview resolves', async () => {
  let finish!: (uri: string) => void;
  mockPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await mount(); await press('生成实际预览');
  expect(mockOperationActive).toBe(true);
  expect(mockProgress).toHaveBeenLastCalledWith({ stage: '正在读取实际文件的首张预览', current: 0, total: 0 });
  expect(control('系统分享')).toBeUndefined();
  await act(async () => finish('file:///actual-output-preview.jpg'));
  expect(mockOperationActive).toBe(false); expect(control('系统分享')).toBeDefined();
});
it.each(['render', 'preview'])('%s failure closes progress, shows persistent visible retry and never delivers', async phase => {
  const failing = phase === 'render' ? mockRender : mockPreview;
  failing.mockRejectedValueOnce(Object.assign(new Error('secret title file:///private token'), { code: phase === 'render' ? 'PDF_BRIDGE_TYPE' : 'PREVIEW_RENDER_IO' }));
  await mount(); await press('生成实际预览');
  expect(mockOperationActive).toBe(false); expect(mockCancel).toHaveBeenCalled();
  expect(control('系统分享')).toBeUndefined(); expect(control('重试生成预览').props.disabled).toBe(false);
  // Feedback must be outside the scrollable list, even when Generate was pressed at its bottom.
  const feedback = tree.root.findAll(node => node.props.accessibilityRole === 'alert')[0];
  expect(feedback).toBeDefined();
  let parent = feedback.parent;
  while (parent) { expect(parent.type).not.toBe(FlatList); parent = parent.parent; }
  expect(feedback.findAllByType(Text).map(node => node.props.children).join(' ')).not.toContain('secret');
  expect(mockDeliver).not.toHaveBeenCalled();
  await press('重试生成预览'); expect(control('系统分享')).toBeDefined();
  expect(mockRender).toHaveBeenCalledTimes(2); expect(mockDeliver).not.toHaveBeenCalled();
});
it.each(['cancel', 'lock', 'background', 'unmount'])('drops delayed first preview after %s without reviving results', async reason => {
  mockPrivate = reason === 'lock' || reason === 'background';
  let stateListener: ((state: string) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => { stateListener ??= listener as (state: string) => void; return { remove: jest.fn() }; });
  let finish!: (uri: string) => void;
  mockPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await mount(); await press('生成实际预览');
  if (reason === 'cancel') await press('取消导出');
  else await act(async () => { if (reason === 'lock') lock(); else if (reason === 'background') stateListener?.('background'); else tree.unmount(); });
  await act(async () => finish('file:///late.jpg'));
  expect(mockOperationActive).toBe(false); expect(mockCancel).toHaveBeenCalled(); expect(mockDeliver).not.toHaveBeenCalled();
  if (reason !== 'unmount') {
    expect(control('系统分享')).toBeUndefined();
    if (reason === 'cancel') { expect(control('重试生成预览').props.disabled).toBe(false); await press('重试生成预览'); expect(control('系统分享')).toBeDefined(); }
    else expect(control('解锁')).toBeDefined();
  }
});
it('late render rejection cannot overwrite privacy-lock feedback', async () => {
  mockPrivate = true;
  let reject!: (error: Error) => void;
  mockRender.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await mount(); await press('生成实际预览'); await act(async () => lock());
  await act(async () => reject(new Error('private details')));
  expect(tree.root.findAllByType(Text).some(node => node.props.children === '隐私会话已失效，请重新解锁并预览')).toBe(true);
  expect(mockPreview).not.toHaveBeenCalled(); expect(mockOperationActive).toBe(false);
});
it('expired previews disappear and must be regenerated', async () => {
  await mount(); await press('生成实际预览'); await act(async () => { jest.advanceTimersByTime(300000); });
  expect(control('系统分享')).toBeUndefined(); expect(mockCancel).toHaveBeenCalled();
});
