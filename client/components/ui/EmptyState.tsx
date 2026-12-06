import React from 'react';
import { StyleSheet, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { Button } from '@/components/ui/Button';
import { BorderRadius, IconSize, Spacing } from '@/constants/theme';

interface EmptyStateProps {
  icon: string;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}

/** 统一空态：图标底板、标题、说明与可选行动按钮，替换 7 处各自实现的版本。 */
export function EmptyState({ icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  const { theme } = useTheme();

  return (
    <View style={styles.container}>
      <View style={[styles.iconPlate, { backgroundColor: theme.accentSoft }]}>
        <FontAwesome6 name={icon as never} size={IconSize["2xl"]} color={theme.accent} />
      </View>
      <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.title}>
        {title}
      </ThemedText>
      {description ? (
        <ThemedText variant="small" color={theme.textMuted} style={styles.description}>
          {description}
        </ThemedText>
      ) : null}
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} variant="secondary" size="md" style={styles.action} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    paddingVertical: Spacing["4xl"],
    paddingHorizontal: Spacing.xl,
  },
  iconPlate: {
    width: 72,
    height: 72,
    borderRadius: BorderRadius["2xl"],
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    marginTop: Spacing.lg,
    textAlign: 'center',
  },
  description: {
    marginTop: Spacing.xs,
    textAlign: 'center',
  },
  action: {
    marginTop: Spacing.lg,
  },
});
