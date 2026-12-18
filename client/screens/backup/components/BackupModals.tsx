import React from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { ThemedText } from '@/components/ThemedText';
import { MotionModal, PressableScale } from '@/components/Motion';
import { BorderRadius, Spacing, type Theme } from '@/constants/theme';
import { useI18n } from '@/contexts/I18nProvider';
import type { BackupTimeRange } from '@/services/backup/BackupSelection';
import {
  MAX_BACKUP_PASSWORD_LENGTH,
  MIN_BACKUP_PASSWORD_LENGTH,
  MIN_IMPORT_BACKUP_PASSWORD_LENGTH,
} from '@/services/backup/BackupCryptoService';
import type { createStyles } from '../styles';

type BackupStyles = ReturnType<typeof createStyles>;
type Translate = ReturnType<typeof useI18n>['t'];

interface ThemedModalProps {
  theme: Theme;
  styles: BackupStyles;
}

export interface BackupResultData {
  success: boolean;
  title: string;
  message: string;
  details?: string;
}

export function BackupScopeModal({
  visible,
  onClose,
  selectedTimeRange,
  onSelectTimeRange,
  selectedTicketIds,
  invalidTicketSelection,
  totalImages,
  onConfirm,
  theme,
  styles,
}: ThemedModalProps & {
  visible: boolean;
  onClose: () => void;
  selectedTimeRange: BackupTimeRange;
  onSelectTimeRange: (range: BackupTimeRange) => void;
  selectedTicketIds: string[] | null;
  invalidTicketSelection: boolean;
  totalImages: number;
  onConfirm: () => void;
}) {
  const { t } = useI18n();
  const timeRangeOptions: Array<{ key: BackupTimeRange; name: string }> = [
    { key: 'all', name: t('全部') },
    { key: 'week', name: t('最近1周') },
    { key: 'month', name: t('最近1个月') },
    { key: 'quarter', name: t('最近3个月') },
    { key: 'halfyear', name: t('最近半年') },
  ];

  return (
    <MotionModal visible={visible} onRequestClose={onClose} panelStyle={styles.modalPanel}>
      <View style={{
        paddingVertical: Spacing.lg,
        paddingHorizontal: Spacing.xl,
        borderBottomWidth: 1,
        borderBottomColor: theme.borderLight,
      }}>
        <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
          {t('选择备份范围')}
        </ThemedText>
      </View>

      <ScrollView style={styles.scopeList}>
        <View style={{ padding: Spacing.lg }}>
          {selectedTicketIds && (
            <PressableScale
              style={{
                paddingHorizontal: Spacing.md,
                paddingVertical: Spacing.sm,
                borderRadius: BorderRadius.lg,
                backgroundColor: selectedTimeRange === 'selected' ? theme.accent : theme.backgroundTertiary,
                borderWidth: selectedTimeRange === 'selected' ? 0 : 1,
                borderColor: theme.border,
              }}
              onPress={() => onSelectTimeRange('selected')}
            >
              <ThemedText
                variant="smallMedium"
                color={selectedTimeRange === 'selected' ? theme.onAccent : theme.textSecondary}
              >
                {t('已选票据（{count}）', { count: selectedTicketIds.length })}
              </ThemedText>
            </PressableScale>
          )}

          <ThemedText variant="smallMedium" color={theme.textSecondary} style={{ marginBottom: Spacing.sm }}>
            {t('时间范围')}
          </ThemedText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm }}>
            {timeRangeOptions.map(option => (
              <PressableScale
                key={option.key}
                style={{
                  paddingHorizontal: Spacing.md,
                  paddingVertical: Spacing.sm,
                  borderRadius: BorderRadius.lg,
                  backgroundColor: selectedTimeRange === option.key ? theme.accent : theme.backgroundTertiary,
                  borderWidth: selectedTimeRange === option.key ? 0 : 1,
                  borderColor: theme.border,
                }}
                onPress={() => onSelectTimeRange(option.key)}
              >
                <ThemedText
                  variant="smallMedium"
                  color={selectedTimeRange === option.key ? theme.onAccent : theme.textSecondary}
                >
                  {option.name}
                </ThemedText>
              </PressableScale>
            ))}
          </View>

          <View style={{ marginTop: Spacing.lg }}>
            <ThemedText variant="smallMedium" color={theme.textSecondary} style={{ marginBottom: Spacing.sm }}>
              {t('备份方式')}
            </ThemedText>
            <ThemedText variant="small" color={theme.textMuted}>
              {t('当前流程会先生成本地备份文件。若已启用 WebDAV，可在完成后手动上传，或在设置中开启“本地备份后自动上传”。未设置备份密码时文件不加密。')}
            </ThemedText>
          </View>
        </View>
      </ScrollView>

      <View style={{ paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md }}>
        <View style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          backgroundColor: theme.accentSoft,
          padding: Spacing.md,
          borderRadius: BorderRadius.md,
        }}>
          <FontAwesome6 name="lightbulb" size={14} color={theme.accent} style={{ marginRight: Spacing.sm, marginTop: 2 }} />
          <ThemedText variant="small" color={theme.textSecondary} style={{ flex: 1 }}>
            {invalidTicketSelection
              ? t('所选票据参数无效，请返回首页重新选择')
              : selectedTimeRange === 'selected'
                ? t('仅备份首页选中的 {count} 张票据', { count: selectedTicketIds?.length ?? 0 })
                : selectedTimeRange !== 'all'
                  ? t('仅备份{name}内创建的票据', { name: timeRangeOptions.find(option => option.key === selectedTimeRange)?.name ?? '' })
                  : totalImages > 50
                    ? t('图片数量较多，备份可能需要较长时间')
                    : t('选择"全部"可确保所有票据完整备份')}
          </ThemedText>
        </View>

        <View style={{
          flexDirection: 'row',
          alignItems: 'flex-start',
          marginTop: Spacing.sm,
          padding: Spacing.md,
          borderRadius: BorderRadius.md,
          backgroundColor: theme.textMuted + '10',
        }}>
          <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} style={{ marginRight: Spacing.sm, marginTop: 2 }} />
          <ThemedText variant="small" color={theme.textMuted} style={{ flex: 1 }}>
            {t('回收站中的票据不包含在备份范围内，请先恢复需要保留的票据后再备份。')}
          </ThemedText>
        </View>
      </View>

      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
        <PressableScale
          style={{ flex: 1, paddingVertical: Spacing.md, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
          onPress={onClose}
        >
          <ThemedText variant="body" color={theme.textMuted}>{t('取消')}</ThemedText>
        </PressableScale>
        <PressableScale
          style={{
            flex: 1,
            paddingVertical: Spacing.md,
            alignItems: 'center',
            backgroundColor: invalidTicketSelection ? theme.textMuted : theme.accent,
            opacity: invalidTicketSelection ? 0.5 : 1,
          }}
          disabled={invalidTicketSelection}
          onPress={onConfirm}
        >
          <ThemedText variant="bodyMedium" color={theme.onAccent}>{t('开始备份')}</ThemedText>
        </PressableScale>
      </View>
    </MotionModal>
  );
}

