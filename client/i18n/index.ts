import { en } from './en';
import { zhTW } from './zh-TW';
import { parseLocalDate } from '@/utils/dateParser';
import { DEFAULT_APP_LANGUAGE, type AppLanguage, type TranslationParams } from './types';

export * from './types';

export function translate(language: AppLanguage, key: string, params?: TranslationParams): string {
  const template = language === 'en'
    ? (en[key] ?? key)
    : language === 'zh-TW'
      ? (zhTW[key] ?? key)
      : key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

export function formatLocalizedDate(
  value: string | Date | null | undefined,
  language: AppLanguage = DEFAULT_APP_LANGUAGE,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' },
): string {
  if (!value) return '';
  const date = value instanceof Date
    ? value
    : /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? parseLocalDate(value)
      : new Date(value);
  if (!date || Number.isNaN(date.getTime())) return '';
  const locale = language === 'en' ? 'en-US' : language === 'zh-TW' ? 'zh-TW' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, options).format(date);
}

export function formatLocalizedNumber(value: number, language: AppLanguage = DEFAULT_APP_LANGUAGE): string {
  return new Intl.NumberFormat(language === 'en' ? 'en-US' : language === 'zh-TW' ? 'zh-TW' : 'zh-CN').format(value);
}
