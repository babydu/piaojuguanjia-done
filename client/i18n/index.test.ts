import {
  formatLocalizedDate,
  formatLocalizedNumber,
  isAppLanguage,
  translate,
} from './index';

describe('i18n', () => {
  it('同一包内支持简体中文、繁体中文和 English', () => {
    expect(translate('zh-CN', '设置')).toBe('设置');
    expect(translate('zh-TW', '设置')).toBe('設定');
    expect(translate('en', '设置')).toBe('Settings');
    expect(isAppLanguage('zh-CN')).toBe(true);
    expect(isAppLanguage('zh-TW')).toBe(true);
    expect(isAppLanguage('en')).toBe(true);
    expect(isAppLanguage('fr')).toBe(false);
  });

  it('按语言插值票数、名称和日期', () => {
    expect(translate('en', '已选择 {count} 项', { count: 3 })).toBe('3 selected');
    expect(translate('zh-TW', '已选择 {count} 项', { count: 3 })).toBe('已選擇 3 項');
    expect(translate('en', '已选择 {count} 项', { count: 3 })).not.toContain('{count}');
  });

  it('日期和数字使用当前语言格式，用户内容保持原样', () => {
    const date = new Date(2026, 0, 2);
    expect(formatLocalizedDate(date, 'en', { year: 'numeric', month: 'short', day: 'numeric' })).toBe('Jan 2, 2026');
    expect(formatLocalizedNumber(12345, 'en')).toBe('12,345');
    expect(translate('en', '用户自定义票据标题')).toBe('用户自定义票据标题');
  });

  it('日期-only 字符串按本地日期解析，负时区不会提前一天', () => {
    const previousTimeZone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(formatLocalizedDate('2026-01-02', 'en', {
        year: 'numeric', month: 'short', day: 'numeric',
      })).toBe('Jan 2, 2026');
    } finally {
      if (previousTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimeZone;
    }
  });
});
