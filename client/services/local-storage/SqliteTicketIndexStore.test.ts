import { SqliteTicketIndexStore } from './SqliteTicketIndexStore';
import type { TicketIndex, TicketIndexItem } from './types';

jest.mock('expo-sqlite');

const { mockSqliteControls } = jest.requireMock('expo-sqlite') as typeof import('../../__mocks__/expo-sqlite');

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
