import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme, ACCENT_SWATCHES, type AccentColor, type ThemeMode } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { PressableScale } from '@/components/Motion';
import { IconSize } from '@/constants/theme';
import { createStyles } from './styles';

interface ThemeOption {
  key: ThemeMode;
  name: string;
  desc: string;
  previewColor: string;
  icon: 'sun' | 'moon' | 'circle-half-stroke';
  iconColor: string;
}

export default function ThemesScreen() {
  const { t } = useI18n();
  const THEME_OPTIONS: ThemeOption[] = [
    { key: 'light', name: t("浅色模式"), desc: t("明亮清新的界面"), previewColor: '#FFFFFF', icon: 'sun', iconColor: '#B45309' },
    { key: 'dark', name: t("深色模式"), desc: t("护眼暗黑主题"), previewColor: '#1F2937', icon: 'moon', iconColor: '#E5E7EB' },
    { key: 'system', name: t("跟随系统"), desc: t("自动切换明暗主题"), previewColor: '#4F46E5', icon: 'circle-half-stroke', iconColor: '#FFFFFF' },
  ];
  const ACCENT_OPTIONS: Array<{ key: AccentColor; name: string }> = [
    { key: 'blue', name: t("蓝色") },
    { key: 'purple', name: t("紫色") },
    { key: 'green', name: t("绿色") },
    { key: 'orange', name: t("橙色") },
    { key: 'pink', name: t("粉色") },
  ];
  const { theme, isDark, themeMode, setThemeMode, accentColor, setAccentColor } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  // 切换主题模式
  const handleThemeChange = async (mode: ThemeMode) => {
    await setThemeMode(mode);
    Toast.show({ type: 'success', text1: t("已切换到{name}", { name: THEME_OPTIONS.find(option => option.key === mode)?.name ?? '' }) });
  };

  const handleAccentChange = async (color: AccentColor) => {
    await setAccentColor(color);
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("主题换肤")} />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* 主题模式选择 */}
        <View style={styles.section}>
          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>
            {t("主题模式")}
          </ThemedText>
          <View style={styles.card}>
            {THEME_OPTIONS.map((option, index) => (
              <PressableScale
                key={option.key}
                style={[styles.themeItem, index === THEME_OPTIONS.length - 1 && styles.themeItemLast]}
                onPress={() => { void handleThemeChange(option.key); }}
                pressedScale={0.99}
                accessibilityRole="radio"
                accessibilityState={{ selected: themeMode === option.key }}
                accessibilityLabel={option.name}
              >
                <View style={[styles.themePreview, { backgroundColor: option.previewColor }]}>
                  <View style={styles.themePreviewGradient}>
                    <FontAwesome6 name={option.icon} size={IconSize.lg} color={option.iconColor} />
                  </View>
                </View>
                <View style={styles.themeInfo}>
                  <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.themeName}>
                    {option.name}
                  </ThemedText>
                  <ThemedText variant="small" color={theme.textMuted} style={styles.themeDesc}>
                    {option.desc}
                  </ThemedText>
                </View>
                {themeMode === option.key && (
                  <View style={styles.checkIcon}>
                    <FontAwesome6 name="check" size={IconSize.sm} color={theme.onAccent} />
                  </View>
                )}
              </PressableScale>
            ))}
          </View>
        </View>

        {/* 强调色选择 */}
        <View style={styles.colorSection}>
          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>
            {t("强调色")}
          </ThemedText>
          <View style={styles.card}>
            <View style={styles.colorGrid}>
              {ACCENT_OPTIONS.map((option) => {
                const selected = accentColor === option.key;
                const swatch = ACCENT_SWATCHES[option.key][isDark ? 'dark' : 'light'];
                return (
                  <PressableScale
                    key={option.key}
                    style={styles.colorItem}
                    onPress={() => { void handleAccentChange(option.key); }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={option.name}
                  >
                    <View
                      style={[
                        styles.colorPreview,
                        { backgroundColor: swatch },
                        selected && { borderColor: theme.textPrimary },
                      ]}
                    >
                      {selected ? <FontAwesome6 name="check" size={IconSize.lg} color={theme.onAccent} /> : null}
                    </View>
                    <ThemedText variant="small" color={selected ? theme.textPrimary : theme.textSecondary} style={styles.colorName}>
                      {option.name}
                    </ThemedText>
                  </PressableScale>
                );
              })}
            </View>
          </View>
        </View>

        <ThemedText variant="small" color={theme.textMuted} style={styles.tipText}>
          {t("主题设置将自动保存")}
        </ThemedText>
      </ScrollView>
    </Screen>
  );
}
