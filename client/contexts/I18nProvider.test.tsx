import React from 'react';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { I18nProvider, useI18n } from './I18nProvider';
import { LANGUAGE_STORAGE_KEY } from '@/i18n';

jest.unmock('@/contexts/I18nProvider');
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(),
  setItem: jest.fn(),
}));

const storage = jest.requireMock('@react-native-async-storage/async-storage') as {
  getItem: jest.Mock;
  setItem: jest.Mock;
};

describe('I18nProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    storage.getItem.mockResolvedValue(null);
    storage.setItem.mockResolvedValue(undefined);
  });

  it('hydration 延迟 resolve 时用户先切换的语言不会被旧读取覆盖', async () => {
    let resolveSaved!: (value: string) => void;
    storage.getItem.mockReturnValue(new Promise<string>(resolve => { resolveSaved = resolve; }));
    let value!: ReturnType<typeof useI18n>;
    function Probe() {
      const context = useI18n();
      React.useEffect(() => { value = context; }, [context]);
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<I18nProvider><Probe /></I18nProvider>);
    });

    await act(async () => { await value.setLanguage('en'); });
    expect(value.language).toBe('en');
    await act(async () => { resolveSaved('zh-TW'); });
    expect(value.language).toBe('en');
    expect(value.t('设置')).toBe('Settings');
    expect(storage.setItem).toHaveBeenCalledWith(LANGUAGE_STORAGE_KEY, 'en');
    await act(async () => { await tree.unmount(); });
  });

  it('加载已保存语言并即时切换三种语言', async () => {
    storage.getItem.mockResolvedValue('en');
    let value!: ReturnType<typeof useI18n>;
    function Probe() {
      const context = useI18n();
      React.useEffect(() => { value = context; }, [context]);
      return null;
    }
    let tree!: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<I18nProvider><Probe /></I18nProvider>);
    });
    expect(value.language).toBe('en');
    expect(value.t('设置')).toBe('Settings');

    await act(async () => { await value.setLanguage('zh-TW'); });
    expect(value.language).toBe('zh-TW');
    expect(value.t('设置')).toBe('設定');
    expect(storage.setItem).toHaveBeenCalledWith(LANGUAGE_STORAGE_KEY, 'zh-TW');

    await act(async () => { await value.setLanguage('zh-CN'); });
    expect(value.t('设置')).toBe('设置');
    await act(async () => tree.unmount());
  });
});
