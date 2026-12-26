import React from 'react';
import { TextInput, View } from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { MotionModal, PressableScale } from '@/components/Motion';
import { Spacing, type Theme } from '@/constants/theme';
import { useI18n } from '@/contexts/I18nProvider';
import { MIN_IMPORT_BACKUP_PASSWORD_LENGTH } from '@/services/backup/BackupCryptoService';
import type { createStyles } from '../styles';

type BackupStyles = ReturnType<typeof createStyles>;

interface ThemedProps {
  theme: Theme;
  styles: BackupStyles;
}

export function RestoreConfirmationModal({
  visible,
  ticketCount,
  imageCount,
  isPlain,
  onCancel,
  onConfirm,
  theme,
  styles,
}: ThemedProps & {
  visible: boolean;
  ticketCount: number;
  imageCount: number;
  isPlain: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <MotionModal visible={visible} onRequestClose={onCancel} panelStyle={styles.modalPanel}>
      <View style={{ paddingVertical: Spacing.lg, paddingHorizontal: Spacing.xl, borderBottomWidth: 1, borderBottomColor: theme.borderLight }}>
        <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
          {t('增量恢复确认')}
        </ThemedText>
      </View>
      <View style={{ padding: Spacing.lg, gap: Spacing.sm }}>
        <ThemedText variant="body" color={theme.textPrimary}>
          {t('检测到 {count} 张票据和 {total} 张图片。', { count: ticketCount, total: imageCount })}
        </ThemedText>
        <ThemedText variant="small" color={theme.textMuted}>
          {t('将进行增量恢复：新增缺失数据，更新较旧数据，保留现有数据。')}
        </ThemedText>
        {isPlain && (
          <ThemedText variant="small" color={theme.warning}>
            {t('注意：此备份未加密，请确认来源可信后再恢复。')}
          </ThemedText>
        )}
      </View>
      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
          onPress={onCancel}
        >
          <ThemedText variant="body" color={theme.textMuted}>{t('取消')}</ThemedText>
        </PressableScale>
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', backgroundColor: theme.accent }}
          onPress={onConfirm}
        >
          <ThemedText variant="bodyMedium" color={theme.onAccent}>{t('确认恢复')}</ThemedText>
        </PressableScale>
      </View>
    </MotionModal>
  );
}

export function ImportPasswordModal({
  visible,
  fileName,
  password,
  submitting,
  onChangePassword,
  onCancel,
  onConfirm,
  theme,
  styles,
}: ThemedProps & {
  visible: boolean;
  fileName?: string;
  password: string;
  submitting: boolean;
  onChangePassword: (value: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <MotionModal visible={visible} onRequestClose={onCancel} panelStyle={styles.modalPanel}>
      <View style={{ paddingVertical: Spacing.lg, paddingHorizontal: Spacing.xl, borderBottomWidth: 1, borderBottomColor: theme.borderLight }}>
        <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
          {t('输入备份密码')}
        </ThemedText>
      </View>
      <View style={{ padding: Spacing.lg, gap: Spacing.sm }}>
        <ThemedText variant="small" color={theme.textMuted}>
          {t('已选择文件：{name}', { name: fileName || t('未命名备份文件') })}
        </ThemedText>
        <TextInput
          value={password}
          onChangeText={onChangePassword}
          placeholder={t('至少 {size} 个字符', { size: MIN_IMPORT_BACKUP_PASSWORD_LENGTH })}
          placeholderTextColor={theme.textMuted}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.passwordInput}
        />
      </View>
      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
          onPress={onCancel}
        >
          <ThemedText variant="body" color={theme.textMuted}>{t('取消')}</ThemedText>
        </PressableScale>
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', backgroundColor: theme.accent, opacity: submitting ? 0.5 : 1 }}
          disabled={submitting}
          onPress={onConfirm}
        >
          <ThemedText variant="bodyMedium" color={theme.onAccent}>{t('开始恢复')}</ThemedText>
        </PressableScale>
      </View>
    </MotionModal>
  );
}
