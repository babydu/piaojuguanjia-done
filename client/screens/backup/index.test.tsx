import React from 'react';
import { Platform, Text, TextInput } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import BackupScreen from './index';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { BackupStreamReader } from '@/services/backup/BackupStreamService';
import type { BackupData, BackupManifest } from '@/services/backup/backupValidation';

jest.setTimeout(20_000);

/* ---------- 可调参数 ---------- */

const TICKET_ID = '123e4567-e89b-42d3-a456-426614174000';
const NATIVE_FILE_NAME = 'ticket-backup-2026-01-01T00-00-00.ticketbackup';
const TEMP_DIR = 'file:///cache/ticketkeeper-123e4567-e89b-42d3-a456-426614174000/';
const TEMP_PATH = `${TEMP_DIR}${NATIVE_FILE_NAME}`;
const ZIP_CONTENT = 'UEsDBAoAAAAAAJ1nZVg=';
const PICKED_URI = 'file:///picked/backup.ticketbackup';
const OWNED_URI_PATTERN = /^file:\/\/\/cache\/import-[0-9a-f-]+\.ticketbackup$/;

const manifest: BackupManifest = {
  version: 2,
  appName: '票夹管家',
  exportedAt: '2026-01-01T00:00:00.000Z',
  ticketCount: 1,
  imageCount: 0,
  platform: 'android',
  backupSource: 'local',
  backupTimeRange: 'all',
};

const backupData: BackupData = {
  tickets: [{
    id: TICKET_ID,
    title: '合成票据',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    isPrivate: false,
    isCloudSynced: false,
    tags: [],
    images: [],
  } as BackupData['tickets'][number]],
  collections: [],
  tags: [],
};

const exportTickets = [{
  id: TICKET_ID,
  title: '合成票据',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  isPrivate: false,
  isCloudSynced: false,
  tags: [],
  images: [
    { id: 'front', fileName: '0.jpg', localPath: 'images/0.jpg', sortOrder: 0 },
    { id: 'back', fileName: '1.jpg', localPath: 'images/1.jpg', sortOrder: 1 },
  ],
}];

const gatheredData = { tickets: exportTickets, collections: [], tags: [], fieldDefinitions: [] };

const encryptedEnvelope = {
  format: 'ticketkeeper-encrypted-backup',
  version: 2,
  encryption: {
    algorithm: 'ChaCha20-Poly1305',
    kdf: { algorithm: 'PBKDF2-SHA-256', iterations: 210_000, salt: 'c2FsdA==', saltEncoding: 'base64-text' },
    nonce: 'bm9uY2U=',
    aad: 'ticketkeeper-backup:v2',
  },
  ciphertext: 'Y2lwaGVy',
};

const restoreSummary = {
  addedTickets: 1,
  updatedTickets: 0,
  skippedTickets: 0,
  addedImages: 0,
  addedCollections: 0,
  addedTags: 0,
};

/* ---------- mock 句柄 ---------- */

const mockToastShow = jest.fn();
const mockProgress = jest.fn();
const mockGetStats = jest.fn();
const mockGetSettings = jest.fn();
const mockInitialize = jest.fn(async () => undefined);
const mockUpdateSettingsWithinMutation = jest.fn(async () => undefined);
const mockClearPrivateImageCache = jest.fn(async () => undefined);
const mockGather = jest.fn();
const mockCreateNative = jest.fn();
const mockCreateWeb = jest.fn();
const mockShare = jest.fn(async () => undefined);
const mockEncrypt = jest.fn();
const mockDecrypt = jest.fn();
const mockDownload = jest.fn();
const mockOpen = jest.fn();
const mockRestore = jest.fn();
const mockUploadWebDav = jest.fn();
const mockPickDocument = jest.fn();
const mockReleaseArchive = jest.fn(async () => true);
const mockRunExclusive = jest.fn(async (_label: string, action: (mutation: unknown) => Promise<unknown>) => action({
  getSettings: () => mockGetSettings(),
}));

let mockProbeFormat: string | undefined = 'ticketkeeper-encrypted-stream';

jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: (...args: unknown[]) => mockToastShow(...args) } }));
jest.mock('expo-router', () => ({
  // 只在挂载时聚焦一次，避免每次渲染都重新加载统计数据。
  useFocusEffect: (callback: () => void) => { require('react').useEffect(callback, []); },
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: (...args: unknown[]) => mockShare(...args) }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: (...args: unknown[]) => mockPickDocument(...args) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => '123e4567-e89b-42d3-a456-426614174000' }));
jest.mock('expo-file-system/legacy', () => ({
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
  cacheDirectory: 'file:///cache/',
  copyAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
  readAsStringAsync: jest.fn(async () => ''),
  getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })),
  makeDirectoryAsync: jest.fn(async () => undefined),
  writeAsStringAsync: jest.fn(async () => undefined),
  moveAsync: jest.fn(async () => undefined),
}));
jest.mock('@/components/Screen', () => ({ Screen: require('react-native').View }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: require('react-native').View }));
jest.mock('@/components/ThemedText', () => ({ ThemedText: require('react-native').Text }));
jest.mock('@/components/Motion', () => ({
  PressableScale: require('react-native').Pressable,
  MotionModal: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) =>
    visible ? require('react').createElement(require('react-native').View, null, children) : null,
}));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: require('react-native').View }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeSearchParams: () => ({}) }));
jest.mock('@/contexts/AppOperationContext', () => ({
  useAppOperation: () => ({ runExclusive: mockRunExclusive, updateOperationProgress: mockProgress }),
}));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: {
    getStorageStats: (...args: unknown[]) => mockGetStats(...args),
    getSettings: (...args: unknown[]) => mockGetSettings(...args),
    initialize: (...args: unknown[]) => mockInitialize(...args),
    updateSettingsWithinMutation: (...args: unknown[]) => mockUpdateSettingsWithinMutation(...args),
  },
}));
jest.mock('@/services/local-storage/LocalTicketService', () => ({
  localTicketService: { clearPrivateImageCache: (...args: unknown[]) => mockClearPrivateImageCache(...args) },
}));
jest.mock('@/services/security/PrivacySession', () => ({ isPrivacySessionUnlocked: () => true }));
jest.mock('@/services/security/PrivateStorageCryptoService', () => ({ encryptFile: jest.fn(async () => undefined) }));
jest.mock('@/services/backup/BackupCryptoService', () => ({
  MIN_BACKUP_PASSWORD_LENGTH: 4,
  MAX_BACKUP_PASSWORD_LENGTH: 8,
  MIN_IMPORT_BACKUP_PASSWORD_LENGTH: 1,
  MAX_IMPORT_BACKUP_PASSWORD_LENGTH: 1024,
  encryptBackupPayload: (...args: unknown[]) => mockEncrypt(...args),
  decryptBackupPayload: (...args: unknown[]) => mockDecrypt(...args),
  wrapPlainBackupPayload: (payload: string) => ({ format: 'ticketkeeper-plain-backup', version: 1, payload }),
  isEncryptedBackupEnvelope: (value: Record<string, unknown> | null) =>
    Boolean(value) && value?.format === 'ticketkeeper-encrypted-backup' && typeof value?.ciphertext === 'string',
  isPlainBackupEnvelope: (value: Record<string, unknown> | null) =>
    Boolean(value) && value?.format === 'ticketkeeper-plain-backup' && typeof value?.payload === 'string',
}));
jest.mock('@/services/backup/BackupStreamService', () => {
  class MockBackupStreamReader {
    entries: Record<string, string>;
    constructor(entries: Record<string, string>) {
      this.entries = entries;
    }
    async readText(name: string): Promise<string> {
      return this.entries[name];
    }
    listEntryNames(): string[] {
      return Object.keys(this.entries);
    }
    async close(): Promise<void> {
      return undefined;
    }
  }
  class MockBackupReaderReleaseRegistry {
    async release(): Promise<boolean> {
      return mockReleaseArchive();
    }
    async retry(): Promise<unknown[]> {
      return [];
    }
  }
  return {
    BackupStreamReader: MockBackupStreamReader,
    BackupReaderReleaseRegistry: MockBackupReaderReleaseRegistry,
    openBackupFile: (...args: unknown[]) => mockOpen(...args),
    createBackupWriter: jest.fn(),
  };
});
jest.mock('@/services/backup/NativeBackupFileAdapter', () => ({
  NativeBackupFileAdapter: class {
    openFile() {
      return {
        readAt: (position: number) => (position === 0 ? mockProbePrefix() : mockProbeHeader()),
        close: () => undefined,
      };
    }
  },
}));
jest.mock('@/services/backup/WebBackupDownload', () => ({ downloadBackupInBrowser: (...args: unknown[]) => mockDownload(...args) }));
jest.mock('@/services/backup/WebDavBackupService', () => {
  class MockWebDavUploadStateUnknownError extends Error {}
  return {
    WebDavUploadStateUnknownError: MockWebDavUploadStateUnknownError,
    uploadWebDavBackup: (...args: unknown[]) => mockUploadWebDav(...args),
    preserveWebDavUploadAfterFailure: (upload: object, error: unknown) =>
      error instanceof MockWebDavUploadStateUnknownError ? { ...upload, stateUnknown: true } : upload,
    shouldAttemptAutoBackup: () => false,
  };
});
jest.mock('@/services/backup/backupExport', () => ({
  gatherBackupData: (...args: unknown[]) => mockGather(...args),
  createNativeBackupArchive: (...args: unknown[]) => mockCreateNative(...args),
  createWebBackupArchive: (...args: unknown[]) => mockCreateWeb(...args),
  yieldToUi: () => Promise.resolve(),
}));
jest.mock('@/services/backup/backupRestore', () => {
  const actual = jest.requireActual('@/services/backup/backupRestore');
  return {
    validateBackupArchive: actual.validateBackupArchive,
    validateStreamArchive: actual.validateStreamArchive,
    formatRestoreSummary: actual.formatRestoreSummary,
    BackupRestoreFailedError: actual.BackupRestoreFailedError,
    restoreBackupIncrementally: (...args: unknown[]) => mockRestore(...args),
  };
});

