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
    for (const f of mockFiles.keys()) if (f.startsWith(prefix)) children.add(mockNameOf(f));
    for (const d of mockDirs) if (d.startsWith(prefix)) children.add(mockNameOf(d));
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
  });

  it(
    '全新安装：AuthContext -> home -> settings -> profile -> 保存票据 全链路完成',
    async () => {
      const { UnifiedStorageService } = await freshModules();
      const storage = new UnifiedStorageService();

      // AuthContext.loadStoredUser
      const settings = await storage.getSettings();
      expect(settings.storageMode).toBe('local-only');
      await storage.setCurrentUser('guest');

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
      // 对齐 AuthContext.loadStoredUser 真实顺序：先 getSettings 再 setCurrentUser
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
});
