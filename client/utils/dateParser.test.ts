import { parseDate, parseLocalDate, ticketDateTimestamp } from './dateParser';

describe('dateParser', () => {
  it('拒绝会滚动到下一月的非法日期', () => {
    expect(parseDate('2026-02-29')).toBeNull();
    expect(parseDate('2026-02-31')).toBeNull();
    expect(parseDate('2024-02-29')).toBe('2024-02-29');
  });

  it('按本地年月日构造日期，避免 UTC 解析偏移', () => {
    const date = parseLocalDate('2026-03-01');

    expect(date).not.toBeNull();
    expect(date?.getFullYear()).toBe(2026);
    expect(date?.getMonth()).toBe(2);
    expect(date?.getDate()).toBe(1);
  });

  it('无效日期不产生可排序时间戳', () => {
    expect(ticketDateTimestamp('not-a-date')).toBeNull();
    expect(ticketDateTimestamp('2026-13-01')).toBeNull();
  });
});
