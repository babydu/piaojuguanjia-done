import { SqliteTicketIndexStore, type SearchTextEntry } from './SqliteTicketIndexStore';
import type { TicketIndex, TicketIndexItem } from './types';

jest.mock('expo-sqlite');

const { mockSqliteControls, openDatabaseAsync } = jest.requireMock('expo-sqlite') as typeof import('../../__mocks__/expo-sqlite');

const createItem = (id: string, overrides: Partial<TicketIndexItem> = {}): TicketIndexItem => ({
  id,
  title: `票据 ${id}`,
  ticketDate: '2026-11-27',
  createdAt: '2026-11-27T00:00:00.000Z',
  updatedAt: '2026-11-27T00:00:00.000Z',
  isCloudSynced: false,
  isPrivate: false,
  imageCount: 1,
  ...overrides,
});

const createIndex = (tickets: TicketIndexItem[]): TicketIndex => ({
  tickets,
  lastUpdated: '2026-11-27T00:00:00.000Z',
  version: 1,
});

const createSearchEntry = (
  id: string,
  text: string,
  overrides: Partial<SearchTextEntry> = {},
): SearchTextEntry => ({
  id,
  updatedAt: '2026-11-27T00:00:00.000Z',
  definitionsHash: 'hash-1',
  text,
  ...overrides,
});

describe('SqliteTicketIndexStore', () => {
  beforeEach(() => {
    mockSqliteControls.reset();
  });

  it('批量替换后按原顺序读回，并保留索引元数据', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    const tickets = Array.from({ length: 205 }, (_, index) => createItem(`ticket-${index}`));

    await store.replaceAll(createIndex(tickets));
    const restored = await store.getAll();

    expect(restored.tickets.map(item => item.id)).toEqual(tickets.map(item => item.id));
    expect(restored.lastUpdated).toBe('2026-11-27T00:00:00.000Z');
    expect(restored.version).toBe(1);
    await store.close();
  });

  it('冻结调用时快照，并在存储边界强制私密占位', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    const publicItem = createItem('public');
    const privateItem = createItem('private', {
      title: '不能落库的私密标题',
      ticketDate: '2026-01-01',
      thumbnailPath: 'images/private.jpg',
      imageCount: 4,
      isPrivate: true,
      metadataPending: false,
    });
    const pending = store.replaceAll(createIndex([publicItem, privateItem]));
    publicItem.title = '调用后修改的标题';

    await pending;
    const restored = await store.getAll();

    expect(restored.tickets[0].title).toBe('票据 public');
    expect(restored.tickets[1]).toMatchObject({
      id: 'private',
      title: '私密票据',
      ticketDate: null,
      imageCount: 0,
      isPrivate: true,
      metadataPending: true,
    });
    expect(restored.tickets[1].thumbnailPath).toBeUndefined();
    expect(JSON.stringify(restored)).not.toContain('不能落库的私密标题');
    await store.close();
  });

  it('schema 初始化失败时关闭连接，后续重试可以重新打开', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    mockSqliteControls.failNextSchema();

    await expect(store.replaceAll(createIndex([createItem('first')]))).rejects.toThrow('simulated SQLite schema failure');
    await store.replaceAll(createIndex([createItem('second')]));

    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['second']);
    await store.close();
  });

  it('事务写入失败时保留上一份完整索引，后续重试可成功', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.replaceAll(createIndex([createItem('old')]));
    mockSqliteControls.failNextInsert();

    await expect(store.replaceAll(createIndex([createItem('new')]))).rejects.toThrow('simulated SQLite insert failure');
    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['old']);

    await store.replaceAll(createIndex([createItem('new')]));
    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['new']);
    await store.close();
  });

  it('差分更新顺序并删除消失项，不依赖全表清空', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    const a = createItem('a');
    const b = createItem('b');
    await store.replaceAll(createIndex([a, b]));

    await store.replaceAll(createIndex([b, a]));
    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['b', 'a']);

    await store.replaceAll(createIndex([a]));
    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['a']);
    await store.close();
  });

  it('串行执行连续替换，最终状态与最后一次快照一致', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');

    await Promise.all([
      store.replaceAll(createIndex([createItem('first')])),
      store.replaceAll(createIndex([createItem('second')])),
      store.replaceAll(createIndex([createItem('third')])),
    ]);

    expect((await store.getAll()).tickets.map(item => item.id)).toEqual(['third']);
    await store.close();
  });
});

