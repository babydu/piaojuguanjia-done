import { normalizeMoneyInput } from '@/services/ticket-fields/ticketFields';
import {
  buildTicketSearchHaystack,
  createPrivateIndexPlaceholder,
  createTicketIndexItem,
  resolveTicketMoneyForUpdate,
} from './ticketIndexMapping';
import type { LocalTicket } from './types';

const ticket = (overrides: Partial<LocalTicket> = {}): LocalTicket => ({
  id: 'ticket-1',
  title: '标题',
  isPrivate: false,
  isCloudSynced: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  images: [],
  tags: [],
  ...overrides,
});

describe('ticketIndexMapping', () => {
  it('私密索引占位不包含金额、币种或其他元数据', () => {
    const item = createTicketIndexItem(ticket({
      isPrivate: true,
      title: '私密标题',
      amount: '12.00',
      currency: 'USD',
      collectionId: 'collection-1',
      tagRefs: [{ id: 'tag-1', name: '私密标签' }],
      images: [{ id: 'image-1', fileName: 'secret.jpg', localPath: 'images/secret.jpg' }],
    }));

    expect(item).toEqual(createPrivateIndexPlaceholder('ticket-1'));
    expect(item).not.toHaveProperty('amount');
    expect(item).not.toHaveProperty('currency');
    expect(JSON.stringify(item)).not.toContain('12.00');
    expect(JSON.stringify(item)).not.toContain('USD');
  });

  it('解锁后的内存索引和公开索引可以包含金额', () => {
    const privateTicket = ticket({ isPrivate: true, amount: '12.00', currency: 'USD' });
    expect(createTicketIndexItem(privateTicket, true)).toMatchObject({
      amount: '12.00',
      currency: 'USD',
    });
    expect(createTicketIndexItem(ticket({ amount: '8.50', currency: 'CNY' }))).toMatchObject({
      amount: '8.50',
      currency: 'CNY',
    });
  });

  it.each([
    ['currency-only', { currency: 'USD' }, { amount: '12.00', currency: 'CNY' }, { amount: '12.00', currency: 'USD' }],
    ['amount-only', { amount: 20 }, { amount: '12.00', currency: 'USD' }, { amount: '20.00', currency: 'USD' }],
    ['clear amount', { amount: null }, { amount: '12.00', currency: 'USD' }, {}],
    ['no money input', { title: '新标题' }, { amount: '12.00', currency: 'USD' }, { amount: '12.00', currency: 'USD' }],
  ])('更新金额：%s', (_name, data, existing, expected) => {
    expect(resolveTicketMoneyForUpdate(existing, data, normalizeMoneyInput)).toEqual(expected);
  });

  it('搜索文本包含金额、币种、字段名和字段值并统一小写', () => {
    const haystack = buildTicketSearchHaystack(ticket({
      summary: 'Summary',
      amount: '12.00',
      currency: 'USD',
      customFields: { 'field-1': 'Serial-ABC' },
    }), [{
      id: 'field-1',
      name: '序列号',
      type: 'text',
      enabled: true,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }]);

    expect(haystack).toContain('12.00');
    expect(haystack).toContain('usd');
    expect(haystack).toContain('序列号');
    expect(haystack).toContain('serial-abc');
    expect(haystack).toBe(haystack.toLowerCase());
  });
});
