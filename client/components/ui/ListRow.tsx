import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, IconSize, Spacing } from '@/constants/theme';

interface ListRowProps {
  title: string;
  subtitle?: string;
  value?: string;
  icon?: string;
  iconColor?: string;
  onPress?: () => void;
  right?: React.ReactNode;
  danger?: boolean;
  showChevron?: boolean;
  /** 同一张卡片内的最后一行不再画分隔线。 */
  last?: boolean;
  style?: StyleProp<ViewStyle>;
}

/** 统一列表行：行高、分隔线、图标底板、右侧值与箭头都只在这里定义一次。 */
export function ListRow({
  title,
  subtitle,
  value,
  icon,
  iconColor,
  onPress,
  right,
  danger = false,
  showChevron,
  last = false,
  style,
}: ListRowProps) {
  const { theme } = useTheme();
  const titleColor = danger ? theme.error : theme.textPrimary;
  const chevronVisible = showChevron ?? Boolean(onPress);

  const body = (
    <View style={[styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.divider }, style]}>
      {icon ? (
        <View style={[styles.iconPlate, { backgroundColor: (iconColor ?? theme.accent) + '1A' }]}>
          <FontAwesome6 name={icon as never} size={IconSize.md} color={iconColor ?? theme.accent} />
        </View>
      ) : null}
      <View style={styles.textBlock}>
        <ThemedText variant="body" color={titleColor} numberOfLines={1}>
          {title}
        </ThemedText>
        {subtitle ? (
          <ThemedText variant="caption" color={theme.textMuted} numberOfLines={2}>
            {subtitle}
          </ThemedText>
        ) : null}
      </View>
      {value ? (
        <ThemedText variant="small" color={theme.textMuted} numberOfLines={1} style={styles.value}>
          {value}
        </ThemedText>
      ) : null}
      {right}
      {chevronVisible ? <FontAwesome6 name="chevron-right" size={IconSize.xs} color={theme.textMuted} /> : null}
    </View>
  );

  if (!onPress) return body;

  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={title} pressedScale={0.99}>
      {body}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    minHeight: 56,
    paddingVertical: Spacing.md,
  },
  iconPlate: {
    width: 36,
    height: 36,
    borderRadius: BorderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  value: {
    maxWidth: '40%',
    textAlign: 'right',
  },
});
