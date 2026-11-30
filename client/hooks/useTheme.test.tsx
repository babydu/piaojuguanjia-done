import React from 'react';
import { Text } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ThemeProvider, useTheme } from './useTheme';

let mockSystemScheme: 'light' | 'dark' = 'dark';
let mockThemeActions: { setThemeMode: (mode: 'light' | 'dark' | 'system') => Promise<void> } | null = null;
jest.mock('./useColorScheme', () => ({ useColorScheme: () => mockSystemScheme }));

const getItem = AsyncStorage.getItem as jest.Mock;

function Probe() {
  const { themeMode, isDark, accentColor, theme, setThemeMode } = useTheme();
  React.useEffect(() => {
    mockThemeActions = { setThemeMode };
  }, [setThemeMode]);
  return <Text>{`${themeMode}:${isDark}:${accentColor}:${theme.backgroundRoot}`}</Text>;
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSystemScheme = 'dark';
  });

  it('持久主题水合前默认跟随系统，避免先闪浅色', async () => {
    let resolveStorage!: (value: string | null) => void;
    getItem.mockImplementation((key: string) => key.endsWith('_mode')
      ? new Promise(resolve => { resolveStorage = resolve; })
      : Promise.resolve(null));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<ThemeProvider><Probe /></ThemeProvider>); });
    expect(tree.root.findByType(Text).props.children).toContain('system:true:blue:');

    await act(async () => { resolveStorage('light'); });
    expect(tree.root.findByType(Text).props.children).toContain('light:false:blue:');
    await act(async () => tree.unmount());
  });

  it('忽略非法存储主题并回退系统与默认强调色', async () => {
    getItem.mockImplementation(async (key: string) => key.endsWith('_mode') ? 'neon' : 'chartreuse');
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<ThemeProvider><Probe /></ThemeProvider>); });
    expect(tree.root.findByType(Text).props.children).toContain('system:true:blue:');
    await act(async () => tree.unmount());
  });

  it('迟到的主题水合不覆盖用户显式选择', async () => {
    let resolveStorage!: (value: string | null) => void;
    getItem.mockImplementation((key: string) => key.endsWith('_mode')
      ? new Promise(resolve => { resolveStorage = resolve; })
      : Promise.resolve(null));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<ThemeProvider><Probe /></ThemeProvider>); });

    await act(async () => { await mockThemeActions!.setThemeMode('light'); });
    expect(tree.root.findByType(Text).props.children).toContain('light:false:blue:');
    await act(async () => { resolveStorage('dark'); });
    expect(tree.root.findByType(Text).props.children).toContain('light:false:blue:');
    await act(async () => tree.unmount());
  });
});
