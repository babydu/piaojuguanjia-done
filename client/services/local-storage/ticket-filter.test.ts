import { matchesTicketFilters } from './ticket-filter';

const item = {
  tagRefs: [{ id: 'tag-a', name: '餐饮' }, { id: 'tag-b', name: '差旅' }],
  collectionId: 'collection-1',
};

describe('matchesTicketFilters', () => {
  it('无筛选条件时全部通过', () => {
    expect(matchesTicketFilters(item, {})).toBe(true);
    expect(matchesTicketFilters(item, { tagId: null, collectionId: null })).toBe(true);
  });

  it('标签按稳定 ID 匹配，合集按 ID 匹配', () => {
    expect(matchesTicketFilters(item, { tagId: 'tag-a' })).toBe(true);
    expect(matchesTicketFilters(item, { tagId: 'missing' })).toBe(false);
    expect(matchesTicketFilters(item, { collectionId: 'collection-1' })).toBe(true);
    expect(matchesTicketFilters(item, { collectionId: 'collection-2' })).toBe(false);
  });

  it('两个条件同时生效；缺失标签引用不会误通过', () => {
    expect(matchesTicketFilters(item, { tagId: 'tag-b', collectionId: 'collection-1' })).toBe(true);
    expect(matchesTicketFilters(item, { tagId: 'tag-a', collectionId: 'collection-2' })).toBe(false);
    expect(matchesTicketFilters({ tagRefs: undefined, collectionId: undefined }, { tagId: 'tag-a' })).toBe(false);
  });
});
