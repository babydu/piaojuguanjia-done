/**
 * 启动链集成测试：在内存文件系统上复现真实启动顺序，
 * 验证 AuthContext / home / settings / profile / 保存票据 的完整调用链不卡死、不抛错。
 */

// ==================== 内存文件系统 mock ====================
const mockFiles = new Map<string, string>();
const mockDirs = new Set<string>();

const mockNorm = (p: string): string => {
  const normalized = p.replace(/(\/)+$/, '');
  return normalized === '' ? '/' : normalized;
};
const mockParentOf = (p: string): string => {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
};
const mockNameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

const mockEnsureDir = (p: string): void => {
  const path = mockNorm(p);
  if (path === '/' || path === '') return;
  if (mockDirs.has(path) || mockFiles.has(path)) return;
  mockEnsureDir(mockParentOf(path));
  mockDirs.add(path);
};

const mockDecode = (content: string, encoding?: string): string => {
  if (encoding === 'base64' || encoding === 'Base64') {
    return Buffer.from(content, 'base64').toString('utf8');
  }
  return content;
};
const mockEncode = (content: string, encoding?: string): string => {
  if (encoding === 'base64' || encoding === 'Base64') {
    return Buffer.from(content, 'utf8').toString('base64');
  }
  return content;
};

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async () => ({ uri: 'file:///cache/manipulated.jpg' })),
}), { virtual: true });
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  cacheDirectory: 'file:///cache/',
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
  getInfoAsync: jest.fn(async (path: string) => {
    const p = mockNorm(path);
    if (mockFiles.has(p)) return { exists: true, isDirectory: false, size: mockFiles.get(p)!.length, uri: p };
    if (mockDirs.has(p)) return { exists: true, isDirectory: true, size: 0, uri: p };
    return { exists: false, isDirectory: false, size: 0, uri: p };
  }),
  makeDirectoryAsync: jest.fn(async (path: string) => {
    mockEnsureDir(path);
    return undefined;
  }),
  readDirectoryAsync: jest.fn(async (path: string) => {
    const p = mockNorm(path);
    if (!mockDirs.has(p)) throw new Error(`Directory not found: ${p}`);
    const prefix = `${p}/`;
    const children = new Set<string>();
    for (const f of mockFiles.keys()) {
      if (!f.startsWith(prefix)) continue;
      const relative = f.slice(prefix.length);
      if (relative && !relative.includes('/')) children.add(relative);
    }
    for (const d of mockDirs) {
      if (!d.startsWith(prefix)) continue;
      const relative = d.slice(prefix.length);
      if (relative && !relative.includes('/')) children.add(relative);
    }
    return [...children].filter(name => name && name !== '');
  }),
  readAsStringAsync: jest.fn(async (path: string, options?: { encoding?: string }) => {
    const p = mockNorm(path);
    if (!mockFiles.has(p)) throw new Error(`File not found: ${p}`);
    return mockEncode(mockFiles.get(p)!, options?.encoding);
  }),
  writeAsStringAsync: jest.fn(async (path: string, content: string, options?: { encoding?: string }) => {
    const p = mockNorm(path);
    mockEnsureDir(mockParentOf(p));
    mockFiles.set(p, mockDecode(content, options?.encoding));
    return undefined;
  }),
  deleteAsync: jest.fn(async (path: string, options?: { idempotent?: boolean }) => {
    const p = mockNorm(path);
    if (!mockFiles.has(p) && !mockDirs.has(p)) {
      if (!options?.idempotent) throw new Error(`File not found: ${p}`);
      return undefined;
    }
    if (mockDirs.has(p)) {
      for (const f of [...mockFiles.keys()]) if (f.startsWith(`${p}/`)) mockFiles.delete(f);
      for (const d of [...mockDirs]) if (d.startsWith(`${p}/`)) mockDirs.delete(d);
      mockDirs.delete(p);
    } else {
      mockFiles.delete(p);
    }
    return undefined;
  }),
  moveAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    const f = mockNorm(from);
    const t = mockNorm(to);
    if (mockFiles.has(f)) {
      mockEnsureDir(mockParentOf(t));
      mockFiles.set(t, mockFiles.get(f)!);
      mockFiles.delete(f);
      return undefined;
    }
    if (mockDirs.has(f)) {
      const prefix = `${f}/`;
      mockEnsureDir(t);
      for (const file of [...mockFiles.keys()]) {
        if (file.startsWith(prefix)) {
          mockFiles.set(`${t}/${file.slice(prefix.length)}`, mockFiles.get(file)!);
          mockFiles.delete(file);
        }
      }
      for (const dir of [...mockDirs]) {
        if (dir.startsWith(prefix)) {
          mockDirs.add(`${t}/${dir.slice(prefix.length)}`);
          mockDirs.delete(dir);
        }
      }
      mockDirs.delete(f);
      return undefined;
    }
    throw new Error(`File not found: ${f}`);
  }),
  copyAsync: jest.fn(async ({ from, to }: { from: string; to: string }) => {
    const f = mockNorm(from);
    if (!mockFiles.has(f)) throw new Error(`File not found: ${f}`);
    mockEnsureDir(mockParentOf(mockNorm(to)));
    mockFiles.set(mockNorm(to), mockFiles.get(f)!);
    return undefined;
  }),
}), { virtual: true });

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }), { virtual: true });

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    setItemAsync: jest.fn(async (key: string, value: string) => { store.set(key, value); }),
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key: string) => { store.delete(key); }),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  };
}, { virtual: true });