/* ---------- 工具 ---------- */

let tree: ReactTestRenderer;

const flatten = (children: unknown): string => [children].flat(Infinity).map(String).join('');
const texts = (): string[] => tree.root.findAllByType(Text).map(node => flatten(node.props.children));
const hasText = (value: string): boolean => texts().includes(value);
const withText = (label: string) => tree.root.findAll(node =>
  typeof node.props.onPress === 'function'
  && node.findAll(child => child.type === Text && flatten(child.props.children) === label).length > 0)[0];
const control = (label: string) => tree.root.findAll(node =>
  node.props.accessibilityLabel === label && typeof node.props.onPress === 'function')[0];
const passwordInput = () => tree.root.findAllByType(TextInput)
  .find(node => node.props.placeholder === '4 至 8 个字符；无私密票时可留空');
const importPasswordInput = () => tree.root.findAllByType(TextInput)
  .find(node => node.props.placeholder === '至少 1 个字符');

function mockProbeHeader(): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ format: mockProbeFormat }));
}
function mockProbePrefix(): Uint8Array {
  const prefix = new Uint8Array(8);
  prefix.set(new TextEncoder().encode('TKB3'), 0);
  new DataView(prefix.buffer).setUint32(4, mockProbeHeader().length, true);
  return prefix;
}

async function settle(rounds = 4): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
  }
}

async function mount(): Promise<void> {
  await act(async () => {
    tree = create(<BackupScreen />);
  });
  await settle();
}

async function press(label: string): Promise<void> {
  const node = withText(label);
  if (!node) throw new Error(`缺少按钮: ${label}`);
  await act(async () => { node.props.onPress(); });
  await settle();
}

async function typeInto(input: ReturnType<typeof passwordInput>, value: string): Promise<void> {
  if (!input) throw new Error('缺少密码输入框');
  await act(async () => { input.props.onChangeText(value); });
}

async function pickBackupFile(): Promise<void> {
  mockPickDocument.mockResolvedValue({
    canceled: false,
    assets: [{ uri: PICKED_URI, name: 'backup.ticketbackup', size: 1024 }],
  });
  await press('恢复备份');
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'android');
  mockProbeFormat = 'ticketkeeper-encrypted-stream';
  mockGetStats.mockResolvedValue({ ticketCount: 1, totalImages: 2 });
  mockGetSettings.mockResolvedValue({});
  mockGather.mockResolvedValue(gatheredData);
  mockCreateNative.mockResolvedValue({
    fileName: NATIVE_FILE_NAME,
    tempDirectory: TEMP_DIR,
    tempPath: TEMP_PATH,
    processedImages: 2,
  });
  mockCreateWeb.mockResolvedValue({ fileName: NATIVE_FILE_NAME, zipContent: ZIP_CONTENT, processedImages: 2 });
  mockEncrypt.mockResolvedValue(encryptedEnvelope);
  mockPickDocument.mockResolvedValue({ canceled: true, assets: [] });
  mockRestore.mockResolvedValue(restoreSummary);
  mockReleaseArchive.mockResolvedValue(true);
});

