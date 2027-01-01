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

jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }), { virtual: true });

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    setItemAsync: jest.fn(async (key: string, value: string) => { store.set(key, value); }),
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key: string) => { store.delete(key); }),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  };
});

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
    randomUUID: jest.fn(() => `${mockRandomHex(4)}-${mockRandomHex(2)}-4${mockRandomHex(3).slice(0, 3)}-a${mockRandomHex(3).slice(0, 3)}-${mockRandomHex(6)}`),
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

  afterEach(() => {
    // Each test resets the module registry; stop its session timer before discarding that instance.
    const session = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
    session.registerPrivacyCacheCleanup(async () => undefined);
    session.lockPrivacySession();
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
    '启动链递归清理嵌套 images 中的进程遗留明文与临时文件',
    async () => {
      const root = 'file:///docs/TicketManager';
      const nested = `${root}/tickets/ticket-stale/images/nested`;
      mockEnsureDir(nested);
      mockFiles.set(`${root}/tickets/ticket-stale/meta.json`, JSON.stringify({
        id: 'ticket-stale',
        title: '含遗留临时文件的票据',
        isPrivate: false,
        isCloudSynced: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        images: [],
        tags: [],
      }));
      mockFiles.set(`${root}/tickets/ticket-stale/.meta.json.plain`, 'plaintext');
      mockFiles.set(`${nested}/photo.jpg.tmp`, 'partial');
      mockFiles.set(`${nested}/abandoned.plain`, 'plaintext');
      mockFiles.set(`${nested}/photo.jpg.enc`, 'ciphertext');
      mockFiles.set(`${nested}/photo.jpg`, 'public-image');

      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();
      await storage.initialize();

      expect(mockFiles.has(`${root}/tickets/ticket-stale/.meta.json.plain`)).toBe(false);
      expect(mockFiles.has(`${nested}/photo.jpg.tmp`)).toBe(false);
      expect(mockFiles.has(`${nested}/abandoned.plain`)).toBe(false);
      expect(mockFiles.has(`${nested}/photo.jpg.enc`)).toBe(true);
      expect(mockFiles.has(`${nested}/photo.jpg`)).toBe(true);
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
    '公开索引保留真实合集与稳定标签引用，重命名和合并不改变目标 ID',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const collection = await service.createCollection('归档合集');
      const sourceTag = await service.createTag('来源标签');
      const targetTag = await service.createTag('目标标签');
      const created = await service.createTicket({
        title: '带标签和合集的票据',
        isPrivate: false,
        collectionId: collection.id,
        collectionName: collection.name,
        tags: [sourceTag.name, targetTag.name],
      }, []);

      const initialIndex = (await service.getTicketIndex()).tickets.find(item => item.id === created.id);
      expect(initialIndex).toMatchObject({
        collectionId: collection.id,
        collectionName: collection.name,
        tagRefs: [
          { id: sourceTag.id, name: sourceTag.name },
          { id: targetTag.id, name: targetTag.name },
        ],
      });

      expect(await service.renameTag(sourceTag.id, '重命名标签')).toBe(true);
      const renamed = await service.getTicket(created.id);
      expect(renamed?.tagRefs?.[0]).toEqual({ id: sourceTag.id, name: '重命名标签' });

      expect(await service.mergeTags([sourceTag.id], targetTag.id)).toBe(true);
      const merged = await service.getTicket(created.id);
      expect(merged?.tags).toEqual(['目标标签']);
      expect(merged?.tagRefs).toEqual([{ id: targetTag.id, name: '目标标签' }]);
      expect((await service.getTicketIndex()).tickets.find(item => item.id === created.id)?.tagRefs)
        .toEqual([{ id: targetTag.id, name: '目标标签' }]);
    },
    TEST_TIMEOUT,
  );

  it(
    '票据已移入回收站后索引刷新失败不误报，后续写链仍可恢复',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const ticket = await service.createTicket({ title: '已提交删除', isPrivate: false }, []);
      const flushSpy = jest.spyOn(service as any, 'flushTicketIndexNow').mockRejectedValueOnce(new Error('模拟索引写入失败'));
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect(await service.deleteTicket(ticket.id)).toBe(true);
        expect(await service.getTicket(ticket.id)).toBeNull();
        expect((await service.getTicketIndex()).tickets.some(item => item.id === ticket.id)).toBe(false);
        await expect(service.createTicket({ title: '故障后的新票据', isPrivate: false }, [])).resolves.toMatchObject({ title: '故障后的新票据' });
        expect(flushSpy).toHaveBeenCalledTimes(2);
      } finally {
        flushSpy.mockRestore();
        errorSpy.mockRestore();
      }
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复发布第二张票失败时按本次日志回滚第一张被替换的票据',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '发布前原件', isPrivate: false }, []);
      const secondId = 'restore-invalid-second';
      let stagingRoot = '';
      let createdCollectionId = '';
      await service.runExclusiveOperation('测试发布回滚', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
        const collection = await mutation.createCollection('发布回滚临时合集', undefined, stagingRoot);
        createdCollectionId = collection.id;
        const firstDir = `${stagingRoot}/${original.id}`;
        mockEnsureDir(firstDir);
        mockFiles.set(`${firstDir}/meta.json`, JSON.stringify({ ...original, title: '临时替换票' }));
        mockEnsureDir(`${stagingRoot}/${secondId}`);
      });

      await expect(service.publishStagedRestores(stagingRoot, [original.id, secondId]))
        .rejects.toThrow('恢复票据元数据无效');
      expect((await service.getTicket(original.id))?.title).toBe('发布前原件');
      expect(await service.getTicket(secondId)).toBeNull();
      expect((await service.getTicketIndex()).tickets.map(item => item.id)).toEqual([original.id]);
      expect((await service.getCollections()).some(item => item.id === createdCollectionId)).toBe(false);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '零计数标签恢复复用完整标签表中的稳定 ID',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const tag = await service.createTag('历史零计数标签');
      await service.runExclusiveOperation('测试标签复用', async mutation => {
        const reused = await mutation.ensureTagForRestore(tag.name);
        expect(reused).toEqual({ tag, created: false });
      });
      expect(await service.getTags()).toEqual([]);
      expect(JSON.parse(mockFiles.get('file:///docs/TicketManager/tags.json')!).tags[0].id).toBe(tag.id);
    },
    TEST_TIMEOUT,
  );

  it(
    '存在私密票时锁定态拒绝重命名、合并和删除标签，解锁后更新稳定引用',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession, lockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const service = new LocalTicketService();
      const source = await service.createTag('私密来源标签');
      const target = await service.createTag('私密目标标签');
      unlockPrivacySession();
      try {
        const ticket = await service.createTicket({
          title: '锁定态标签保护票',
          isPrivate: true,
          tags: [source.name, target.name],
        }, []);
        lockPrivacySession();
        await expect(service.renameTag(source.id, '新来源标签')).rejects.toThrow('请先解锁隐私箱');
        await expect(service.mergeTags([source.id], target.id)).rejects.toThrow('请先解锁隐私箱');
        await expect(service.deleteTag(target.id)).rejects.toThrow('请先解锁隐私箱');
        unlockPrivacySession();
        expect(await service.renameTag(source.id, '新来源标签')).toBe(true);
        expect(await service.mergeTags([source.id], target.id)).toBe(true);
        expect((await service.getTicket(ticket.id))?.tagRefs).toEqual([{ id: target.id, name: target.name }]);
      } finally {
        lockPrivacySession();
      }
    },
    TEST_TIMEOUT,
  );

  it(
    '批量删除逐项返回真实结果，失败项不阻断后续票据且输入 ID 会去重',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const deleteSpy = jest.spyOn(service as any, 'deleteTicketInternal').mockImplementation(async (id: string) => {
        if (id === 'throws') throw new Error('模拟删除失败');
        if (id === 'missing') return false;
        return true;
      });
      const flushSpy = jest.spyOn(service as any, 'flushTicketIndexInternal').mockResolvedValue(undefined);

      try {
        const result = await service.deleteTickets(['ok', 'throws', 'missing', 'ok']);
        expect(result).toEqual({
          succeeded: ['ok'],
          failed: [
            { id: 'throws', reason: '模拟删除失败' },
            { id: 'missing', reason: '票据不存在、无权读取或当前平台不支持删除' },
          ],
        });
        expect(deleteSpy.mock.calls.map(call => call[0])).toEqual(['ok', 'throws', 'missing']);
        expect(flushSpy).toHaveBeenCalledTimes(1);
      } finally {
        deleteSpy.mockRestore();
        flushSpy.mockRestore();
      }
    },
    TEST_TIMEOUT,
  );

  it(
    '标签移入回收站后保留零计数标签 ID，但标签列表不再展示',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const tag = await service.createTag('临时标签');
      const created = await service.createTicket({ title: '待删除票据', isPrivate: false, tags: [tag.name] }, []);

      expect(await service.deleteTicket(created.id)).toBe(true);
      expect(await service.getTags()).toEqual([]);
      const savedTags = JSON.parse(mockFiles.get('file:///docs/TicketManager/tags.json')!).tags as Array<{ id: string; count: number }>;
      expect(savedTags).toContainEqual(expect.objectContaining({ id: tag.id, count: 0 }));
    },
    TEST_TIMEOUT,
  );

  it(
    '回收站恢复与活动目录冲突时生成可被备份和 PDF 接受的新 UUID',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '待恢复票据' }, []);
      await service.deleteTicket(original.id);
      mockEnsureDir(`file:///docs/TicketManager/tickets/${original.id}`);

      expect(await service.restoreTicket(original.id)).toBe(true);
      const restored = (await service.getTickets()).find(item => item.title === '待恢复票据');
      expect(restored).toBeDefined();
      expect(restored!.id).not.toBe(original.id);
      expect(restored!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect((await service.getTrashedTickets()).some(item => item.id === original.id)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复覆盖私密图片后使旧明文缓存失效',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession } = require('@/services/security/PrivacySession') as typeof import('@/services/security/PrivacySession');
      const cryptoService = require('@/services/security/PrivateStorageCryptoService') as typeof import('@/services/security/PrivateStorageCryptoService');
      const fileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
      const service = new LocalTicketService();
      unlockPrivacySession();
      mockFiles.set('file:///cache/source.jpg', 'old-image');
      const original = await service.createTicket({ title: '私密图片票据', isPrivate: true }, ['file:///cache/source.jpg']);
      const imagePath = original.images[0].localPath;
      const cachedUri = await service.resolveTicketImageUri(original.id, imagePath);
      expect(await fileSystem.readAsStringAsync(cachedUri)).toBe('old-image');

      mockFiles.set('file:///cache/replacement.jpg', 'new-image');
      await service.runExclusiveOperation('测试恢复图片缓存', async mutation => {
        const stagingRoot = await mutation.beginStagedRestore();
        const stagedDir = `${stagingRoot}/${original.id}`;
        await fileSystem.makeDirectoryAsync(`${stagedDir}/images`, { intermediates: true });
        await cryptoService.encryptFile('file:///cache/replacement.jpg', `${stagedDir}/images/original_0.jpg.enc`);
        await mutation.writeRestoredTicketMetadata(stagedDir, { ...original, title: '恢复后的私密票据' });
        await mutation.publishStagedRestores(stagingRoot, [original.id]);
      });

      expect((await fileSystem.getInfoAsync(cachedUri)).exists).toBe(false);
      const refreshedUri = await service.resolveTicketImageUri(original.id, imagePath);
      expect(await fileSystem.readAsStringAsync(refreshedUri)).toBe('new-image');
    },
    TEST_TIMEOUT,
  );

  it(
    '私密图片缓存租约期间锁定清理延后，释放后立即删除明文',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const cachePath = 'file:///cache/TicketManager-private/guest/active/image.jpg';
      mockEnsureDir('file:///cache/TicketManager-private/guest/active');
      mockFiles.set(cachePath, 'plaintext');
      service.retainPrivateImageCache();
      try {
        await service.clearPrivateImageCache();
        expect(mockFiles.has(cachePath)).toBe(true);
      } finally {
        await service.releasePrivateImageCache();
      }
      expect(mockFiles.has(cachePath)).toBe(false);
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
    '用户切换等待进行中的公共读取，完成后才发布新目录',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      await service.getSettings();
      let releaseRead!: () => void;
      const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
      const getSettingsImplementation = (service as any).getSettingsInternal.bind(service);
      const readSpy = jest.spyOn(service as any, 'getSettingsInternal').mockImplementation(async () => {
        await readGate;
        return getSettingsImplementation();
      });

      const reading = service.getSettings();
      await new Promise<void>(resolve => setImmediate(resolve));
      const switching = service.setOwnerId('user-a');
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(service.getOwnerId()).toBe('guest');

      releaseRead();
      await reading;
      await switching;
      readSpy.mockRestore();
      expect(service.getOwnerId()).toBe('user-a');
    },
    TEST_TIMEOUT,
  );

  it(
    '统一存储用户切换期间公共读取等待切换完成，不混用新旧设置',
    async () => {
      const { UnifiedStorageService } = await freshModules();
      const { localTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const storage = new UnifiedStorageService();
      await storage.setCurrentUser('user-a');
      await storage.updateSettings({ avatar: 'user-a-avatar' });
      let releaseSwitch!: () => void;
      const switchGate = new Promise<void>(resolve => { releaseSwitch = resolve; });
      const setOwnerImplementation = localTicketService.setOwnerId.bind(localTicketService);
      const switchSpy = jest.spyOn(localTicketService, 'setOwnerId').mockImplementation(async (ownerId: string) => {
        await switchGate;
        await setOwnerImplementation(ownerId);
      });

      const switching = storage.setCurrentUser('guest');
      await new Promise<void>(resolve => setImmediate(resolve));
      let readSettled = false;
      const reading = storage.getSettings().then(
        value => { readSettled = true; return value; },
        error => { readSettled = true; throw error; },
      );
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(readSettled).toBe(false);
      expect(storage.getCurrentOwnerId()).toBe('user-a');

      releaseSwitch();
      await switching;
      const settings = await reading;
      switchSpy.mockRestore();
      expect(storage.getCurrentOwnerId()).toBe('guest');
      expect(settings.avatar).not.toBe('user-a-avatar');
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
      const privateIndexItem = index.tickets.find((t: { id: string }) => t.id === 't-priv')?.isPrivate;
      expect(privateIndexItem).toBe(true);
      const privateItem = index.tickets.find((t: { id: string }) => t.id === 't-priv');
      expect(privateItem).not.toHaveProperty('tagRefs');
      expect(privateItem).not.toHaveProperty('collectionName');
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
    '独占操作阻塞外部票据读取，内部读取复用门禁不会死锁',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const ticket = await service.createTicket({ title: '读取门禁票据' }, []);
      let release!: () => void;
      let markExclusiveStarted!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const exclusiveStarted = new Promise<void>(resolve => { markExclusiveStarted = resolve; });
      const exclusive = service.runExclusiveOperation('备份', async mutation => {
        markExclusiveStarted();
        expect((await mutation.getTicket(ticket.id))?.title).toBe('读取门禁票据');
        await gate;
      });
      await exclusiveStarted;
      let settled = false;
      const externalRead = service.getTicket(ticket.id).then(result => {
        settled = true;
        return result;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      release();
      await expect(externalRead).resolves.toMatchObject({ title: '读取门禁票据' });
      await exclusive;
    },
    TEST_TIMEOUT,
  );

  it(
    '独占操作等待已经开始的票据读取结束',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const ticket = await service.createTicket({ title: '在途读取票据' }, []);
      let releaseRead!: () => void;
      let markReadStarted!: () => void;
      const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
      const readStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
      const originalRead = (service as any).readTicketMetadata.bind(service);
      jest.spyOn(service as any, 'readTicketMetadata').mockImplementation(async (...args: unknown[]) => {
        markReadStarted();
        await readGate;
        return originalRead(...args);
      });
      const read = service.getTicket(ticket.id);
      await readStarted;
      let exclusiveStarted = false;
      const exclusive = service.runExclusiveOperation('恢复', async () => {
        exclusiveStarted = true;
      });
      await Promise.resolve();
      expect(exclusiveStarted).toBe(false);
      releaseRead();
      await Promise.all([read, exclusive]);
      expect(exclusiveStarted).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '搜索读取失败时等待其余在途读取结束，再释放独占操作读屏障',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const failing = await service.createTicket({
        title: 'AAA 失败票据', summary: '共享搜索词', isPrivate: false,
      }, []);
      const pending = await service.createTicket({
        title: 'ZZZ 挂起票据', summary: '共享搜索词', isPrivate: false,
      }, []);
      await service.flushTicketIndex();
      let releaseFailure!: () => void;
      let releasePending!: () => void;
      let markFailingStarted!: () => void;
      let markPendingStarted!: () => void;
      const failureGate = new Promise<void>(resolve => { releaseFailure = resolve; });
      const pendingGate = new Promise<void>(resolve => { releasePending = resolve; });
      const failingStarted = new Promise<void>(resolve => { markFailingStarted = resolve; });
      const pendingStarted = new Promise<void>(resolve => { markPendingStarted = resolve; });
      const originalRead = (service as any).readTicketMetadata.bind(service);
      jest.spyOn(service as any, 'readTicketMetadata').mockImplementation(async (...args: unknown[]) => {
        const ticketPath = String(args[0]);
        if (ticketPath.includes(failing.id)) {
          markFailingStarted();
          await failureGate;
          throw new Error('metadata read failed');
        }
        if (ticketPath.includes(pending.id)) {
          markPendingStarted();
          await pendingGate;
        }
        return originalRead(...args);
      });

      const search = service.searchTickets('共享搜索词');
      await Promise.all([failingStarted, pendingStarted]);
      let searchSettled = false;
      void search.catch(() => undefined).then(() => { searchSettled = true; });
      releaseFailure();
      await new Promise(resolve => setTimeout(resolve, 0));
      // 搜索也要等待在途 worker，不能因首个失败提前结束并释放外层读屏障。
      expect(searchSettled).toBe(false);

      let exclusiveStarted = false;
      const exclusive = service.runExclusiveOperation('恢复', async () => {
        exclusiveStarted = true;
      });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(exclusiveStarted).toBe(false);
      releasePending();
      await expect(search).rejects.toThrow('metadata read failed');
      await exclusive;
      expect(exclusiveStarted).toBe(true);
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

      const lockedPlaceholders = await service.getTickets({ includePrivatePlaceholders: true });
      expect(lockedPlaceholders.map(item => item.id)).toContain(privateTicket.id);
      const lockedPrivateItem = lockedPlaceholders.find(item => item.id === privateTicket.id);
      expect(lockedPrivateItem).toMatchObject({ title: '私密票据', isPrivate: true, metadataPending: true });
      expect(JSON.stringify(lockedPlaceholders)).not.toContain('私密标题不应落索引');

      const sharedTagId = (await service.getTags()).find(tag => tag.name === '共享标签')!.id;
      const lockedByTag = await service.getTickets({ includePrivatePlaceholders: true, tagFilter: sharedTagId });
      expect(lockedByTag).toHaveLength(1);
      expect(lockedByTag[0].id).not.toBe(privateTicket.id);
      expect(lockedByTag[0]?.title).toBe('公共票据');

      unlockPrivacySession();
      const visible = await service.getTickets();
      expect(visible.find(item => item.id === privateTicket.id)?.title).toBe('私密标题不应落索引');
      expect(JSON.stringify(await service.getTicketIndex())).not.toContain('私密标题不应落索引');
      lockPrivacySession();
    },
    TEST_TIMEOUT,
  );

  it(
    '重复正文搜索命中内存缓存，索引标题命中与结果顺序保持不变',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const fileSystem = jest.requireMock('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
      const service = new LocalTicketService();
      const first = await service.createTicket({
        title: '第一张',
        summary: '包含独特缓存关键词的正文',
        isPrivate: false,
      }, []);
      const second = await service.createTicket({
        title: '标题命中缓存关键词',
        summary: '无关正文',
        isPrivate: false,
      }, []);
      await service.flushTicketIndex();
      const readSpy = jest.spyOn(fileSystem, 'readAsStringAsync');
      const metaReads = () => readSpy.mock.calls.filter(([path]) =>
        String(path).includes('/tickets/') && String(path).endsWith('/meta.json')).length;

      const firstResults = await service.searchTickets('缓存关键词');
      const readsAfterFirst = metaReads();
      const secondResults = await service.searchTickets('缓存关键词');

      expect(firstResults.map(item => item.id)).toEqual([second.id, first.id]);
      expect(secondResults.map(item => item.id)).toEqual(firstResults.map(item => item.id));
      expect(readsAfterFirst).toBeGreaterThan(0);
      expect(metaReads()).toBe(readsAfterFirst);
      readSpy.mockRestore();
    },
    TEST_TIMEOUT,
  );

  it(
    '删除合集清理公共及已解锁私密元数据，锁定私密票不解密且索引无悬空关联',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession, lockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const cryptoService = require('../security/PrivateStorageCryptoService') as typeof import('../security/PrivateStorageCryptoService');
      const service = new LocalTicketService();
      const lockedCollection = await service.createCollection('锁定时删除的合集');
      const unlockedCollection = await service.createCollection('解锁后删除的合集');
      const lockedPublic = await service.createTicket({
        title: '锁定场景公共票', isPrivate: false,
        collectionId: lockedCollection.id, collectionName: lockedCollection.name,
      }, []);
      unlockPrivacySession();
      const lockedPrivate = await service.createTicket({
        title: '锁定场景私密票', isPrivate: true,
        collectionId: lockedCollection.id, collectionName: lockedCollection.name,
      }, []);
      const unlockedPrivate = await service.createTicket({
        title: '解锁场景私密票', isPrivate: true,
        collectionId: unlockedCollection.id, collectionName: unlockedCollection.name,
      }, []);
      lockPrivacySession();
      const decryptSpy = jest.spyOn(cryptoService, 'decryptFile');

      expect(await service.deleteCollection(lockedCollection.id)).toBe(true);
      expect(JSON.parse(mockFiles.get(`file:///docs/TicketManager/tickets/${lockedPublic.id}/meta.json`)!).collectionId).toBeUndefined();
      expect(decryptSpy).not.toHaveBeenCalled();
      let index = JSON.parse(mockFiles.get('file:///docs/TicketManager/tickets/index.json')!);
      expect(index.tickets.find((item: { id: string }) => item.id === lockedPrivate.id)).not.toHaveProperty('collectionId');

      unlockPrivacySession();
      expect(await service.deleteCollection(unlockedCollection.id)).toBe(true);
      expect(decryptSpy).toHaveBeenCalled();
      const rawUnlockedPrivate = await (service as any).readTicketMetadata(
        `file:///docs/TicketManager/tickets/${unlockedPrivate.id}`,
      );
      expect(rawUnlockedPrivate.collectionId).toBeUndefined();
      expect(rawUnlockedPrivate.collectionName).toBeUndefined();
      index = JSON.parse(mockFiles.get('file:///docs/TicketManager/tickets/index.json')!);
      expect(index.tickets.find((item: { id: string }) => item.id === unlockedPrivate.id)).not.toHaveProperty('collectionId');
      decryptSpy.mockRestore();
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
    '存在未结算恢复日志时拒绝开始第二次恢复，保护 previous 原件',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      let stagingRoot = '';
      await service.runExclusiveOperation('第一次恢复', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
      });

      await expect(service.runExclusiveOperation('第二次恢复', async mutation => {
        await mutation.beginStagedRestore();
      })).rejects.toThrow('存在尚未结算的恢复日志');
      expect(JSON.parse(mockFiles.get('file:///docs/TicketManager/.restore-journal.json')!).stagingRoot).toBe(stagingRoot);
      expect(mockDirs.has(stagingRoot)).toBe(true);
    },
    TEST_TIMEOUT,
  );

  it(
    '公开转私密提交失败时索引已遮蔽，不残留标题和缩略图',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const service = new LocalTicketService();
      const ticket = await service.createTicket({ title: '敏感标题', ticketDate: '2026-01-01' }, []);
      unlockPrivacySession();
      jest.spyOn(service as any, 'writeTicketMetadata').mockRejectedValue(new Error('模拟私密元数据提交失败'));

      await expect(service.updateTicket(ticket.id, { isPrivate: true })).rejects.toThrow('模拟私密元数据提交失败');
      const item = (await service.getTicketIndex()).tickets.find(entry => entry.id === ticket.id);
      expect(item).toMatchObject({ title: '私密票据', isPrivate: true, metadataPending: true });
      expect(item?.ticketDate).toBeNull();
      expect(item?.thumbnailPath).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    '启动时按 meta.enc 修复隐私标记冲突并清除上一进程明文缓存',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const { unlockPrivacySession } = require('../security/PrivacySession') as typeof import('../security/PrivacySession');
      const service = new LocalTicketService();
      unlockPrivacySession();
      const ticket = await service.createTicket({ title: '私密标题', isPrivate: true }, []);
      const index = JSON.parse(mockFiles.get('file:///docs/TicketManager/tickets/index.json')!);
      index.tickets[0] = { ...index.tickets[0], title: ticket.title, isPrivate: false, metadataPending: false };
      mockFiles.set('file:///docs/TicketManager/tickets/index.json', JSON.stringify(index));
      const cacheFile = `file:///cache/TicketManager-private/guest/active/${ticket.id}/original.jpg`;
      mockEnsureDir('file:///cache/TicketManager-private/guest');
      mockFiles.set(cacheFile, 'plaintext');

      const restarted = new LocalTicketService();
      await restarted.initialize();
      const repaired = (await restarted.getTicketIndex()).tickets.find(item => item.id === ticket.id);
      expect(repaired).toMatchObject({ title: '私密票据', isPrivate: true, metadataPending: true });
      expect(mockFiles.has(cacheFile)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复元数据先记录日志，写入失败后启动仍能识别并清理副作用',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const collectionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await service.initialize();
      let stagingRoot = '';
      const writeImplementation = (service as any).writeJsonFile.bind(service);
      const writeSpy = jest.spyOn(service as any, 'writeJsonFile').mockImplementation(async (path: string, data: unknown) => {
        if (path.endsWith('/collections.json')) throw new Error('模拟合集写入失败');
        return writeImplementation(path, data);
      });

      await expect(service.runExclusiveOperation('测试恢复日志顺序', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
        await mutation.createCollection('未完成的合集', undefined, stagingRoot, collectionId);
      })).rejects.toThrow('模拟合集写入失败');
      writeSpy.mockRestore();

      const journal = JSON.parse(mockFiles.get('file:///docs/TicketManager/.restore-journal.json')!);
      expect(journal.createdCollectionIds).toContain(collectionId);
      const restarted = new LocalTicketService();
      expect((await restarted.getCollections()).some(item => item.id === collectionId)).toBe(false);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(false);
      expect(mockDirs.has(stagingRoot)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '普通恢复回滚按新建 ID 精确清理，不按标签名称改写其他票据',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const existingTag = await service.createTag('原有标签');
      const existingTicket = await service.createTicket({ title: '原有票据', tags: [existingTag.name] }, []);
      let stagingRoot = '';
      let createdTagId = '';
      await service.runExclusiveOperation('测试精确回滚', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
        await mutation.createCollection('临时合集', undefined, stagingRoot);
        const { tag } = await mutation.ensureTagForRestore('临时标签', undefined, stagingRoot);
        createdTagId = tag.id;
      });
      const referencingTicket = await service.createTicket({ title: '引用临时标签的票据', tags: ['临时标签'] }, []);

      await service.runExclusiveOperation('回滚测试恢复', async mutation => {
        await mutation.rollbackStagedRestore(stagingRoot);
      });

      expect((await service.getCollections()).some(item => item.name === '临时合集')).toBe(false);
      expect((await service.getTags()).some(item => item.id === createdTagId)).toBe(false);
      expect((await service.getTicket(referencingTicket.id))?.tags).toEqual(['临时标签']);
      expect((await service.getTicket(existingTicket.id))?.tags).toEqual(['原有标签']);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复暂存阶段崩溃后启动清理暂存副本并保留原有数据',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '原有票据' }, []);
      let stagingRoot = '';
      let collectionId = '';
      let tagId = '';
      await service.runExclusiveOperation('测试暂存恢复', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
        const collection = await mutation.createCollection('中断恢复临时合集');
        const tag = await mutation.createTag('中断恢复临时标签');
        collectionId = collection.id;
        tagId = tag.id;
        await mutation.recordStagedRestoreSideEffects(stagingRoot, [collectionId], [tagId]);
        const stagedDir = `${stagingRoot}/${original.id}`;
        mockEnsureDir(stagedDir);
        mockFiles.set(`${stagedDir}/meta.json`, JSON.stringify({ ...original, title: '未发布副本' }));
      });

      const restarted = new LocalTicketService();
      expect((await restarted.getTicket(original.id))?.title).toBe('原有票据');
      expect(mockDirs.has(stagingRoot)).toBe(false);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(false);
      expect((await restarted.getCollections()).some(item => item.id === collectionId)).toBe(false);
      expect((await restarted.getTags()).some(item => item.id === tagId)).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '恢复发布阶段崩溃后启动回滚已替换票据并删除未发布新票',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '崩溃前票据' }, []);
      const restored = { ...original, title: '已发布但未结算' };
      const added = { ...original, id: 'restored-new-ticket', title: '不应保留的新票' };
      let stagingRoot = '';
      await service.runExclusiveOperation('测试发布恢复', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
        for (const ticket of [restored, added]) {
          const stagedDir = `${stagingRoot}/${ticket.id}`;
          mockEnsureDir(stagedDir);
          mockFiles.set(`${stagedDir}/meta.json`, JSON.stringify(ticket));
        }
      });
      const previousDir = `${stagingRoot}/previous/${original.id}`;
      const activeDir = `file:///docs/TicketManager/tickets/${original.id}`;
      await require('expo-file-system/legacy').moveAsync({ from: activeDir, to: previousDir });
      await require('expo-file-system/legacy').moveAsync({
        from: `${stagingRoot}/${original.id}`,
        to: activeDir,
      });
      await require('expo-file-system/legacy').moveAsync({
        from: `${stagingRoot}/${added.id}`,
        to: `file:///docs/TicketManager/tickets/${added.id}`,
      });
      mockFiles.set('file:///docs/TicketManager/.restore-journal.json', JSON.stringify({
        version: 1,
        phase: 'publishing',
        stagingRoot,
        tickets: [
          { ticketId: original.id, hadPreviousTicket: true },
          { ticketId: added.id, hadPreviousTicket: false },
        ],
        createdCollectionIds: [],
        createdTagIds: [],
        updatedAt: new Date().toISOString(),
      }));
      const index = JSON.parse(mockFiles.get('file:///docs/TicketManager/tickets/index.json')!);
      index.tickets = [
        { ...index.tickets[0], id: added.id, title: added.title },
        { ...index.tickets[0], title: restored.title },
      ];
      mockFiles.set('file:///docs/TicketManager/tickets/index.json', JSON.stringify(index));
      jest.spyOn(console, 'log').mockImplementation(() => undefined);

      const restarted = new LocalTicketService();
      expect((await restarted.getTicket(original.id))?.title).toBe('崩溃前票据');
      expect(await restarted.getTicket(added.id)).toBeNull();
      const repairedIndex = await restarted.getTicketIndex();
      expect(repairedIndex.tickets.map(item => item.id)).toEqual([original.id]);
      expect(repairedIndex.tickets[0].title).toBe('崩溃前票据');
      expect(mockDirs.has(stagingRoot)).toBe(false);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    '启动回滚无法完成时拒绝继续初始化并保留恢复现场',
    async () => {
      const { LocalTicketService } = require('./LocalTicketService') as typeof import('./LocalTicketService');
      const service = new LocalTicketService();
      const original = await service.createTicket({ title: '必须保留的旧票' }, []);
      let stagingRoot = '';
      await service.runExclusiveOperation('测试回滚失败', async mutation => {
        stagingRoot = await mutation.beginStagedRestore();
      });
      const activeDir = `file:///docs/TicketManager/tickets/${original.id}`;
      const previousDir = `${stagingRoot}/previous/${original.id}`;
      const fileSystem = require('expo-file-system/legacy');
      await fileSystem.makeDirectoryAsync(`${stagingRoot}/previous`, { intermediates: true });
      await fileSystem.moveAsync({ from: activeDir, to: previousDir });
      mockFiles.set('file:///docs/TicketManager/.restore-journal.json', JSON.stringify({
        version: 1,
        phase: 'publishing',
        stagingRoot,
        tickets: [{ ticketId: original.id, hadPreviousTicket: true }],
        createdCollectionIds: [],
        createdTagIds: [],
        updatedAt: new Date().toISOString(),
      }));
      const moveImplementation = fileSystem.moveAsync.getMockImplementation();
      jest.spyOn(fileSystem, 'moveAsync').mockImplementation(async ({ from, to }: { from: string; to: string }) => {
        if (from === previousDir && to === activeDir) throw new Error('模拟回滚移动失败');
        return moveImplementation({ from, to });
      });
      jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const restarted = new LocalTicketService();
      await expect(restarted.getTicketIndex()).rejects.toThrow('无法安全回滚');
      expect(mockDirs.has(previousDir)).toBe(true);
      expect(mockFiles.has('file:///docs/TicketManager/.restore-journal.json')).toBe(true);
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
