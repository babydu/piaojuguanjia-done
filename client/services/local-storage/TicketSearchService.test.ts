import type { LocalSettings, LocalTicket, TicketIndex, TicketIndexItem } from './types';
import { TicketSearchService } from './TicketSearchService';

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

function createService(index: TicketIndex, tickets: Record<string, LocalTicket>) {
  return new TicketSearchService({
    ensureInitialized: async () => undefined,
    getSettings: async () => ({ ticketFieldDefinitions: [] } as unknown as LocalSettings),
    getIndex: async () => index,
    loadTicket: async ticketId => tickets[ticketId] ?? null,
  });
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
