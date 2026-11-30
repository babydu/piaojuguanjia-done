import { useI18n } from '@/contexts/I18nProvider';
import React from 'react';
import { View, ViewProps, ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import type { Theme } from '@/constants/theme';

type BackgroundLevel = 'root' | 'default' | 'tertiary';

interface ThemedViewProps extends ViewProps {
  level?: BackgroundLevel;
  backgroundColor?: string;
}

const backgroundMap: Record<BackgroundLevel, keyof Theme> = {
  root: 'backgroundRoot',
  default: 'backgroundDefault',
  tertiary: 'backgroundTertiary',
};

export function ThemedView({
  level = 'root',
  backgroundColor,
  style,
  children,
  ...props
}: ThemedViewProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const bgColor = backgroundColor ?? theme[backgroundMap[level]];

  const viewStyle: ViewStyle = {
    backgroundColor: bgColor,
  };

  return (
    <View style={[viewStyle, style]} {...props}>
      {children}
    </View>
  );
}
