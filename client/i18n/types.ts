export type AppLanguage = 'zh-CN' | 'zh-TW' | 'en';

export const LANGUAGE_STORAGE_KEY = '@ticket_manager_language';
export const DEFAULT_APP_LANGUAGE: AppLanguage = 'zh-CN';

export type TranslationParams = Record<string, string | number>;

export function isAppLanguage(value: unknown): value is AppLanguage {
  return value === 'zh-CN' || value === 'zh-TW' || value === 'en';
}