afterEach(async () => {
  if (tree) await act(async () => { tree.unmount(); });
  jest.restoreAllMocks();
});

/* ---------- 测试 ---------- */

it('初始渲染展示备份/恢复入口与统计数据，未选择文件时不可能进入恢复确认', async () => {
  await mount();

  expect(control('立即备份')).toBeDefined();
  expect(control('立即备份').props.disabled).toBe(false);
  expect(withText('恢复备份')).toBeDefined();
  expect(hasText('数据备份')).toBe(true);
  expect(hasText('1 张 (2 张图片)')).toBe(true);
  expect(hasText('1 张票据 (2 张图片)')).toBe(true);
  // 未选择备份文件时，密码输入与“开始恢复”都不存在，恢复流程不可用。
  expect(importPasswordInput()).toBeUndefined();
  expect(withText('开始恢复')).toBeUndefined();

  // 取消文件选择后仍然没有恢复确认入口，也没有发起任何读取。
  await press('恢复备份');
  expect(mockPickDocument).toHaveBeenCalledWith({
    type: ['application/zip', 'application/octet-stream', '*/*'],
    copyToCacheDirectory: true,
  });
  expect(importPasswordInput()).toBeUndefined();
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockRestore).not.toHaveBeenCalled();
});

it('没有票据时导出入口不可用并提示暂无数据', async () => {
  mockGetStats.mockResolvedValue({ ticketCount: 0, totalImages: 0 });
  await mount();

  expect(control('立即备份').props.disabled).toBe(true);
  expect(control('立即备份').props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  await act(async () => { control('立即备份').props.onPress(); });
  expect(mockToastShow).toHaveBeenCalledWith({ type: 'info', text1: '暂无数据', text2: '没有票据可以备份' });
  expect(mockRunExclusive).not.toHaveBeenCalled();
});

it('原生导出会打包所选数据、调用系统分享并展示成功结果', async () => {
  await mount();
  await act(async () => { control('立即备份').props.onPress(); });
  await settle();
  expect(hasText('选择备份范围')).toBe(true);

  await press('开始备份');

  expect(mockGather).toHaveBeenCalledWith('all', null, expect.anything(), expect.any(Function));
  expect(mockCreateNative).toHaveBeenCalledWith(expect.objectContaining({
    timeRange: 'all',
    password: '',
    cacheDirectory: 'file:///cache/',
    data: expect.objectContaining({
      tickets: [expect.objectContaining({ id: TICKET_ID })],
    }),
  }));
  expect(mockShare).toHaveBeenCalledWith(TEMP_PATH, {
    mimeType: 'application/octet-stream',
    dialogTitle: '保存备份文件',
    UTI: 'public.data',
  });
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(TEMP_DIR, { idempotent: true });
  expect(mockDownload).not.toHaveBeenCalled();
  expect(hasText('备份成功')).toBe(true);
  expect(hasText('已导出 1 张票据，2 张图片')).toBe(true);
  expect(hasText(`备份文件: ${NATIVE_FILE_NAME}`)).toBe(true);
});

it('Web 导出会用密码加密备份包并触发浏览器下载', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  await mount();
  await typeInto(passwordInput(), 'abcd');
  await act(async () => { control('立即备份').props.onPress(); });
  await settle();
  await press('开始备份');

  expect(mockCreateWeb).toHaveBeenCalledWith(expect.objectContaining({
    timeRange: 'all',
    data: expect.objectContaining({ tickets: [expect.objectContaining({ id: TICKET_ID })] }),
  }));
  expect(mockEncrypt).toHaveBeenCalledWith(ZIP_CONTENT, 'abcd');
  expect(mockDownload).toHaveBeenCalledWith(NATIVE_FILE_NAME, JSON.stringify(encryptedEnvelope));
  expect(mockShare).not.toHaveBeenCalled();
  expect(hasText('备份成功')).toBe(true);
  expect(hasText('Web端备份文件将下载到浏览器默认下载目录')).toBe(true);
});

