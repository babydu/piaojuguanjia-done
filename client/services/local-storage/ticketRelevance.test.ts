import { scoreTicketRelevance } from './ticketRelevance';

describe('scoreTicketRelevance', () => {
  const base = { keyword: 'invoice', tagNames: [] as string[] };

  it('ranks exact, prefix and contains title matches in order', () => {
    const exact = scoreTicketRelevance({ ...base, title: 'invoice' });
    const prefix = scoreTicketRelevance({ ...base, title: 'invoice 2026' });
    const contains = scoreTicketRelevance({ ...base, title: 'my invoice' });
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(contains);
    expect(contains).toBeGreaterThan(0);
  });

  it('scores tags and collections below title matches', () => {
    const title = scoreTicketRelevance({ ...base, title: 'invoice' });
    const tag = scoreTicketRelevance({ ...base, title: 'other', tagNames: ['invoice'] });
    const collection = scoreTicketRelevance({
      ...base,
      title: 'other',
      collectionName: 'invoice 归档',
    });
    expect(tag).toBeGreaterThan(0);
    expect(tag).toBeLessThan(title);
    expect(collection).toBeGreaterThan(0);
    expect(collection).toBeLessThan(tag);
  });

  it('gives full-text matches the lowest positive score', () => {
    const content = scoreTicketRelevance({
      ...base,
      title: 'other',
      haystack: '备注里提到 invoice',
    });
    const tag = scoreTicketRelevance({ ...base, title: 'other', tagNames: ['invoice'] });
    expect(content).toBeGreaterThan(0);
    expect(content).toBeLessThan(tag);
  });

  it('is case-insensitive and ignores blank keywords', () => {
    expect(scoreTicketRelevance({ keyword: 'INVOICE', title: 'Invoice', tagNames: [] })).toBeGreaterThan(0);
    expect(scoreTicketRelevance({ keyword: '   ', title: 'Invoice', tagNames: [] })).toBe(0);
  });

  it('rewards repeated title occurrences', () => {
    const once = scoreTicketRelevance({ ...base, title: 'my invoice' });
    const twice = scoreTicketRelevance({ ...base, title: 'my invoice invoice' });
    expect(twice).toBeGreaterThan(once);
  });
});
