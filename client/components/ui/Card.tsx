import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, Shadows, Spacing } from '@/constants/theme';

interface CardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
  /** flat 用于列表内的次级容器，不带阴影；默认带一层轻阴影。 */
  variant?: 'elevated' | 'flat' | 'outlined';
  padding?: number;
  accessibilityLabel?: string;
}

/** 统一卡片：不再靠 1px 描边表达层级，改用阴影 + 统一圆角。 */
export function Card({
  children,
  style,
  onPress,
  variant = 'elevated',
  padding = Spacing.lg,
  accessibilityLabel,
}: CardProps) {
  const { theme } = useTheme();

  const base: ViewStyle = {
    backgroundColor: variant === 'flat' ? theme.backgroundTertiary : theme.backgroundDefault,
    borderRadius: BorderRadius.xl,
    padding,
    ...(variant === 'elevated' ? Shadows.sm : {}),
    ...(variant === 'outlined' ? { borderWidth: 1, borderColor: theme.borderLight } : {}),
  };

  if (onPress) {
    return (
      <PressableScale
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={[base, style]}
      >
        {children}
      </PressableScale>
    );
  }

  return <View style={[base, style]}>{children}</View>;
}

export const cardStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
});
