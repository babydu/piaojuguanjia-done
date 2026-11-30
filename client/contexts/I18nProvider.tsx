import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  DEFAULT_APP_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  formatLocalizedDate,
  formatLocalizedNumber,
  isAppLanguage,
  translate,
  type AppLanguage,
  type TranslationParams,
} from '@/i18n';

interface I18nContextValue {
  language: AppLanguage;
  setLanguage: (language: AppLanguage) => Promise<void>;
  t: (key: string, params?: TranslationParams) => string;
  formatDate: (value: string | Date | null | undefined, options?: Intl.DateTimeFormatOptions) => string;
  formatNumber: (value: number) => string;
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<AppLanguage>(DEFAULT_APP_LANGUAGE);
  const languageSelectionVersion = useRef(0);

  useEffect(() => {
    let mounted = true;
    void AsyncStorage.getItem(LANGUAGE_STORAGE_KEY).then(saved => {
      // 显式选择优先于迟到的 hydration；版本变化后旧读取不得覆盖新状态。
      if (mounted && languageSelectionVersion.current === 0 && isAppLanguage(saved)) {
        setLanguageState(saved);
      }
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  const setLanguage = useCallback(async (next: AppLanguage) => {
    languageSelectionVersion.current += 1;
    setLanguageState(next);
    await AsyncStorage.setItem(LANGUAGE_STORAGE_KEY, next);
  }, []);

  const value = useMemo<I18nContextValue>(() => ({
    language,
    setLanguage,
    t: (key, params) => translate(language, key, params),
    formatDate: (date, options) => formatLocalizedDate(date, language, options),
    formatNumber: number => formatLocalizedNumber(number, language),
  }), [language, setLanguage]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used within an I18nProvider');
  return context;
}
