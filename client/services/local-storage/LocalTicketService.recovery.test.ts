const mockFiles = new Map<string, string>();
const mockDirs = new Set<string>();
const mockSqliteStores: Array<{ close: jest.Mock; replaceAll: jest.Mock; getAll: jest.Mock }> = [];
let mockSqliteSnapshot: unknown = { tickets: [], lastUpdated: '2026-01-01T00:00:00.000Z', version: 1 };
let mockUuidCounter = 0;

const mockNorm = (path: string): string => path.replace(/\/+$/, '') || '/';
const mockParentOf = (path: string): string => {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
};
const mockEnsureDir = (path: string): void => {
  const normalized = mockNorm(path);
  if (normalized === '/' || mockDirs.has(normalized) || mockFiles.has(normalized)) return;
  mockEnsureDir(mockParentOf(normalized));
  mockDirs.add(normalized);
};

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }), { virtual: true });
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  cacheDirectory: 'file:///cache/',
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
  getInfoAsync: jest.fn(async (path: string) => {
    const normalized = mockNorm(path);
    if (mockFiles.has(normalized)) return { exists: true, isDirectory: false, size: mockFiles.get(normalized)!.length, uri: normalized };
    if (mockDirs.has(normalized)) return { exists: true, isDirectory: true, size: 0, uri: normalized };
    return { exists: false, isDirectory: false, size: 0, uri: normalized };
  }),
  makeDirectoryAsync: jest.fn(async (path: string) => { mockEnsureDir(path); }),
  readDirectoryAsync: jest.fn(async (path: string) => {
    const normalized = mockNorm(path);
    if (!mockDirs.has(normalized)) throw new Error(`Directory not found: ${path}`);
    const prefix = `${normalized}/`;
    const children = new Set<string>();
    for (const file of mockFiles.keys()) {
      if (!file.startsWith(prefix)) continue;
      const relative = file.slice(prefix.length);
      if (relative && !relative.includes('/')) children.add(relative);
    }
    for (const dir of mockDirs) {
      if (!dir.startsWith(prefix)) continue;
      const relative = dir.slice(prefix.length);
      if (relative && !relative.includes('/')) children.add(relative);
    }
    return [...children];
  }),
  readAsStringAsync: jest.fn(async (path: string, options?: { encoding?: string }) => {
    const normalized = mockNorm(path);
    if (!mockFiles.has(normalized)) throw new Error(`File not found: ${path}`);
    const value = mockFiles.get(normalized)!;
    return options?.encoding === 'base64' ? Buffer.from(value).toString('base64') : value;
  }),
  writeAsStringAsync: jest.fn(async (path: string, content: string, options?: { encoding?: string }) => {
    const normalized = mockNorm(path);
    mockEnsureDir(mockParentOf(normalized));
    mockFiles.set(normalized, options?.encoding === 'base64' ? Buffer.from(content, 'base64').toString('utf8') : content);
  }),
  deleteAsync: jest.fn(async (path: string, options?: { idempotent?: boolean }) => {
    const normalized = mockNorm(path);
    if (!mockFiles.has(normalized) && !mockDirs.has(normalized)) {
      if (!options?.idempotent) throw new Error(`File not found: ${path}`);
      return;
    }
    for (const file of [...mockFiles.keys()]) if (file.startsWith(`${normalized}/`)) mockFiles.delete(file);
    for (const dir of [...mockDirs]) if (dir.startsWith(`${normalized}/`)) mockDirs.delete(dir);
    mockFiles.delete(normalized);
    mockDirs.delete(normalized);
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    const source = mockNorm(from);
    const target = mockNorm(to);
    if (mockFiles.has(source)) {
      mockEnsureDir(mockParentOf(target));
      mockFiles.set(target, mockFiles.get(source)!);
      mockFiles.delete(source);
      return;
    }
    if (!mockDirs.has(source)) throw new Error(`File not found: ${from}`);
    const prefix = `${source}/`;
    mockEnsureDir(target);
    for (const file of [...mockFiles.keys()]) {
      if (!file.startsWith(prefix)) continue;
      mockFiles.set(`${target}/${file.slice(prefix.length)}`, mockFiles.get(file)!);
      mockFiles.delete(file);
    }
    for (const dir of [...mockDirs]) {
      if (!dir.startsWith(prefix)) continue;
      mockDirs.add(`${target}/${dir.slice(prefix.length)}`);
      mockDirs.delete(dir);
    }
    mockDirs.delete(source);
  }),
  copyAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    const source = mockNorm(from);
    if (!mockFiles.has(source)) throw new Error(`File not found: ${from}`);
    const target = mockNorm(to);
    mockEnsureDir(mockParentOf(target));
    mockFiles.set(target, mockFiles.get(source)!);
  }),
}), { virtual: true });
jest.mock('expo-crypto', () => ({
  randomUUID: jest.fn(() => `00000000-0000-4000-8000-${String(++mockUuidCounter).padStart(12, '0')}`),
}), { virtual: true });
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  manipulateAsync: jest.fn(),
}), { virtual: true });
jest.mock('@/services/security/PrivateStorageCryptoService', () => ({
  clearPrivateStorageKeyCache: jest.fn(),
  decryptFile: jest.fn(),
  encryptFile: jest.fn(),
}), { virtual: true });
const mockRegisterExportSelection = jest.fn(async (..._args: unknown[]) => ({ id: 'native-task', sources: ['native-source'] }));
jest.mock('@/services/export/NativeExport', () => ({ exportBridge: () => ({ registerSelection: mockRegisterExportSelection }) }));
jest.mock('@/services/security/PrivacySession', () => ({
  getPrivacySessionGeneration: jest.fn(() => 1),
  getNativeExportPrivacySession: jest.fn(async () => 'native-session'),
  isPrivacySessionUnlocked: jest.fn(() => true),
  lockPrivacySession: jest.fn(),
  registerPrivacyCacheCleanup: jest.fn(),
}), { virtual: true });
jest.mock('./SqliteTicketIndexStore', () => ({
  SqliteTicketIndexStore: class {
    close = jest.fn(async () => undefined);
    replaceAll = jest.fn(async () => undefined);
    getAll = jest.fn(async () => mockSqliteSnapshot);
    constructor() { mockSqliteStores.push(this); }
  },
}));

