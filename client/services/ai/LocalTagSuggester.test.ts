import { MAX_SUGGESTED_TAGS, suggestTagsFromText } from './LocalTagSuggester';

describe('suggestTagsFromText', () => {
  it('matches Chinese tags contained in the text', () => {
    const result = suggestTagsFromText('上海博物馆\n门票', ['博物馆', '门票', '餐饮']);
    expect(result).toEqual(['博物馆', '门票']);
  });

  it('matches ASCII tags on word boundaries only', () => {
    const result = suggestTagsFromText('coffee shop receipt', ['coffee', 'food', 'shop']);
    expect(result).toEqual(['coffee', 'shop']);
  });

  it('does not match ASCII tags as substrings of longer words', () => {
    const result = suggestTagsFromText('we bought seafood', ['food', 'sea']);
    expect(result).toEqual([]);
  });

  it('excludes tags already selected by the user', () => {
    const result = suggestTagsFromText('餐饮消费 300 元', ['餐饮', '消费', '出行'], ['消费']);
    expect(result).toEqual(['餐饮']);
  });

  it('prefers longer matching tags and returns a stable order', () => {
    const result = suggestTagsFromText('高铁票 车票', ['票', '车票', '高铁票', '出行'], [], 3);
    expect(result).toEqual(['高铁票', '车票']);
  });

  it('skips single-character tags', () => {
    const result = suggestTagsFromText('餐饮消费', ['餐', '餐饮']);
    expect(result).toEqual(['餐饮']);
  });

  it('respects the limit and caps at MAX_SUGGESTED_TAGS', () => {
    const tags = Array.from({ length: 10 }, (_, index) => `tag${index + 1}`);
    const text = tags.join(' ');
    const result = suggestTagsFromText(text, tags);
    expect(result.length).toBe(MAX_SUGGESTED_TAGS);
    expect(result[0]).toBe('tag10');
    expect(suggestTagsFromText(text, tags, [], 2)).toEqual(['tag10', 'tag1']);
  });

  it('returns an empty array for empty text or empty tag library', () => {
    expect(suggestTagsFromText('', ['餐饮'])).toEqual([]);
    expect(suggestTagsFromText('餐饮', [])).toEqual([]);
    expect(suggestTagsFromText('', [])).toEqual([]);
  });

  it('deduplicates repeated tag names', () => {
    const result = suggestTagsFromText('门票门票', ['门票', '门票']);
    expect(result).toEqual(['门票']);
  });
});
