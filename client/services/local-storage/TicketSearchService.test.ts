import type { LocalSettings, LocalTicket, TicketFieldDefinition, TicketIndex, TicketIndexItem } from './types';
import type { SearchTextEntry, SearchTextRepository, SearchTextRow } from './SqliteTicketIndexStore';
import { TicketSearchService } from './TicketSearchService';

// 只关心搜索对隐私会话的读取结果，避免真的加载加密与文件系统模块。
const mockPrivacyState = { unlocked: false };
jest.mock('@/services/security/PrivacySession', () => ({
  isPrivacySessionUnlocked: () => mockPrivacyState.unlocked,
}));

function indexItem(overrides: Partial<TicketIndexItem>): TicketIndexItem {
  return {
    id: 'ticket',
    title: '未命名票据',
    ticketDate: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    isCloudSynced: false,
    isPrivate: false,
    imageCount: 0,
    ...overrides,
  };
}

function ticket(id: string, overrides: Partial<LocalTicket> = {}): LocalTicket {
  return {
    id,
    title: id,
    isPrivate: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    images: [],
    tags: [],
    ...overrides,
  };
}

/** 内存仓库：按 ID 保存搜索文本，并记录每次 upsert 的入参。 */
class FakeSearchRepository implements SearchTextRepository {
  readonly rows = new Map<string, SearchTextRow>();
  readonly texts = new Map<string, string>();
  readonly upserts: SearchTextEntry[][] = [];

  async searchIds(keyword: string): Promise<string[]> {
    return [...this.texts.entries()]
      .filter(([, text]) => text.includes(keyword))
      .map(([id]) => id);
  }

  async getSearchRows(): Promise<Map<string, SearchTextRow>> {
    return new Map(this.rows);
  }

  async getSearchTexts(ids: readonly string[]): Promise<Map<string, string>> {
    const texts = new Map<string, string>();
    for (const id of ids) {
      const text = this.texts.get(id);
      if (text !== undefined) texts.set(id, text);
    }
    return texts;
  }

  async upsertSearchTexts(entries: readonly SearchTextEntry[]): Promise<void> {
    this.upserts.push(entries.map(entry => ({ ...entry })));
    for (const entry of entries) {
      this.rows.set(entry.id, { updatedAt: entry.updatedAt, definitionsHash: entry.definitionsHash });
      this.texts.set(entry.id, entry.text);
    }
  }

  async deleteSearchTexts(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      this.rows.delete(id);
      this.texts.delete(id);
    }
  }

  async clearSearchTexts(): Promise<void> {
    this.rows.clear();
    this.texts.clear();
  }
}

interface ServiceOptions {
  /** 不传表示完全不提供 getSearchStore。 */
  store?: FakeSearchRepository | null;
  definitions?: TicketFieldDefinition[];
}

function createServiceWithSpies(
  index: TicketIndex,
  tickets: Record<string, LocalTicket>,
  options: ServiceOptions = {},
) {
  const loadTicket = jest.fn(async (ticketId: string) => tickets[ticketId] ?? null);
  const service = new TicketSearchService({
    ensureInitialized: async () => undefined,
    getSettings: async () => ({ ticketFieldDefinitions: options.definitions ?? [] } as unknown as LocalSettings),
    getIndex: async () => index,
    loadTicket,
    ...(options.store === undefined ? {} : { getSearchStore: () => options.store ?? null }),
  });
  return { service, loadTicket };
}

function createService(
  index: TicketIndex,
  tickets: Record<string, LocalTicket>,
  store?: FakeSearchRepository,
) {
  return createServiceWithSpies(index, tickets, store === undefined ? {} : { store }).service;
}