import { LocalTicketService } from './LocalTicketService';

const testServices: LocalTicketService[] = [];
let originalDeleteImplementation: ReturnType<typeof jest.fn> | undefined;
let originalMoveImplementation: ReturnType<typeof jest.fn> | undefined;
const createService = (): LocalTicketService => {
  const service = new LocalTicketService();
  testServices.push(service);
  return service;
};

const root = 'file:///docs/TicketManager';
const readJson = (path: string) => JSON.parse(mockFiles.get(path)!) as any;

describe('LocalTicketService 数据恢复故障注入', () => {
  beforeEach(() => {
    mockFiles.clear();
    mockDirs.clear();
    mockSqliteStores.length = 0;
    mockSqliteSnapshot = { tickets: [], lastUpdated: '2026-01-01T00:00:00.000Z', version: 1 };
    testServices.length = 0;
    mockUuidCounter = 0;
    jest.clearAllMocks();
    const fileSystem = jest.requireMock('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    originalDeleteImplementation = fileSystem.deleteAsync.getMockImplementation();
    originalMoveImplementation = fileSystem.moveAsync.getMockImplementation();
  });

  afterEach(async () => {
    for (const service of testServices) {
      const internals = service as any;
      if (internals.indexFlushTimer !== null) clearTimeout(internals.indexFlushTimer);
      await internals.mutationTail;
      await internals.indexWriteChain;
    }
    jest.restoreAllMocks();
    const fileSystem = jest.requireMock('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    fileSystem.deleteAsync.mockImplementation(originalDeleteImplementation!);
    fileSystem.moveAsync.mockImplementation(originalMoveImplementation!);
  });

  it('导出只读入口不迁移旧私密票据，源图片及元数据哈希保持不变', async () => {
    const service = createService();
    const ticket = await service.createTicket({ title: '合成旧格式', isPrivate: false }, []);
    const meta = `${root}/tickets/${ticket.id}/meta.json`;
    const image = `${root}/tickets/${ticket.id}/images/synthetic.jpg`;
    mockFiles.set(meta, JSON.stringify({ ...readJson(meta), isPrivate: true, images: [{ id: 'synthetic-image', fileName: 'synthetic.jpg', localPath: 'images/synthetic.jpg', sortOrder: 0 }] }));
    mockFiles.set(image, 'synthetic-image-bytes');
    const hash = (path: string) => require('node:crypto').createHash('sha256').update(mockFiles.get(path)).digest('hex');
    const before = [hash(meta), hash(image)];
    const value = await service.runExclusiveOperation('合成只读检查', mutation => mutation.getTicketForExport(ticket.id));
    expect(value?.isPrivate).toBe(true);
    expect([hash(meta), hash(image)]).toEqual(before);
    expect(jest.requireMock('@/services/security/PrivateStorageCryptoService').encryptFile).not.toHaveBeenCalled();
  });

  it('仅由受控存储派生原生登记身份，并在桥接前拒绝跨票据图片', async () => {
    const service = createService();
    const ticket = await service.createTicket({ title: '合成内容不传入登记', isPrivate: false }, []);
    const meta = `${root}/tickets/${ticket.id}/meta.json`;
    mockFiles.set(meta, JSON.stringify({ ...readJson(meta), images: [{ id: 'synthetic-image', fileName: 'synthetic.jpg', localPath: 'images/synthetic.jpg', sortOrder: 0 }] }));
    await expect(service.runExclusiveOperation('合成登记检查', mutation => mutation.registerExportSelection([{ ticketId: ticket.id, imageIds: ['foreign'] }], 'pdf', '{}'))).rejects.toThrow('导出选择已失效');
    expect(mockRegisterExportSelection).not.toHaveBeenCalled();
    const result = await service.runExclusiveOperation('合成登记检查', mutation => mutation.registerExportSelection([{ ticketId: ticket.id, imageIds: ['synthetic-image'] }], 'pdf', '{}'));
    expect(result.id).toBe('native-task');
    expect(mockRegisterExportSelection).toHaveBeenCalledWith('guest', expect.any(String), 'pdf', '{}', 'native-session');
    const payload = JSON.parse(mockRegisterExportSelection.mock.calls[0][1] as string);
    expect(payload[0].metadata).toEqual({ id: ticket.id, updatedAt: ticket.updatedAt, isPrivate: false, images: [{ id: 'synthetic-image', localPath: 'images/synthetic.jpg' }] });
    expect(JSON.stringify(payload)).not.toContain(ticket.title);
  });

  it('损坏的导出元数据错误不会记录路径或解析器回显内容', async () => {
    const service = createService();
    const ticket = await service.createTicket({ title: '合成票据', isPrivate: false }, []);
    const meta = `${root}/tickets/${ticket.id}/meta.json`;
    mockFiles.set(meta, '{synthetic-sensitive-ocr');
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(service.runExclusiveOperation('合成只读检查', mutation => mutation.getTicketForExport(ticket.id))).rejects.toThrow('本地数据文件损坏');
    expect(JSON.stringify(log.mock.calls)).not.toContain(meta);
    expect(JSON.stringify(log.mock.calls)).not.toContain('synthetic-sensitive-ocr');
  });

  it('启动回滚发现 previous 缺失时保留 staging、journal 和活动副本', async () => {
    const stagingRoot = `${root}/import-staging/restore-missing`;
    const ticketId = 'restored-ticket';
    const activeMeta = `${root}/tickets/${ticketId}/meta.json`;
    mockEnsureDir(`${root}/tickets/${ticketId}`);
    mockEnsureDir(stagingRoot);
    mockFiles.set(activeMeta, JSON.stringify({
      id: ticketId,
      title: '未结算恢复副本',
      isPrivate: false,
      isCloudSynced: false,
      images: [],
      tags: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    mockFiles.set(`${root}/.restore-journal.json`, JSON.stringify({
      version: 1,
      phase: 'publishing',
      stagingRoot,
      tickets: [{ ticketId, hadPreviousTicket: true }],
      createdCollectionIds: [],
      createdTagIds: [],
      updatedAt: new Date().toISOString(),
    }));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const restarted = createService();
    await expect(restarted.getTicketIndex()).rejects.toThrow('无法安全回滚');
    expect(mockFiles.has(activeMeta)).toBe(true);
    expect(mockDirs.has(stagingRoot)).toBe(true);
    expect(mockFiles.has(`${root}/.restore-journal.json`)).toBe(true);
  });

  it('清空数据在删除 baseDir 前关闭索引，并重新初始化写链', async () => {
    const service = createService();
    await service.createTicket({ title: '待清空票据', isPrivate: false }, []);
    const store = mockSqliteStores[0];
    expect(store).toBeDefined();
    const fileSystem = jest.requireMock('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const deleteImplementation = fileSystem.deleteAsync.getMockImplementation();
    const deleteSpy = jest.spyOn(fileSystem, 'deleteAsync').mockImplementation(async (path: string, options?: { idempotent?: boolean }) => {
      if (path === root) expect(store.close).toHaveBeenCalledTimes(1);
      return deleteImplementation!(path, options);
    });

    await service.clearAllData();
    expect(await service.getTickets()).toEqual([]);
    await expect(service.createTicket({ title: '清空后的新票', isPrivate: false }, []))
      .resolves.toMatchObject({ title: '清空后的新票' });
    expect(mockSqliteStores.length).toBeGreaterThanOrEqual(2);
    deleteSpy.mockRestore();
  });

  it('回收站 ID 冲突恢复先写最终元数据再移动，目录与 ID 一致', async () => {
    const service = createService();
    const original = await service.createTicket({ title: '冲突恢复票', isPrivate: false }, []);
    await service.deleteTicket(original.id);
    mockEnsureDir(`${root}/tickets/${original.id}`);

    expect(await service.restoreTicket(original.id)).toBe(true);
    const restored = (await service.getTickets()).find(item => item.title === '冲突恢复票');
    expect(restored).toBeDefined();
    expect(restored!.id).not.toBe(original.id);
    expect(readJson(`${root}/tickets/${restored!.id}/meta.json`).id).toBe(restored!.id);
    expect(mockFiles.has(`${root}/trash/${original.id}/meta.json`)).toBe(false);
  });

  it('回收站恢复移动失败时复原旧元数据并保留全部文件', async () => {
    const service = createService();
    const original = await service.createTicket({ title: '移动失败仍保留', isPrivate: false }, []);
    await service.deleteTicket(original.id);
    const trashDir = `${root}/trash/${original.id}`;
    const originalMeta = mockFiles.get(`${trashDir}/meta.json`)!;
    mockFiles.set(`${trashDir}/keep.bin`, 'ticket-data');
    mockEnsureDir(`${root}/tickets/${original.id}`);
    const fileSystem = jest.requireMock('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const moveImplementation = fileSystem.moveAsync.getMockImplementation();
    const moveSpy = jest.spyOn(fileSystem, 'moveAsync').mockImplementation(async ({ from, to }) => {
      if (from === trashDir) throw new Error('模拟恢复移动失败');
      return moveImplementation!({ from, to });
    });

    await expect(service.restoreTicket(original.id)).rejects.toThrow('模拟恢复移动失败');
    expect(mockFiles.get(`${trashDir}/meta.json`)).toBe(originalMeta);
    expect(readJson(`${trashDir}/meta.json`).id).toBe(original.id);
    expect(mockFiles.get(`${trashDir}/keep.bin`)).toBe('ticket-data');
    expect(mockDirs.has(`${root}/tickets/${original.id}`)).toBe(true);
    moveSpy.mockRestore();
  });

  it('恢复元数据隐式新建的活动标签先记 journal，启动回滚可撤销', async () => {
    const service = createService();
    let stagingRoot = '';
    let createdTagId = '';
    await service.runExclusiveOperation('测试隐式标签恢复', async mutation => {
      stagingRoot = await mutation.beginStagedRestore();
      const directory = `${stagingRoot}/restored-tag-ticket`;
      await jest.requireMock('expo-file-system/legacy').makeDirectoryAsync(directory, { intermediates: true });
      await mutation.writeRestoredTicketMetadata(directory, {
        id: 'restored-tag-ticket',
        title: '含恢复标签的票据',
        isPrivate: false,
        isCloudSynced: false,
        images: [],
        tags: ['恢复过程新建标签'],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }, stagingRoot);
      const journal = readJson(`${root}/.restore-journal.json`);
      expect(journal.createdTagIds).toHaveLength(1);
      createdTagId = journal.createdTagIds[0];
      expect(readJson(`${root}/tags.json`).tags).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: createdTagId, name: '恢复过程新建标签' }),
      ]));
    });

    const restarted = createService();
    await restarted.initialize();
    expect(readJson(`${root}/tags.json`).tags.some((tag: { id: string }) => tag.id === createdTagId)).toBe(false);
    expect(mockFiles.has(`${root}/.restore-journal.json`)).toBe(false);
    expect(mockDirs.has(stagingRoot)).toBe(false);
  });

  it('只更新币种时保留并重算金额，清空金额时同时移除币种', async () => {
    const service = createService();
    const created = await service.createTicket({
      title: '金额更新',
      amount: '12.00',
      currency: 'CNY',
    }, []);

    const currencyUpdated = await service.updateTicket(created.id, { currency: 'USD' });
    expect(currencyUpdated).toMatchObject({ amount: '12.00', currency: 'USD' });

    const cleared = await service.updateTicket(created.id, { amount: null });
    expect(cleared).not.toBeNull();
    expect(cleared).not.toHaveProperty('amount');
    expect(cleared).not.toHaveProperty('currency');
    expect(readJson(`${root}/tickets/${created.id}/meta.json`)).not.toHaveProperty('amount');
    expect(readJson(`${root}/tickets/${created.id}/meta.json`)).not.toHaveProperty('currency');
  });

  it('字段改名后搜索缓存立即使用新名称，旧名称不再命中', async () => {
    const service = createService();
    const now = '2026-01-01T00:00:00.000Z';
    await service.updateSettings({
      ticketFieldDefinitions: [{ id: 'merchant', name: '商户', type: 'text', enabled: true, sortOrder: 0, createdAt: now, updatedAt: now }],
    });
    const created = await service.createTicket({
      title: '搜索缓存票据',
      customFields: { merchant: '测试值' },
    }, []);

    expect(await service.searchTickets('商户')).toHaveLength(1);
    await service.updateSettings({
      ticketFieldDefinitions: [{ id: 'merchant', name: '销售方', type: 'text', enabled: true, sortOrder: 0, createdAt: now, updatedAt: now }],
    });
    expect(await service.searchTickets('销售方')).toHaveLength(1);
    expect((await service.searchTickets('商户')).filter(item => item.id === created.id)).toHaveLength(0);
  });

  it('主索引 JSON 损坏时从 SQLite 恢复，过滤已不存在目录并保留点开头现场文件', async () => {
    const original = createService();
    const ticket = await original.createTicket({ title: '仍存在的票据', isPrivate: false }, []);
    await original.flushTicketIndex();
    const indexPath = `${root}/tickets/index.json`;
    const validIndex = readJson(indexPath);
    const ghost = {
      id: 'permanently-deleted-id', title: '不应复活', createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt, isCloudSynced: false, isPrivate: false, imageCount: 0,
    };
    mockSqliteSnapshot = { ...validIndex, tickets: [...validIndex.tickets, ghost] };
    mockFiles.set(indexPath, '{"tickets":[broken-json');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const restarted = createService();
    await restarted.initialize();
    const restored = await restarted.getTicketIndex();

    expect(restored.tickets.map(item => item.id)).toEqual([ticket.id]);
    expect(restored.tickets.some(item => item.id === ghost.id)).toBe(false);
    expect([...mockFiles.keys()].some(path => /\/tickets\/\.index-corrupt-\d+$/.test(path))).toBe(true);
    expect(await restarted.getTickets()).toHaveLength(1);
    expect(mockSqliteStores[mockSqliteStores.length - 1].getAll).toHaveBeenCalledTimes(1);
  });

  it('主索引正常缺失时不读取旧 SQLite 快照，仍按目录自愈', async () => {
    const indexPath = `${root}/tickets/index.json`;
    mockEnsureDir(`${root}/tickets/existing-ticket`);
    mockFiles.set(`${root}/tickets/existing-ticket/meta.json`, JSON.stringify({
      id: 'existing-ticket', title: '目录自愈票据', isPrivate: false, isCloudSynced: false,
      images: [], tags: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    mockSqliteSnapshot = {
      tickets: [{
        id: 'stale-snapshot', title: '旧快照', createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z', isCloudSynced: false, isPrivate: false, imageCount: 0,
      }],
      lastUpdated: '2026-01-01T00:00:00.000Z', version: 1,
    };

    const service = createService();
    await service.initialize();
    const index = await service.getTicketIndex();

    expect(mockFiles.has(indexPath)).toBe(true);
    expect(index.tickets.map(item => item.id)).toEqual(['existing-ticket']);
    for (const store of mockSqliteStores) expect(store.getAll).not.toHaveBeenCalled();
  });
});
