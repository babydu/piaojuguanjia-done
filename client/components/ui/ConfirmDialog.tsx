import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { MotionModal } from '@/components/Motion';
import { Button } from '@/components/ui/Button';
import { BorderRadius, Spacing } from '@/constants/theme';

interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 统一确认弹窗：替代散落的原生 Alert.alert 与各屏自绘 Modal。 */
export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel,
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { theme } = useTheme();

  return (
    <MotionModal visible={visible} onRequestClose={onCancel} panelStyle={[styles.panel, { backgroundColor: theme.surfaceRaised }]}>
      <View style={styles.body}>
        <ThemedText variant="h4" color={theme.textPrimary}>
          {title}
        </ThemedText>
        {message ? (
          <ThemedText variant="small" color={theme.textSecondary} style={styles.message}>
            {message}
          </ThemedText>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button label={cancelLabel} onPress={onCancel} variant="secondary" size="md" style={styles.action} disabled={loading} />
        <Button
          label={confirmLabel}
          onPress={onConfirm}
          variant={destructive ? 'danger' : 'primary'}
          size="md"
          style={styles.action}
          loading={loading}
        />
      </View>
    </MotionModal>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: BorderRadius.xl,
    padding: Spacing.xl,
    gap: Spacing.lg,
  },
  body: {
    gap: Spacing.sm,
  },
  message: {
    lineHeight: 20,
  },
  actions: {
    flexDirection: 'row',
    gap: Spacing.md,
  },
  action: {
    flex: 1,
  },
});