describe('TicketSearchService relevance ordering', () => {
  it('orders exact title before prefix, contains, tag and full-text hits', async () => {
    const exact = indexItem({ id: 'exact', title: 'invoice', updatedAt: '2026-01-01T00:00:00.000Z' });
    const prefix = indexItem({ id: 'prefix', title: 'invoice 2026', updatedAt: '2026-03-01T00:00:00.000Z' });
    const contains = indexItem({ id: 'contains', title: 'my invoice', updatedAt: '2026-04-01T00:00:00.000Z' });
    const tag = indexItem({
      id: 'tag',
      title: '其它票据',
      tagRefs: [{ id: 'tag-1', name: 'invoice' }],
      updatedAt: '2026-05-01T00:00:00.000Z',
    });
    const fullText = indexItem({ id: 'full-text', title: '无关标题', updatedAt: '2026-06-01T00:00:00.000Z' });
    const service = createService(
      { tickets: [fullText, tag, contains, prefix, exact] },
      { 'full-text': ticket('full-text', { summary: '正文提到 invoice' }) },
    );

    const results = await service.search('invoice');
    expect(results.map(item => item.id)).toEqual(['exact', 'prefix', 'contains', 'tag', 'full-text']);
  });

  it('breaks relevance ties by updatedAt descending', async () => {
    const older = indexItem({ id: 'older', title: 'invoice', updatedAt: '2026-01-01T00:00:00.000Z' });
    const newer = indexItem({ id: 'newer', title: 'invoice', updatedAt: '2026-02-01T00:00:00.000Z' });
    const service = createService({ tickets: [older, newer] }, {});

    const results = await service.search('invoice');
    expect(results.map(item => item.id)).toEqual(['newer', 'older']);
  });
});

