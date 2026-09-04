import { normalizeTagNames } from './tag-utils';

describe('normalizeTagNames', () => {
  it('removes blank values and trims duplicate tag names', () => {
    expect(normalizeTagNames(['  交通  ', '', '交通', '   ', '住宿'])).toEqual(['交通', '住宿']);
  });

  it('returns an empty collection when tags are absent', () => {
    expect(normalizeTagNames(undefined)).toEqual([]);
  });
});
