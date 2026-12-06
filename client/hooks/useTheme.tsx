import { Colors } from '@/constants/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef, ReactNode } from 'react';
import { useColorScheme } from './useColorScheme';

const THEME_STORAGE_KEY = '@ticket_manager_theme';

export type ThemeMode = 'light' | 'dark' | 'system';
export type AccentColor = 'blue' | 'purple' | 'green' | 'orange' | 'pink';

const THEME_MODES: readonly ThemeMode[] = ['light', 'dark', 'system'];
const ACCENT_COLORS: readonly AccentColor[] = ['blue', 'purple', 'green', 'orange', 'pink'];

interface ThemeContextType {
  themeMode: ThemeMode;
  accentColor: AccentColor;
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  setAccentColor: (color: AccentColor) => Promise<void>;
  isDark: boolean;
  theme: typeof Colors.light;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

interface ThemeProviderProps {
  children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  const systemColorScheme = useColorScheme();
  // 水合完成前跟随系统，避免先渲染浅色再跳到已保存的深色主题。
  const [themeMode, setThemeModeState] = useState<ThemeMode>('system');
  const [accentColor, setAccentColorState] = useState<AccentColor>('blue');
  const selectionVersion = useRef(0);

  // 初始化时从存储加载主题设置
  useEffect(() => {
    loadThemeSettings();
  }, []);

  // 根据主题模式和系统主题获取实际主题
  const getActualTheme = (mode: ThemeMode): 'light' | 'dark' => {
    if (mode === 'dark') return 'dark';
    if (mode === 'light') return 'light';
    return systemColorScheme === 'dark' ? 'dark' : 'light';
  };

  const loadThemeSettings = async () => {
    try {
      const savedThemeMode = await AsyncStorage.getItem(THEME_STORAGE_KEY + '_mode');
      const savedAccentColor = await AsyncStorage.getItem(THEME_STORAGE_KEY + '_accent');

      // 用户已显式切换时，迟到的旧存储读取不能覆盖新选择。
      if (selectionVersion.current !== 0) return;
      if (savedThemeMode && THEME_MODES.includes(savedThemeMode as ThemeMode)) {
        setThemeModeState(savedThemeMode as ThemeMode);
      }
      if (savedAccentColor && ACCENT_COLORS.includes(savedAccentColor as AccentColor)) {
        setAccentColorState(savedAccentColor as AccentColor);
      }
    } catch (error) {
      console.error('加载主题设置失败:', error);
    }
  };

  const setThemeMode = useCallback(async (mode: ThemeMode) => {
    if (!THEME_MODES.includes(mode)) return;
    selectionVersion.current += 1;
    try {
      await AsyncStorage.setItem(THEME_STORAGE_KEY + '_mode', mode);
      setThemeModeState(mode);
    } catch (error) {
      console.error('保存主题设置失败:', error);
    }
  }, []);

  const setAccentColor = useCallback(async (color: AccentColor) => {
    if (!ACCENT_COLORS.includes(color)) return;
    selectionVersion.current += 1;
    try {
      await AsyncStorage.setItem(THEME_STORAGE_KEY + '_accent', color);
      setAccentColorState(color);
    } catch (error) {
      console.error('保存强调色设置失败:', error);
    }
  }, []);

  const actualTheme = getActualTheme(themeMode);
  const isDark = actualTheme === 'dark';
  const theme = Colors[actualTheme];

  // 根据强调色调整主题（useMemo 稳定引用，避免 Provider 每次渲染都重建 value，
  // 牵连全部 useTheme 消费者的 createStyles 样式表失效重建）
  const themeWithAccent = useMemo(() => {
    const accent = getAccentColorValue(accentColor, actualTheme);
    return { ...theme, accent, accentSoft: `${accent}1F`, onAccent: getOnAccentColor(actualTheme) };
  }, [theme, accentColor, actualTheme]);

  const contextValue = useMemo(
    () => ({
      themeMode,
      accentColor,
      setThemeMode,
      setAccentColor,
      isDark,
      theme: themeWithAccent,
    }),
    [themeMode, accentColor, setThemeMode, setAccentColor, isDark, themeWithAccent],
  );

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * 强调色按明暗模式各取一套：同一色相在深色底上必须提亮，
 * 否则默认蓝在深色卡片上只有 2.37:1，读都读不清。
 * 主题页的色板直接复用这张表，避免色值在两处各写一遍而漂移。
 */
export const ACCENT_SWATCHES: Record<AccentColor, { light: string; dark: string }> = {
  blue: { light: '#4F46E5', dark: '#A5B4FC' },
  purple: { light: '#7C3AED', dark: '#C4B5FD' },
  green: { light: '#059669', dark: '#6EE7B7' },
  orange: { light: '#EA580C', dark: '#FDBA74' },
  pink: { light: '#DB2777', dark: '#F9A8D4' },
};

function getAccentColorValue(color: AccentColor, mode: 'light' | 'dark'): string {
  return ACCENT_SWATCHES[color][mode];
}

/** 强调色背景上的前景色：浅色模式用白字，深色模式的强调色本身偏亮，用深色字。 */
function getOnAccentColor(mode: 'light' | 'dark'): string {
  return mode === 'dark' ? '#0D1B2A' : '#FFFFFF';
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
