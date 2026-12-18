const localTicket = {
  id: 'ticket-1',
  title: '本地票据',
  isPrivate: false,
  isCloudSynced: false,
  images: [],
  tags: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }), { virtual: true });
jest.mock('@react-native-async-storage/async-storage', () => ({}), { virtual: true });
jest.mock('expo-file-system/legacy', () => ({ EncodingType: { Base64: 'base64' } }), { virtual: true });
jest.mock('@/services/backup/WebDavBackupService', () => ({ validateWebDavConfig: jest.fn((value: unknown) => value) }), { virtual: true });
jest.mock('@/services/ai/UserAiService', () => ({
  validateUserLlmConfig: jest.fn((value: unknown) => value),
}), { virtual: true });
jest.mock('@/services/security/PrivateStorageCryptoService', () => ({
  cleanupLegacyPrivateTemporaryFiles: jest.fn(async () => undefined),
}));
jest.mock('./LocalTicketService', () => ({
  localTicketService: {
    initialize: jest.fn(),
    getBaseDir: jest.fn(() => 'file:///documents/TicketManager'),
    updateSettings: jest.fn(),
    cleanExpiredTrash: jest.fn(),
    getSettings: jest.fn(),
    setOwnerId: jest.fn(async () => undefined),
    getOwnerId: jest.fn(() => 'guest'),
    getStorageStats: jest.fn(async () => ({ ticketCount: 0, totalImages: 0, estimatedSize: 0 })),
    getTickets: jest.fn(),
    getTicket: jest.fn(),
    createTicket: jest.fn(),
    updateTicket: jest.fn(),
    deleteTicket: jest.fn(),
    getCollections: jest.fn(),
    createCollection: jest.fn(),
    updateCollection: jest.fn(),
    deleteCollection: jest.fn(),
    getTags: jest.fn(),
    searchTickets: jest.fn(),
  },
}));

import { UnifiedStorageService } from './UnifiedStorageService';

const mockLocalTicketService = jest.requireMock('./LocalTicketService').localTicketService;
const mockValidateWebDavConfig = jest.requireMock('@/services/backup/WebDavBackupService').validateWebDavConfig;
const mockValidateUserLlmConfig = jest.requireMock('@/services/ai/UserAiService').validateUserLlmConfig;

describe('UnifiedStorageService 本地优先入口', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLocalTicketService.cleanExpiredTrash.mockResolvedValue(undefined);
    mockLocalTicketService.updateSettings.mockResolvedValue(undefined);
    mockLocalTicketService.getSettings.mockResolvedValue({
      storageMode: 'local-only',
      cloudBackup: false,
      allowPrivateCloudStorage: false,
    });
    mockLocalTicketService.getTickets.mockResolvedValue([localTicket]);
    mockLocalTicketService.getTicket.mockResolvedValue(localTicket);
    mockLocalTicketService.createTicket.mockResolvedValue(localTicket);
    mockLocalTicketService.updateTicket.mockResolvedValue(localTicket);
    mockLocalTicketService.deleteTicket.mockResolvedValue(true);
    mockLocalTicketService.getCollections.mockResolvedValue([]);
    mockLocalTicketService.createCollection.mockResolvedValue({ id: 'collection-1', name: '本地合集' });
    mockLocalTicketService.updateCollection.mockResolvedValue(true);
    mockLocalTicketService.deleteCollection.mockResolvedValue(true);
    mockLocalTicketService.getTags.mockResolvedValue([]);
    mockLocalTicketService.searchTickets.mockResolvedValue([localTicket]);
    global.fetch = jest.fn();
  });

  it('使用本地服务完成公开入口且不发起网络请求', async () => {
    const service = new UnifiedStorageService();

    await service.createTicket({ title: '本地票据' }, []);
    await service.getTickets();
    await service.getTicket('ticket-1');
    await service.updateTicket('ticket-1', { title: '更新后的票据' });
    await service.deleteTicket('ticket-1');
    await service.getCollections();
    await service.createCollection('本地合集');
    await service.updateCollection('collection-1', '更新后的合集');
    await service.deleteCollection('collection-1');
    await service.getTags();
    await service.searchTickets('票据');

    expect(global.fetch).not.toHaveBeenCalled();
    expect(mockLocalTicketService.createTicket).toHaveBeenCalledWith({ title: '本地票据' }, []);
    expect(mockLocalTicketService.getTickets).toHaveBeenCalled();
    expect(mockLocalTicketService.getCollections).toHaveBeenCalled();
    expect(mockLocalTicketService.getTags).toHaveBeenCalled();
    expect(mockLocalTicketService.searchTickets).toHaveBeenCalledWith('票据');
  });

  it('创建和更新时原样传递金额、币种和自定义字段', async () => {
    const service = new UnifiedStorageService();
    const input = {
      title: '结构化票据',
      amount: '88.50',
      currency: 'CNY',
      customFields: { merchant: '测试商户' },
    };

    await service.createTicket(input, ['file:///image.jpg']);
    await service.updateTicket('ticket-1', input);

    expect(mockLocalTicketService.createTicket).toHaveBeenCalledWith(input, ['file:///image.jpg']);
    expect(mockLocalTicketService.updateTicket).toHaveBeenCalledWith('ticket-1', input);
  });

  it('存储统计等待用户切换完成后才读取新 owner', async () => {
    const service = new UnifiedStorageService();
    await service.initialize();
    mockLocalTicketService.getOwnerId.mockReturnValue('user-a');

    const switching = service.setCurrentUser('user-a');
    await service.getStorageStats();
    await switching;

    expect(mockLocalTicketService.setOwnerId).toHaveBeenCalledWith('user-a');
    expect(mockLocalTicketService.setOwnerId.mock.invocationCallOrder[0])
      .toBeLessThan(mockLocalTicketService.getStorageStats.mock.invocationCallOrder[0]);
  });

  it('保存 LLM 配置时跳过未启用 WebDAV 的空白草稿校验', async () => {
    const service = new UnifiedStorageService();

    await service.updateSettings({
      webdav: {
        enabled: false,
        serverUrl: '',
        username: '',
        remotePath: '/ticketkeeper',
        autoBackupOnLaunch: true,
        autoBackupMinimumHours: 24,
      },
      llm: {
        enabled: true,
        baseUrl: 'https://llm.example.test/v1',
        model: 'test-model',
        timeoutMs: 40_000,
      },
    });

    expect(mockValidateWebDavConfig).not.toHaveBeenCalled();
    expect(mockValidateUserLlmConfig).toHaveBeenCalledTimes(1);
    expect(mockLocalTicketService.updateSettings).toHaveBeenCalledTimes(1);
  });
});
