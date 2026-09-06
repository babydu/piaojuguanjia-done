import { Colors } from '@/constants/theme';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useState, useEffect, useMemo, useCallback, ReactNode } from 'react';
import { useColorScheme } from './useColorScheme';

const THEME_STORAGE_KEY = '@ticket_manager_theme';

export type ThemeMode = 'light' | 'dark' | 'system';
export type AccentColor = 'blue' | 'purple' | 'green' | 'orange' | 'pink';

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
  const [themeMode, setThemeModeState] = useState<ThemeMode>('light');
  const [accentColor, setAccentColorState] = useState<AccentColor>('blue');
  const [isLoading, setIsLoading] = useState(true);

  // 初始化时从存储加载主题设置
  useEffect(() => {
    loadThemeSettings();
  }, []);

  // 根据主题模式和系统主题获取实际主题
  const getActualTheme = (mode: ThemeMode): 'light' | 'dark' => {
    if (mode === 'system') {
      return systemColorScheme === 'dark' ? 'dark' : 'light';
    }
    return mode;
  };

  const loadThemeSettings = async () => {
    try {
      const savedThemeMode = await AsyncStorage.getItem(THEME_STORAGE_KEY + '_mode');
      const savedAccentColor = await AsyncStorage.getItem(THEME_STORAGE_KEY + '_accent');
      
      if (savedThemeMode) {
        setThemeModeState(savedThemeMode as ThemeMode);
      }
      if (savedAccentColor) {
        setAccentColorState(savedAccentColor as AccentColor);
      }
    } catch (error) {
      console.error('加载主题设置失败:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const setThemeMode = useCallback(async (mode: ThemeMode) => {
    try {
      await AsyncStorage.setItem(THEME_STORAGE_KEY + '_mode', mode);
      setThemeModeState(mode);
    } catch (error) {
      console.error('保存主题设置失败:', error);
    }
  }, []);

  const setAccentColor = useCallback(async (color: AccentColor) => {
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
  const themeWithAccent = useMemo(
    () => ({ ...theme, accent: getAccentColorValue(accentColor) }),
    [theme, accentColor],
  );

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

function getAccentColorValue(color: AccentColor): string {
  const colors: Record<AccentColor, string> = {
    blue: '#4F46E5',
    purple: '#7C3AED',
    green: '#059669',
    orange: '#EA580C',
    pink: '#EC4899',
  };
  return colors[color];
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