describe('SqliteTicketIndexStore 搜索文本', () => {
  beforeEach(() => {
    mockSqliteControls.reset();
  });

  it('写入搜索文本后可按关键词查到票据 ID 并读回正文', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([
      createSearchEntry('a', '正文提到了 invoice 与发票号'),
      createSearchEntry('b', '与关键词无关的正文'),
    ]);

    expect(await store.searchIds('invoice')).toEqual(['a']);
    expect(await store.searchIds('nothing')).toEqual([]);
    expect(await store.getSearchTexts(['a', 'b'])).toEqual(new Map([
      ['a', '正文提到了 invoice 与发票号'],
      ['b', '与关键词无关的正文'],
    ]));
    await store.close();
  });

  it('搜索文本匹配对 ASCII 大小写不敏感', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([createSearchEntry('a', 'Receipt Invoice Total')]);

    expect(await store.searchIds('invoice')).toEqual(['a']);
    expect(await store.searchIds('INVOICE')).toEqual(['a']);
    await store.close();
  });

  it('% 与 _ 和反斜杠都按字面量转义，不作为通配符', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([
      createSearchEntry('percent', '折扣 100% 完成'),
      createSearchEntry('percent-other', '折扣 100元 完成'),
      createSearchEntry('underscore', '编号 a_b 已归档'),
      createSearchEntry('underscore-other', '编号 axb 已归档'),
      createSearchEntry('backslash', '路径 c:\\temp 下'),
      createSearchEntry('backslash-other', '路径 cxtemp 下'),
    ]);

    expect(await store.searchIds('100%')).toEqual(['percent']);
    expect(await store.searchIds('a_b')).toEqual(['underscore']);
    expect(await store.searchIds('c:\\temp')).toEqual(['backslash']);
    await store.close();
  });

  it('getSearchRows 返回每条票据的 updatedAt 与字段定义哈希', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([
      createSearchEntry('a', '正文', { updatedAt: '2026-11-27T00:00:00.000Z', definitionsHash: 'hash-a' }),
      createSearchEntry('b', '正文', { updatedAt: '2026-11-28T00:00:00.000Z', definitionsHash: 'hash-b' }),
    ]);

    expect(await store.getSearchRows()).toEqual(new Map([
      ['a', { updatedAt: '2026-11-27T00:00:00.000Z', definitionsHash: 'hash-a' }],
      ['b', { updatedAt: '2026-11-28T00:00:00.000Z', definitionsHash: 'hash-b' }],
    ]));
    await store.close();
  });

  it('重复写入同一条搜索文本时覆盖旧版本', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([
      createSearchEntry('a', '旧正文提到 legacy', { updatedAt: '2026-11-27T00:00:00.000Z' }),
    ]);
    await store.upsertSearchTexts([
      createSearchEntry('a', '新正文提到 invoice', { updatedAt: '2026-12-01T00:00:00.000Z' }),
    ]);

    expect(await store.searchIds('legacy')).toEqual([]);
    expect(await store.searchIds('invoice')).toEqual(['a']);
    expect((await store.getSearchRows()).get('a')).toEqual({
      updatedAt: '2026-12-01T00:00:00.000Z',
      definitionsHash: 'hash-1',
    });
    expect((await store.getSearchTexts(['a'])).get('a')).toBe('新正文提到 invoice');
    await store.close();
  });

  it('replaceAll 删除消失票据时同步删除其搜索文本', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.replaceAll(createIndex([createItem('a'), createItem('b')]));
    await store.upsertSearchTexts([
      createSearchEntry('a', '保留的 invoice 正文'),
      createSearchEntry('b', '已删除的 invoice 正文'),
    ]);

    await store.replaceAll(createIndex([createItem('a')]));

    expect(await store.searchIds('invoice')).toEqual(['a']);
    expect([...(await store.getSearchRows()).keys()]).toEqual(['a']);
    await store.close();
  });

  it('deleteSearchTexts 与 clearSearchTexts 都能清除搜索文本', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.upsertSearchTexts([
      createSearchEntry('a', 'invoice 一'),
      createSearchEntry('b', 'invoice 二'),
    ]);

    await store.deleteSearchTexts(['a']);
    expect(await store.searchIds('invoice')).toEqual(['b']);

    await store.clearSearchTexts();
    expect(await store.searchIds('invoice')).toEqual([]);
    expect((await store.getSearchRows()).size).toBe(0);
    await store.close();
  });

  it('新库初始化时写入结构版本号', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.replaceAll(createIndex([createItem('a')]));
    const database = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    const rows = await database.getAllAsync<{ user_version: number }>('PRAGMA user_version');

    expect(rows[0]?.user_version).toBe(2);
    await store.close();
  });

  it('无版本号的旧库升级后保留原有数据并补写版本号', async () => {
    const legacy = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    await legacy.runAsync('INSERT INTO ticket_index (id, position, payload) VALUES (?, ?, ?)', [
      'legacy',
      0,
      JSON.stringify(createItem('legacy')),
    ]);

    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    const restored = await store.getAll();
    const database = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    const rows = await database.getAllAsync<{ user_version: number }>('PRAGMA user_version');

    expect(restored.tickets.map(item => item.id)).toEqual(['legacy']);
    expect(rows[0]?.user_version).toBe(2);
    await store.close();
  });

  it('结构版本高于当前版本时丢弃影子库并重建', async () => {
    const newer = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    await newer.runAsync('INSERT INTO ticket_index (id, position, payload) VALUES (?, ?, ?)', [
      'ghost',
      0,
      JSON.stringify(createItem('ghost')),
    ]);
    await newer.runAsync('PRAGMA user_version = 99');

    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    const restored = await store.getAll();
    const database = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    const rows = await database.getAllAsync<{ user_version: number }>('PRAGMA user_version');

    expect(restored.tickets).toEqual([]);
    expect(rows[0]?.user_version).toBe(2);
    await store.close();
  });

  it('rebuildSchema 清空影子索引与搜索文本并保持结构版本', async () => {
    const store = new SqliteTicketIndexStore('file:///docs/TicketManager');
    await store.replaceAll(createIndex([createItem('a')]));
    await store.upsertSearchTexts([createSearchEntry('a', 'invoice 一')]);

    await store.rebuildSchema();
    const database = await openDatabaseAsync('ticket-index.sqlite', undefined, 'file:///docs/TicketManager');
    const rows = await database.getAllAsync<{ user_version: number }>('PRAGMA user_version');

    expect((await store.getAll()).tickets).toEqual([]);
    expect(await store.getSearchRows()).toEqual(new Map());
    expect(rows[0]?.user_version).toBe(2);
    await store.close();
  });
});