it('导出密码长度不合法时提示且不进入导出流程', async () => {
  await mount();
  await typeInto(passwordInput(), '12');
  await act(async () => { control('立即备份').props.onPress(); });
  await settle();
  await press('开始备份');

  expect(mockToastShow).toHaveBeenCalledWith({
    type: 'error',
    text1: '备份密码长度无效',
    text2: '备份密码需为 4 至 8 个字符，留空则不加密',
  });
  expect(mockRunExclusive).not.toHaveBeenCalled();
  expect(mockCreateNative).not.toHaveBeenCalled();
  expect(mockShare).not.toHaveBeenCalled();
  expect(withText('开始备份')).toBeUndefined();
});

it('加密备份导入会要求输入密码，密码错误时提示且不触发恢复', async () => {
  mockOpen.mockRejectedValue(new Error('备份密码错误或备份已损坏'));
  await mount();
  await pickBackupFile();

  expect(hasText('输入备份密码')).toBe(true);
  expect(hasText('已选择文件：backup.ticketbackup')).toBe(true);
  expect(FileSystem.copyAsync).toHaveBeenCalledWith({
    from: PICKED_URI,
    to: expect.stringMatching(OWNED_URI_PATTERN),
  });

  await typeInto(importPasswordInput(), 'wrong');
  await press('开始恢复');

  expect(mockOpen).toHaveBeenCalledWith(
    expect.anything(),
    expect.stringMatching(OWNED_URI_PATTERN),
    'wrong',
  );
  expect(mockToastShow).toHaveBeenCalledWith({
    type: 'error',
    text1: '导入失败',
    text2: '备份密码错误或备份已损坏',
  });
  expect(mockRestore).not.toHaveBeenCalled();
  expect(hasText('增量恢复确认')).toBe(false);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(expect.stringMatching(OWNED_URI_PATTERN), { idempotent: true });
});

it('确认恢复会带着选中的备份数据调用增量恢复入口并展示结果', async () => {
  const reader = new (BackupStreamReader as unknown as new (entries: Record<string, string>) => object)({
    'manifest.json': JSON.stringify(manifest),
    'data.json': JSON.stringify(backupData),
  });
  mockOpen.mockResolvedValue(reader);
  await mount();
  await pickBackupFile();
  await typeInto(importPasswordInput(), 'abcd');
  await press('开始恢复');

  expect(hasText('增量恢复确认')).toBe(true);
  expect(hasText('检测到 1 张票据和 0 张图片。')).toBe(true);
  expect(hasText('注意：此备份未加密，请确认来源可信后再恢复。')).toBe(false);

  await press('确认恢复');

  expect(mockRestore).toHaveBeenCalledTimes(1);
  const restoreArgs = mockRestore.mock.calls[0][0] as {
    backupData: BackupData;
    archive: unknown;
    mutation: unknown;
  };
  expect(restoreArgs.archive).toBe(reader);
  expect(restoreArgs.mutation).toBeDefined();
  expect(restoreArgs.backupData.tickets).toEqual([
    expect.objectContaining({ id: TICKET_ID, title: '合成票据' }),
  ]);
  expect(mockInitialize).toHaveBeenCalled();
  expect(hasText('增量恢复完成')).toBe(true);
  expect(hasText('新增 1 张票据')).toBe(true);
  expect(hasText('原有数据已保留，仅补充和更新了差异部分')).toBe(true);
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(expect.stringMatching(OWNED_URI_PATTERN), { idempotent: true });
});

it('未配置 WebDAV 时点击上传给出提示且不发起任何上传请求', async () => {
  mockGetSettings.mockResolvedValue({
    webdav: {
      enabled: true,
      serverUrl: '',
      username: '',
      remotePath: '/',
      uploadAfterLocalBackup: false,
      autoBackupOnLaunch: false,
      autoBackupMinimumHours: 24,
    },
  });
  await mount();
  await act(async () => { control('立即备份').props.onPress(); });
  await settle();
  await press('开始备份');
  expect(hasText('上传到 WebDAV')).toBe(true);

  // 配置被清空后再点上传：必须停在“未配置”提示，不能发出上传请求。
  mockGetSettings.mockResolvedValue({});
  await press('上传到 WebDAV');

  expect(mockUploadWebDav).not.toHaveBeenCalled();
  expect(mockToastShow).toHaveBeenCalledWith({
    type: 'error',
    text1: 'WebDAV 上传失败',
    text2: '请先在设置中启用并配置 WebDAV 备份',
  });
  expect(hasText('WebDAV 上传失败')).toBe(true);
  expect(control('立即备份').props.disabled).toBe(false);
});
