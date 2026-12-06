import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, Spacing, getTagColor } from '@/constants/theme';

interface ChipProps {
  label: string;
  /** 传入色值时用色点标识；不传则按名称稳定取色。 */
  color?: string;
  selected?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}

/** 标签/筛选项统一胶囊：色点提供视觉锚点，文字仍走文本色以保证对比度。 */
export function Chip({ label, color, selected = false, onPress, style }: ChipProps) {
  const { theme } = useTheme();
  const dotColor = color ?? getTagColor(label);

  const content = (
    <View
      style={[
        styles.chip,
        {
          backgroundColor: selected ? theme.accentSoft : theme.backgroundTertiary,
          borderColor: selected ? theme.accent : 'transparent',
        },
        style,
      ]}
    >
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <ThemedText variant="caption" color={selected ? theme.accent : theme.textSecondary} numberOfLines={1}>
        {label}
      </ThemedText>
    </View>
  );

  if (!onPress) return content;

  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }}>
      {content}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 4,
    borderRadius: BorderRadius.full,
    borderWidth: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