describe('TicketSearchService 搜索文本持久化', () => {
  it('新鲜行且未命中 SQL 预筛时不读取票据元数据', async () => {
    const repository = new FakeSearchRepository();
    const item = indexItem({ id: 'plain', title: '无关标题' });
    const tickets = { plain: ticket('plain', { summary: '正文没有关键词' }) };
    await createServiceWithSpies({ tickets: [item] }, tickets, { store: repository }).service.search('invoice');
    expect(repository.rows.size).toBe(1);

    const warm = createServiceWithSpies({ tickets: [item] }, tickets, { store: repository });
    const results = await warm.service.search('invoice');

    expect(results).toEqual([]);
    // 版本与哈希都匹配且没有命中预筛，因此一张票都不应该被读取。
    expect(warm.loadTicket).not.toHaveBeenCalled();
  });

  it('新鲜行命中时用持久化文本评分，排序与逐张读取一致', async () => {
    const repository = new FakeSearchRepository();
    const index: TicketIndex = {
      tickets: [
        indexItem({ id: 'title-hit', title: 'invoice', updatedAt: '2026-01-01T00:00:00.000Z' }),
        indexItem({ id: 'text-hit-old', title: '旧票', updatedAt: '2026-02-01T00:00:00.000Z' }),
        indexItem({ id: 'text-hit-new', title: '新票', updatedAt: '2026-03-01T00:00:00.000Z' }),
      ],
    };
    const tickets = {
      'text-hit-old': ticket('text-hit-old', { summary: '正文提到 invoice', updatedAt: '2026-02-01T00:00:00.000Z' }),
      'text-hit-new': ticket('text-hit-new', { notes: 'invoice 也在备注里', updatedAt: '2026-03-01T00:00:00.000Z' }),
    };
    await createServiceWithSpies(index, tickets, { store: repository }).service.search('invoice');
    expect(repository.rows.size).toBe(2);

    const warm = createServiceWithSpies(index, tickets, { store: repository });
    const warmResults = await warm.service.search('invoice');
    const cold = createServiceWithSpies(index, tickets);
    const coldResults = await cold.service.search('invoice');

    expect(warmResults.map(entry => entry.id)).toEqual(['title-hit', 'text-hit-new', 'text-hit-old']);
    expect(warmResults.map(entry => entry.id)).toEqual(coldResults.map(entry => entry.id));
    // 全文命中来自持久化文本，不再读取票据元数据。
    expect(warm.loadTicket).not.toHaveBeenCalled();
    expect(cold.loadTicket).toHaveBeenCalledTimes(2);
  });

  it('无行的公共票据读取一次元数据并写入搜索文本', async () => {
    const repository = new FakeSearchRepository();
    const item = indexItem({ id: 'fresh', title: '无关标题' });
    const { service, loadTicket } = createServiceWithSpies(
      { tickets: [item] },
      { fresh: ticket('fresh', { summary: '正文提到 invoice' }) },
      { store: repository },
    );

    const results = await service.search('invoice');

    expect(results.map(entry => entry.id)).toEqual(['fresh']);
    expect(loadTicket).toHaveBeenCalledTimes(1);
    expect(loadTicket).toHaveBeenCalledWith('fresh');
    expect(repository.upserts.flat().map(entry => entry.id)).toEqual(['fresh']);
    expect(repository.texts.get('fresh')).toContain('invoice');
  });

  it('updatedAt 变化视为失效并重新读取元数据', async () => {
    const repository = new FakeSearchRepository();
    const tickets = { stale: ticket('stale', { summary: '正文提到 invoice' }) };
    await createServiceWithSpies(
      { tickets: [indexItem({ id: 'stale', title: '无关标题', updatedAt: '2026-01-01T00:00:00.000Z' })] },
      tickets,
      { store: repository },
    ).service.search('invoice');

    const refreshed = createServiceWithSpies(
      { tickets: [indexItem({ id: 'stale', title: '无关标题', updatedAt: '2026-04-01T00:00:00.000Z' })] },
      tickets,
      { store: repository },
    );
    const results = await refreshed.service.search('invoice');

    expect(results.map(entry => entry.id)).toEqual(['stale']);
    expect(refreshed.loadTicket).toHaveBeenCalledTimes(1);
  });

  it('definitionsHash 变化视为失效并重新读取元数据', async () => {
    const repository = new FakeSearchRepository();
    const item = indexItem({ id: 'fields', title: '无关标题' });
    const tickets = { fields: ticket('fields', { summary: '正文提到 invoice' }) };
    const definition: TicketFieldDefinition = {
      id: 'field-1',
      name: '项目名称',
      type: 'text',
      enabled: true,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    await createServiceWithSpies({ tickets: [item] }, tickets, {
      store: repository,
      definitions: [definition],
    }).service.search('invoice');

    const renamed = createServiceWithSpies({ tickets: [item] }, tickets, {
      store: repository,
      definitions: [{ ...definition, name: '项目编号' }],
    });
    const results = await renamed.service.search('invoice');

    expect(results.map(entry => entry.id)).toEqual(['fields']);
    expect(renamed.loadTicket).toHaveBeenCalledTimes(1);
  });

  it('私密票据不写入搜索文本，锁定态不参与搜索', async () => {
    const repository = new FakeSearchRepository();
    const privateItem = indexItem({ id: 'secret', title: '私密票据', isPrivate: true });
    const tickets = { secret: ticket('secret', { isPrivate: true, summary: '正文提到 invoice' }) };

    mockPrivacyState.unlocked = true;
    try {
      const unlocked = createServiceWithSpies({ tickets: [privateItem] }, tickets, { store: repository });
      const results = await unlocked.service.search('invoice');

      expect(results.map(entry => entry.id)).toEqual(['secret']);
      expect(unlocked.loadTicket).toHaveBeenCalledTimes(1);
      // 私密正文永不落库，否则 SQL 预筛会泄露私密内容。
      expect(repository.upserts).toHaveLength(0);
      expect(repository.rows.size).toBe(0);
      expect(repository.texts.size).toBe(0);
    } finally {
      mockPrivacyState.unlocked = false;
    }

    const locked = createServiceWithSpies({ tickets: [privateItem] }, tickets, { store: repository });
    const lockedResults = await locked.service.search('invoice');
    expect(lockedResults).toEqual([]);
    expect(locked.loadTicket).not.toHaveBeenCalled();
  });

  it('不传 getSearchStore 时逐张读取且排序不变', async () => {
    const index: TicketIndex = {
      tickets: [
        indexItem({ id: 'title-hit', title: 'invoice', updatedAt: '2026-01-01T00:00:00.000Z' }),
        indexItem({ id: 'text-hit', title: '无关标题', updatedAt: '2026-02-01T00:00:00.000Z' }),
      ],
    };
    const withoutStore = createServiceWithSpies(index, {
      'text-hit': ticket('text-hit', { summary: '正文提到 invoice' }),
    });
    const results = await withoutStore.service.search('invoice');

    expect(results.map(entry => entry.id)).toEqual(['title-hit', 'text-hit']);
    expect(withoutStore.loadTicket).toHaveBeenCalledTimes(1);
  });
});