export function BackupResultModal({
  visible,
  result,
  canUpload,
  onClose,
  onUpload,
  theme,
  styles,
}: ThemedModalProps & {
  visible: boolean;
  result: BackupResultData | null;
  canUpload: boolean;
  onClose: () => void;
  onUpload: () => void;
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

export function RestoreConfirmationModal({
  visible,
  ticketCount,
  imageCount,
  isPlain,
  onCancel,
  onConfirm,
  theme,
  styles,
}: ThemedModalProps & {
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
}: ThemedModalProps & {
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

export function BackupPasswordField({
  password,
  onChangePassword,
  theme,
  styles,
}: ThemedModalProps & { password: string; onChangePassword: (value: string) => void }) {
  const { t } = useI18n();
  return (
    <View style={styles.section}>
      <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
        {t('备份密码')}
      </ThemedText>
      <View style={styles.card}>
        <TextInput
          value={password}
          onChangeText={onChangePassword}
          placeholder={t('{min} 至 {max} 个字符；无私密票时可留空', { min: MIN_BACKUP_PASSWORD_LENGTH, max: MAX_BACKUP_PASSWORD_LENGTH })}
          placeholderTextColor={theme.textMuted}
          secureTextEntry
          maxLength={MAX_BACKUP_PASSWORD_LENGTH}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.passwordInput}
        />
        <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: Spacing.xs }}>
          {t('含私密票据时必须加密。密码无法找回，请妥善保管。')}
        </ThemedText>
      </View>
    </View>
  );
}

export type { Translate };
