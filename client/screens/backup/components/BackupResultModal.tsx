import React from 'react';
import { View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { ThemedText } from '@/components/ThemedText';
import { MotionModal, PressableScale } from '@/components/Motion';
import { Spacing, type Theme } from '@/constants/theme';
import { useI18n } from '@/contexts/I18nProvider';
import type { createStyles } from '../styles';

type BackupStyles = ReturnType<typeof createStyles>;

export interface BackupResultData {
  success: boolean;
  title: string;
  message: string;
  details?: string;
}

export function BackupResultModal({
  visible,
  result,
  canUpload,
  onClose,
  onUpload,
  theme,
  styles,
}: {
  visible: boolean;
  result: BackupResultData | null;
  canUpload: boolean;
  onClose: () => void;
  onUpload: () => void;
  theme: Theme;
  styles: BackupStyles;
}) {
  const { t } = useI18n();
  return (
    <MotionModal visible={visible} onRequestClose={onClose} panelStyle={styles.modalPanel}>
      <View style={{
        paddingVertical: Spacing.lg,
        paddingHorizontal: Spacing.xl,
        borderBottomWidth: 1,
        borderBottomColor: theme.borderLight,
        alignItems: 'center',
      }}>
        <View style={{
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: result?.success ? theme.success + '20' : theme.error + '20',
          justifyContent: 'center',
          alignItems: 'center',
          marginBottom: Spacing.sm,
        }}>
          <FontAwesome6
            name={result?.success ? 'check' : 'xmark'}
            size={24}
            color={result?.success ? theme.success : theme.error}
          />
        </View>
        <ThemedText variant="h4" color={theme.textPrimary}>{result?.title}</ThemedText>
      </View>

      <View style={{ padding: Spacing.lg }}>
        <ThemedText variant="body" color={theme.textPrimary} style={{ textAlign: 'center' }}>
          {result?.message}
        </ThemedText>
        {result?.details && (
          <ThemedText variant="small" color={theme.textMuted} style={{ textAlign: 'center', marginTop: Spacing.sm }}>
            {result.details}
          </ThemedText>
        )}
      </View>

      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
        {canUpload && (
          <PressableScale
            style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
            onPress={onUpload}
          >
            <ThemedText variant="bodyMedium" color={theme.accent}>{t('上传到 WebDAV')}</ThemedText>
          </PressableScale>
        )}
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', backgroundColor: theme.accent }}
          onPress={onClose}
        >
          <ThemedText variant="bodyMedium" color={theme.onAccent}>{t('我知道了')}</ThemedText>
        </PressableScale>
      </View>
    </MotionModal>
  );
}