jest.mock('expo-crypto', () => {
  const mockRandomHex = (size: number): string => {
    const chars = '0123456789abcdef';
    let out = '';
    for (let i = 0; i < size * 2; i++) out += chars[Math.floor(Math.random() * 16)];
    return out;
  };
  return {
    getRandomBytesAsync: jest.fn(async (size: number) => {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = Math.floor(Math.random() * 256);
      return bytes;
    }),
    randomUUID: jest.fn(() => `${mockRandomHex(4)}-${mockRandomHex(2)}-4${mockRandomHex(3)}-a${mockRandomHex(3)}-${mockRandomHex(6)}`),
  };
}, { virtual: true });

jest.mock('@react-native-async-storage/async-storage', () => ({}), { virtual: true });
jest.mock('expo-sqlite');

const TEST_TIMEOUT = 10_000;

const createTicketInput = (title: string) => ({
  title,
  summary: `摘要 ${title}`,
  ocrText: `OCR 文本 ${title}`,
  tags: ['测试标签'],
  isPrivate: false,
});

// 数据实际写入 TicketManager/ 根目录（单用户 guest 模式，setOwnerId('guest') 在已初始化时提前返回）
async function seedLegacyData(): Promise<void> {
  const root = 'file:///docs/TicketManager';
  mockEnsureDir(`${root}/tickets/ticket-legacy`);
  mockEnsureDir(`${root}/tickets/ticket-legacy/images`);
  mockFiles.set(`${root}/tickets/ticket-legacy/images/original_0.jpg`, 'jpeg-bytes');
  mockFiles.set(`${root}/tickets/ticket-legacy/meta.json`, JSON.stringify({
    id: 'ticket-legacy',
    title: '遗留票据',
    isPrivate: false,
    isCloudSynced: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    images: [{ id: 'img-1', fileName: 'original_0.jpg', localPath: 'images/original_0.jpg', sortOrder: 0 }],
    tags: ['遗留标签'],
  }));
  mockFiles.set(`${root}/tickets/index.json`, JSON.stringify({
    tickets: [{ id: 'ticket-legacy', title: '遗留票据', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', isCloudSynced: false, imageCount: 1 }],
    lastUpdated: '2026-01-01T00:00:00.000Z',
    version: 1,
  }));
  // 旧设置含 ocr / ocrMode / cloudOcrEnabled 残留字段
  mockFiles.set(`${root}/settings.json`, JSON.stringify({
    storageMode: 'local-only',
    cloudBackup: false,
    allowPrivateCloudStorage: false,
    aiServiceEnabled: true,
    ocr: { enabled: true, endpoint: 'https://legacy.example.com/ocr', provider: 'generic', timeoutMs: 40000 },
    ocrMode: 'user-configured',
    cloudOcrEnabled: true,
    lastUpdated: '2026-01-01T00:00:00.000Z',
    version: 1,
  }));
  mockFiles.set(`${root}/collections.json`, JSON.stringify({ collections: [], lastUpdated: '2026-01-01T00:00:00.000Z', version: 1 }));
  mockFiles.set(`${root}/tags.json`, JSON.stringify({
    tags: [{ id: 'tag-1', name: '遗留标签', count: 1, isCloudSynced: false }],
    lastUpdated: '2026-01-01T00:00:00.000Z',
    version: 1,
  }));
  mockFiles.set(`${root}/sync_status.json`, JSON.stringify({ pendingUploads: [], pendingUpdates: [], pendingDeletes: [], version: 1 }));
}

// 每个测试用全新模块实例（localTicketService 是单例，状态会在测试间泄漏）
async function freshModules(): Promise<{ UnifiedStorageService: import('./UnifiedStorageService').UnifiedStorageService }> {
  const mod = require('./UnifiedStorageService');
  return { UnifiedStorageService: mod.UnifiedStorageService as new () => import('./UnifiedStorageService').UnifiedStorageService };
}

describe('启动链集成（内存文件系统）', () => {
  beforeEach(() => {
    mockFiles.clear();
    mockDirs.clear();
    jest.resetModules();
    jest.clearAllMocks();
    const sqliteMock = jest.requireMock('expo-sqlite') as typeof import('../../__mocks__/expo-sqlite');
    sqliteMock.mockSqliteControls.reset();
  });

  it(
    '全新安装：AuthContext -> home -> settings -> profile -> 保存票据 全链路完成',
    async () => {
      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();

      // AuthContext 初始化设备上下文
      const settings = await storage.getSettings();
      expect(settings.storageMode).toBe('local-only');
      await storage.setCurrentUser('guest');
      // 本地个人版不再创建废弃的云同步队列文件
      expect(mockFiles.has('file:///docs/TicketManager/sync_status.json')).toBe(false);

      // home：initialize + loadBaseData + fetchTickets
      await storage.initialize();
      const [tags, collections, tickets] = await Promise.all([
        storage.getTags(),
        storage.getCollections(),
        storage.getTickets(),
      ]);
      expect(tags).toEqual([]);
      expect(collections).toEqual([]);
      expect(tickets).toEqual([]);

      // settings 界面
      const settingsAgain = await storage.getSettings();
      expect(settingsAgain.webdav?.enabled).toBe(false);

      // profile 界面
      const stats = await storage.getStorageStats();
      expect(stats.ticketCount).toBe(0);

      // 保存票据
      const created = await storage.createTicket(createTicketInput('新票据'), []);
      expect(created.title).toBe('新票据');

      // 保存后重新加载
      const ticketsAfter = await storage.getTickets();
      expect(ticketsAfter).toHaveLength(1);
      expect(ticketsAfter[0].title).toBe('新票据');
      const detail = await storage.getTicket(created.id);
      expect(detail?.ocrText).toBe('OCR 文本 新票据');
    },
    TEST_TIMEOUT,
  );

  it(
    '历史云同步字段与 sync_status.json 原样保留，本地读取不受影响',
    async () => {
      await seedLegacyData();
      const root = 'file:///docs/TicketManager';
      const legacySync = JSON.stringify({
        pendingUploads: ['legacy-cloud-id'],
        pendingUpdates: [],
        pendingDeletes: ['legacy-deleted-id'],
        version: 1,
      });
      mockFiles.set(`${root}/sync_status.json`, legacySync);
      for (const path of [`${root}/tickets/ticket-legacy/meta.json`, `${root}/tickets/index.json`]) {
        const data = JSON.parse(mockFiles.get(path)!);
        if (Array.isArray(data.tickets)) {
          data.tickets[0].isCloudSynced = true;
          data.tickets[0].cloudId = 'legacy-cloud-id';
        } else {
          data.isCloudSynced = true;
          data.cloudId = 'legacy-cloud-id';
          if (path.endsWith('/meta.json')) {
            data.lastSyncAt = '2026-01-02T00:00:00.000Z';
            data.tagIds = ['legacy-tag-id'];
            data.images[0].cloudUrl = 'https://legacy.example.com/image.jpg';
            data.images[0].cloudThumbnailUrl = 'https://legacy.example.com/thumb.jpg';
          }
        }
        mockFiles.set(path, JSON.stringify(data));
      }

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      const [ticket, index] = await Promise.all([
        storage.getTicket('ticket-legacy'),
        storage.getTickets(),
      ]);

      expect(ticket?.isCloudSynced).toBe(true);
      expect(ticket?.cloudId).toBe('legacy-cloud-id');
      expect(ticket?.lastSyncAt).toBe('2026-01-02T00:00:00.000Z');
      expect(ticket?.tagIds).toEqual(['legacy-tag-id']);
      expect(ticket?.images[0].cloudUrl).toBe('https://legacy.example.com/image.jpg');
      expect(index[0].isCloudSynced).toBe(true);
      expect(index[0].cloudId).toBe('legacy-cloud-id');
      expect(mockFiles.get(`${root}/sync_status.json`)).toBe(legacySync);

      const { localTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const addedImage = await localTicketService.addImageToTicket('ticket-legacy', 'file:///docs/TicketManager/tickets/ticket-legacy/images/original_0.jpg');
      expect(addedImage).not.toBeNull();
      expect((await storage.getTicket('ticket-legacy'))?.isCloudSynced).toBe(true);
      await localTicketService.removeImageFromTicket('ticket-legacy', addedImage!.id);
      expect((await storage.getTicket('ticket-legacy'))?.isCloudSynced).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '合集重命名和删除不再改写票据与合集的历史云标记',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const collection = await service.createCollection('历史合集');
      const collectionsPath = 'file:///docs/TicketManager/collections.json';
      const collectionsData = JSON.parse(mockFiles.get(collectionsPath)!);
      collectionsData.collections[0].cloudId = 'legacy-collection-cloud-id';
      collectionsData.collections[0].isCloudSynced = true;
      mockFiles.set(collectionsPath, JSON.stringify(collectionsData));

      expect(await service.updateCollection(collection.id, '重命名合集')).toBe(true);
      expect(JSON.parse(mockFiles.get(collectionsPath)!).collections[0]).toMatchObject({
        cloudId: 'legacy-collection-cloud-id',
        isCloudSynced: true,
      });

      const ticket = await service.createTicket({
        title: '合集内票据',
        isPrivate: false,
        collectionId: collection.id,
        collectionName: '重命名合集',
      }, []);
      const metaPath = `file:///docs/TicketManager/tickets/${ticket.id}/meta.json`;
      const metadata = JSON.parse(mockFiles.get(metaPath)!);
      metadata.cloudId = 'legacy-ticket-cloud-id';
      metadata.isCloudSynced = true;
      mockFiles.set(metaPath, JSON.stringify(metadata));

      expect(await service.deleteCollection(collection.id)).toBe(true);
      const restoredTicket = await service.getTicket(ticket.id);
      expect(restoredTicket).toMatchObject({
        cloudId: 'legacy-ticket-cloud-id',
        isCloudSynced: true,
      });
      expect(restoredTicket?.collectionId).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    '独占恢复入口有界保留合集与标签的历史云字段',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const [collection, tag] = await service.runExclusiveOperation('测试恢复', async mutation => [
        await mutation.createCollection('恢复合集', { isCloudSynced: true, cloudId: 'collection-cloud-id' }),
        await mutation.createTag('恢复标签', { isCloudSynced: true, cloudId: 'tag-cloud-id' }),
      ]);

      expect(collection).toMatchObject({ isCloudSynced: true, cloudId: 'collection-cloud-id' });
      expect(tag).toMatchObject({ isCloudSynced: true, cloudId: 'tag-cloud-id' });
      expect(JSON.parse(mockFiles.get('file:///docs/TicketManager/collections.json')!).collections[0]).toMatchObject(collection);
      expect(JSON.parse(mockFiles.get('file:///docs/TicketManager/tags.json')!).tags[0]).toMatchObject(tag);
    },
    TEST_TIMEOUT,
  );

  it(
    '并发启动：多界面同时触发 initialize/getTickets 不死锁',
    async () => {
      await seedLegacyData();
      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();

      // 模拟 AuthContext 与 home/settings/profile 同时触发
      const [settings, tickets, tags, stats] = await Promise.all([
        storage.getSettings().then(s => storage.setCurrentUser('guest').then(() => s)),
        storage.initialize().then(() => storage.getTickets()),
        storage.initialize().then(() => storage.getTags()),
        storage.initialize().then(() => storage.getStorageStats()),
      ]);

      expect(settings.storageMode).toBe('local-only');
      expect(tickets.map(t => t.id)).toContain('ticket-legacy');
      expect(tags.map(t => t.name)).toContain('遗留标签');
      expect(stats.ticketCount).toBe(1);
    },
    TEST_TIMEOUT,
  );

  it(
    '旧数据迁移：带云端 OCR 残留字段的设置与索引缺项自愈后链路正常',
    async () => {
      await seedLegacyData();
      // 再放一个未入索引的票据目录，触发 reconcileTicketIndex 自愈
      const root = 'file:///docs/TicketManager';
      mockEnsureDir(`${root}/tickets/ticket-orphan`);
      mockFiles.set(`${root}/tickets/ticket-orphan/meta.json`, JSON.stringify({
        id: 'ticket-orphan',
        title: '孤儿票据',
        isPrivate: false,
        isCloudSynced: false,
        createdAt: '2026-01-02T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        images: [],
        tags: [],
      }));

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      // 对齐 AuthContext 真实顺序：先 getSettings 再 setCurrentUser
      await storage.getSettings();
      await storage.setCurrentUser('guest');

      const tickets = await storage.getTickets();
      const ids = tickets.map(t => t.id).sort();
      expect(ids).toEqual(['ticket-legacy', 'ticket-orphan']);

      // 更新设置（复刻 settings 界面保存逻辑，不含 OCR 字段）
      const updated = await storage.updateSettings({
        storageMode: 'local-only',
        cloudBackup: false,
        allowPrivateCloudStorage: false,
      });
      expect(updated.storageMode).toBe('local-only');

      // 遗留票据的图片 URI 可解析且路径合法
      const detail = await storage.getTicket('ticket-legacy');
      expect(detail?.images[0].localPath).toBe('images/original_0.jpg');
      const uri = storage.getTicketImageUri('ticket-legacy', 'images/original_0.jpg');
      expect(uri).toBe('file:///docs/TicketManager/tickets/ticket-legacy/images/original_0.jpg');
    },
    TEST_TIMEOUT,
  );

  it(
    'SQLite 影子索引与 JSON 同步，数据库故障时票据操作继续走 JSON',
    async () => {
      const sqliteMock = jest.requireMock('expo-sqlite') as typeof import('../../__mocks__/expo-sqlite');
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { SqliteTicketIndexStore } = require('./SqliteTicketIndexStore') as typeof import('./SqliteTicketIndexStore');
      const service = new LocalTicketService();
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      sqliteMock.mockSqliteControls.failNextWrite();

      try {
        const created = await service.createTicket({ title: 'JSON 降级票据', isPrivate: false }, []);
        const jsonIndex = await service.getTicketIndex();
        const databasePath = 'file:///docs/TicketManager/ticket-index.sqlite';
        expect(sqliteMock.mockSqliteControls.openPaths()).toContain(databasePath);
        expect(jsonIndex.tickets.some(item => item.id === created.id)).toBe(true);
        expect((await service.getTicket(created.id))?.title).toBe('JSON 降级票据');
        expect(warnSpy).toHaveBeenCalledWith(
          '[LocalStorage] SQLite 影子索引不可用，继续使用 JSON 主存储:',
          expect.any(Error),
        );
      } finally {
        warnSpy.mockRestore();
      }

      // 新服务实例重新启用影子索引，验证启动时能从权威 JSON 重建。
      const recoveredService = new LocalTicketService();
      await recoveredService.initialize();
      const shadow = new SqliteTicketIndexStore('file:///docs/TicketManager');
      expect((await shadow.getAll()).tickets).toEqual((await recoveredService.getTicketIndex()).tickets);
      await shadow.close();
    },
    TEST_TIMEOUT,
  );

  it(
    '用户切换关闭旧影子库并为新用户使用独立数据库',
    async () => {
      const sqliteMock = jest.requireMock('expo-sqlite') as typeof import('../../__mocks__/expo-sqlite');
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      await service.createTicket({ title: '游客票据', isPrivate: false }, []);

      await service.setOwnerId('user-a');
      await service.createTicket({ title: '用户票据', isPrivate: false }, []);

      expect(sqliteMock.mockSqliteControls.openPaths()).toEqual(expect.arrayContaining([
        'file:///docs/TicketManager/ticket-index.sqlite',
        'file:///docs/TicketManager/user-a/ticket-index.sqlite',
      ]));
      expect((await service.getTickets()).map(ticket => ticket.title)).toEqual(['用户票据']);
    },
    TEST_TIMEOUT,
  );

  it(
    '索引写入中断：正式文件缺失时优先从 .tmp 恢复而非重置为空',
    async () => {
      const root = 'file:///docs/TicketManager';
      mockEnsureDir(`${root}/tickets`);
      mockFiles.set(`${root}/tickets/index.json.tmp`, JSON.stringify({
        tickets: [{ id: 't-tmp', title: '临时恢复', createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z', isCloudSynced: false, imageCount: 0, isPrivate: false }],
        lastUpdated: '2026-01-03T00:00:00.000Z',
        version: 1,
      }));

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      await storage.initialize();

      const { localTicketService } = require('./LocalTicketService');
      const index = await localTicketService.getTicketIndex();
      expect(index.tickets.map((t: { id: string }) => t.id)).toContain('t-tmp');
      expect(mockFiles.has(`${root}/tickets/index.json`)).toBe(true);
      expect(mockFiles.has(`${root}/tickets/index.json.tmp`)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '索引写入中断：只有 .bak 时从备份副本恢复',
    async () => {
      const root = 'file:///docs/TicketManager';
      mockEnsureDir(`${root}/tickets`);
      mockFiles.set(`${root}/tickets/index.json.bak`, JSON.stringify({
        tickets: [{ id: 't-bak', title: '备份恢复', createdAt: '2026-01-04T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z', isCloudSynced: false, imageCount: 0, isPrivate: false }],
        lastUpdated: '2026-01-04T00:00:00.000Z',
        version: 1,
      }));

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      await storage.initialize();

      const { localTicketService } = require('./LocalTicketService');
      const index = await localTicketService.getTicketIndex();
      expect(index.tickets.map((t: { id: string }) => t.id)).toContain('t-bak');
      expect(mockFiles.has(`${root}/tickets/index.json`)).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '锁定态索引缺 isPrivate：存在密文元数据即自愈为私密且列表不泄露',
    async () => {
      const root = 'file:///docs/TicketManager';
      mockEnsureDir(`${root}/tickets/t-priv`);
      const { encryptFile } = require('../security/PrivateStorageCryptoService');
      const { lockPrivacySession } = require('../security/PrivacySession');
      lockPrivacySession();

      const plainPath = `${root}/tickets/t-priv/.meta.json.plain`;
      mockFiles.set(plainPath, JSON.stringify({
        id: 't-priv',
        title: '私密票据',
        isPrivate: true,
        isCloudSynced: false,
        createdAt: '2026-01-05T00:00:00.000Z',
        updatedAt: '2026-01-05T00:00:00.000Z',
        images: [],
        tags: [],
      }));
      await encryptFile(plainPath, `${root}/tickets/t-priv/meta.enc`);
      mockFiles.delete(plainPath);

      // 索引项故意缺少 isPrivate，模拟历史数据
      mockFiles.set(`${root}/tickets/index.json`, JSON.stringify({
        tickets: [{ id: 't-priv', title: '私密票据', createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z', isCloudSynced: false, imageCount: 0 }],
        lastUpdated: '2026-01-05T00:00:00.000Z',
        version: 1,
      }));

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      await storage.initialize();

      const visible = await storage.getTickets();
      expect(visible.map(t => t.id)).not.toContain('t-priv');

      const { localTicketService } = require('./LocalTicketService');
      const index = await localTicketService.getTicketIndex();
      expect(index.tickets.find((t: { id: string }) => t.id === 't-priv')?.isPrivate).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '独占操作期间普通写入排队，且队列内部嵌套写入不会死锁',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const events: string[] = [];
      jest.spyOn(service as any, 'flushTicketIndex').mockResolvedValue(undefined);
      const writeSpy = jest.spyOn(service as any, 'createTagInternal').mockImplementation(async () => {
        events.push('write');
        return { id: 'tag', name: '排队标签', count: 0, isCloudSynced: false };
      });
      let release!: () => void;
      let markExclusiveStarted!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const exclusiveStarted = new Promise<void>(resolve => { markExclusiveStarted = resolve; });

      const exclusive = service.runExclusiveOperation('备份', async () => {
        events.push('exclusive-start');
        markExclusiveStarted();
        await gate;
        events.push('exclusive-end');
      });
      const queuedWrite = service.createTag('排队标签');
      try {
        await exclusiveStarted;
        expect(events).toEqual(['exclusive-start']);
        expect(writeSpy).not.toHaveBeenCalled();
      } finally {
        release();
      }
      await Promise.all([exclusive, queuedWrite]);
      expect(events).toEqual(['exclusive-start', 'exclusive-end', 'write']);

      await expect(service.runExclusiveOperation('恢复', async mutation => {
        await mutation.createTag('嵌套写入');
      })).resolves.toBeUndefined();
      expect(writeSpy).toHaveBeenCalledTimes(2);
    },
    TEST_TIMEOUT,
  );

  it(
    '独占操作内保存 WebDAV 状态复用写队列，不死锁',
    async () => {
      const { UnifiedStorageService } = await freshModules();
      const { localTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const storage = new UnifiedStorageService();
      await storage.initialize();
      const webdav = {
        enabled: true,
        serverUrl: 'https://webdav.example.com',
        username: 'ticketkeeper',
        remotePath: '/ticketkeeper',
        uploadAfterLocalBackup: true,
        autoBackupOnLaunch: false,
        autoBackupMinimumHours: 24,
      };

      await expect(localTicketService.runExclusiveOperation('上传备份', async mutation => {
        await storage.updateSettingsWithinMutation({
          webdav: { ...webdav, lastAttemptAt: '2026-01-01T00:00:00.000Z', lastSuccessAt: '2026-01-01T00:00:00.000Z' },
        }, mutation);
      })).resolves.toBeUndefined();

      expect((await storage.getSettings()).webdav).toMatchObject({
        enabled: true,
        lastAttemptAt: '2026-01-01T00:00:00.000Z',
        lastSuccessAt: '2026-01-01T00:00:00.000Z',
      });
      const persisted = JSON.parse(mockFiles.get('file:///docs/TicketManager/settings.json')!);
      expect(persisted.webdav.lastSuccessAt).toBe('2026-01-01T00:00:00.000Z');
    },
    TEST_TIMEOUT,
  );

  it(
    '私密索引持久化占位，解锁后仅内存补全且锁定统计不泄露',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession, lockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const service = new LocalTicketService();
      const privateCollection = await service.createCollection('私密合集');
      unlockPrivacySession();
      const privateTicket = await service.createTicket({
        title: '私密标题不应落索引',
        ticketDate: '2026-02-03',
        tags: ['共享标签', '私密标签'],
        collectionId: privateCollection.id,
        collectionName: privateCollection.name,
        isPrivate: true,
      }, []);
      await service.createTicket({ title: '公共票据', tags: ['共享标签'], isPrivate: false }, []);
      lockPrivacySession();

      const index = await service.getTicketIndex();
      const privateIndex = index.tickets.find(item => item.id === privateTicket.id);
      expect(privateIndex).toMatchObject({
        title: '私密票据',
        ticketDate: null,
        imageCount: 0,
        isPrivate: true,
        metadataPending: true,
      });
      expect(JSON.stringify(index)).not.toContain('私密标题不应落索引');
      expect((await service.getTags()).find(tag => tag.name === '共享标签')?.count).toBe(1);
      expect((await service.getTags()).some(tag => tag.name === '私密标签')).toBe(false);
      expect((await service.getCollections()).some(collection => collection.name === '私密合集')).toBe(false);
      expect((await service.getStorageStats()).ticketCount).toBe(1);

      unlockPrivacySession();
      const visible = await service.getTickets();
      expect(visible.find(item => item.id === privateTicket.id)?.title).toBe('私密标题不应落索引');
      expect(JSON.stringify(await service.getTicketIndex())).not.toContain('私密标题不应落索引');
      lockPrivacySession();
    },
    TEST_TIMEOUT,
  );

  it(
    '私密图片解密期间锁定：拒绝返回明文并等待解密结束后清理缓存',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession, lockPrivacySession, registerPrivacyCacheCleanup } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const service = new LocalTicketService();
      unlockPrivacySession();
      mockFiles.set('file:///cache/private-source.jpg', 'private-image-bytes');
      const ticket = await service.createTicket({
        title: '私密图片票',
        isPrivate: true,
      }, ['file:///cache/private-source.jpg']);
      const sourcePath = `file:///docs/TicketManager/tickets/${ticket.id}/${ticket.images[0].localPath}`;
      const targetPath = `${(service as any).getPrivateCacheDir()}/active/${ticket.id}/original_0.jpg`;
      const mockFileSystem = jest.requireMock('expo-file-system/legacy');
      const readImplementation = mockFileSystem.readAsStringAsync.getMockImplementation();
      let releaseRead!: () => void;
      let markReadStarted!: () => void;
      const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
      const readStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
      jest.spyOn(mockFileSystem, 'readAsStringAsync').mockImplementation(async (path: string, options?: { encoding?: string }) => {
        if (path === sourcePath) {
          markReadStarted();
          await readGate;
        }
        return readImplementation(path, options);
      });
      let cleanupPromise: Promise<void> | undefined;
      registerPrivacyCacheCleanup(() => {
        cleanupPromise = service.clearPrivateImageCache();
        return cleanupPromise;
      });

      const resolution = service.resolveTicketImageUri(ticket.id, ticket.images[0].localPath);
      try {
        await readStarted;
        lockPrivacySession();
      } finally {
        releaseRead();
      }
      await expect(resolution).rejects.toThrow('隐私会话已锁定');
      await cleanupPromise;
      expect(mockFiles.has(targetPath)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '私密转公开解密后会话锁定会取消提交并清理明文副本',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession, lockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const cryptoService = require('../security/PrivateStorageCryptoService') as typeof import('../security/PrivateStorageCryptoService');
      const service = new LocalTicketService();
      unlockPrivacySession();
      mockFiles.set('file:///cache/private-migration-source.jpg', 'private-image-bytes');
      const ticket = await service.createTicket({
        title: '待转公开私密票',
        isPrivate: true,
      }, ['file:///cache/private-migration-source.jpg']);
      const encryptedPath = `file:///docs/TicketManager/tickets/${ticket.id}/${ticket.images[0].localPath}`;
      const plainPath = encryptedPath.replace(/\.enc$/, '');
      const originalDecrypt = cryptoService.decryptFile;
      const decryptSpy = jest.spyOn(cryptoService, 'decryptFile').mockImplementation(async (...args: Parameters<typeof originalDecrypt>) => {
        const result = await originalDecrypt(...args);
        if (args[0].includes('/images/')) lockPrivacySession();
        return result;
      });

      try {
        await expect(service.updateTicket(ticket.id, { isPrivate: false })).rejects.toThrow('隐私会话已锁定');
      } finally {
        decryptSpy.mockRestore();
      }

      expect(mockFiles.has(plainPath)).toBe(false);
      expect(mockFiles.has(encryptedPath)).toBe(true);
      const index = await service.getTicketIndex();
      expect(index.tickets.find(item => item.id === ticket.id)?.isPrivate).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '合集重命名后详情读取以合集表为权威名称',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const collection = await service.createCollection('旧合集');
      const ticket = await service.createTicket({
        title: '合集票据',
        collectionId: collection.id,
        collectionName: '旧合集',
      }, []);
      await service.updateCollection(collection.id, '新合集');

      expect((await service.getTicket(ticket.id))?.collectionName).toBe('新合集');
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复回滚失败时抛出保留暂存现场的错误',
    async () => {
      const { LocalTicketService, StagedRestoreRollbackError } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '原始票据' }, []);
      const stagingRoot = 'file:///docs/TicketManager/.restore-test';
      const stagedDir = `${stagingRoot}/${original.id}`;
      mockEnsureDir(stagedDir);
      mockFiles.set(`${stagedDir}/meta.json`, JSON.stringify({
        ...original,
        title: '恢复票据',
        localPath: undefined,
      }));

      jest.spyOn(service as any, 'rebuildTagCounts')
        .mockRejectedValueOnce(new Error('发布索引失败'))
        .mockResolvedValue(undefined);
      const previousDir = `${stagingRoot}/previous/${original.id}`;
      const activeDir = `file:///docs/TicketManager/tickets/${original.id}`;
      const mockFileSystem = jest.requireMock('expo-file-system/legacy');
      const moveImplementation = mockFileSystem.moveAsync.getMockImplementation();
      jest.spyOn(mockFileSystem, 'moveAsync').mockImplementation(async ({ from, to }: { from: string; to: string }) => {
        if (from === previousDir && to === activeDir) throw new Error('回滚移动失败');
        return moveImplementation({ from, to });
      });
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.publishStagedRestores(stagingRoot, [original.id])).rejects.toMatchObject({
        name: 'StagedRestoreRollbackError',
        stagingRoot,
      });
      expect(mockDirs.has(previousDir)).toBe(true);
      expect(StagedRestoreRollbackError).toBeDefined();
      const { SqliteTicketIndexStore } = require('./SqliteTicketIndexStore') as typeof import('./SqliteTicketIndexStore');
      const shadow = new SqliteTicketIndexStore(service.getBaseDir());
      expect((await shadow.getAll()).tickets).toEqual((await service.getTicketIndex()).tickets);
      await shadow.close();
    },
    TEST_TIMEOUT,
  );
});
