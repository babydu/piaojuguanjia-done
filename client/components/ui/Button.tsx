import React, { useMemo } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, IconSize, Spacing } from '@/constants/theme';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: string;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

const SIZE_METRICS: Record<ButtonSize, { height: number; paddingHorizontal: number; textVariant: 'smallMedium' | 'bodyMedium'; iconSize: number }> = {
  sm: { height: 36, paddingHorizontal: Spacing.md, textVariant: 'smallMedium', iconSize: IconSize.sm },
  md: { height: 44, paddingHorizontal: Spacing.lg, textVariant: 'bodyMedium', iconSize: IconSize.md },
  lg: { height: 52, paddingHorizontal: Spacing.xl, textVariant: 'bodyMedium', iconSize: IconSize.lg },
};

/** 全应用统一的按钮：语义分层 + 统一按压反馈 + 统一禁用/加载态。 */
export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  icon,
  loading = false,
  disabled = false,
  fullWidth = false,
  style,
  accessibilityLabel,
}: ButtonProps) {
  const { theme } = useTheme();
  const metrics = SIZE_METRICS[size];
  const isDisabled = disabled || loading;

  const colors = useMemo(() => {
    switch (variant) {
      case 'secondary':
        return { background: theme.backgroundTertiary, foreground: theme.textPrimary, border: 'transparent' };
      case 'danger':
        return { background: theme.error, foreground: theme.backgroundDefault, border: 'transparent' };
      case 'ghost':
        return { background: 'transparent', foreground: theme.accent, border: 'transparent' };
      default:
        return { background: theme.accent, foreground: theme.onAccent, border: 'transparent' };
    }
  }, [theme, variant]);

  return (
    <PressableScale
      onPress={onPress}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={[
        styles.base,
        {
          height: metrics.height,
          paddingHorizontal: metrics.paddingHorizontal,
          backgroundColor: colors.background,
          borderColor: colors.border,
        },
        fullWidth && styles.fullWidth,
        isDisabled && styles.disabled,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={colors.foreground} />
      ) : (
        <View style={styles.content}>
          {icon ? <FontAwesome6 name={icon as never} size={metrics.iconSize} color={colors.foreground} /> : null}
          <ThemedText variant={metrics.textVariant} color={colors.foreground}>
            {label}
          </ThemedText>
        </View>
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
  },
  fullWidth: {
    alignSelf: 'stretch',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  disabled: {
    opacity: 0.5,
  },
});
