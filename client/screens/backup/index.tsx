import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ScrollView,
  View,
  ActivityIndicator,
  Platform,
  Alert,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { Spacing } from '@/constants/theme';
import { unifiedStorageService } from '@/services/local-storage';
import { shouldAttemptAutoBackup } from '@/services/backup/WebDavBackupService';
import { parseSelectedBackupTicketIds } from '@/services/backup/BackupSelection';
import { createStyles } from './styles';
import { PressableScale } from '@/components/Motion';
import { useWebDavBackup } from './hooks/useWebDavBackup';
import { useBackupExport } from './hooks/useBackupExport';
import { useBackupRestore } from './hooks/useBackupRestore';
import { BackupPasswordField, BackupScopeModal } from './components/BackupExportModals';
import { BackupResultModal, type BackupResultData } from './components/BackupResultModal';
import { ImportPasswordModal, RestoreConfirmationModal } from './components/RestoreModals';

export default function BackupScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const { updateOperationProgress } = useAppOperation();
  const { ticketIds: ticketIdsParam } = useSafeSearchParams<{ ticketIds?: string | string[] }>();
  const selectedTicketIds = useMemo(() => parseSelectedBackupTicketIds(ticketIdsParam), [ticketIdsParam]);
  const invalidTicketSelection = Boolean(ticketIdsParam) && selectedTicketIds === null;
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [loading, setLoading] = useState(true);
  const autoBackupPromptedRef = useRef(false);

  // 统计数据
  const [stats, setStats] = useState({
    ticketCount: 0,
    imageCount: 0,
  });

  // 备份进度
  const [progress, setProgress] = useState({ current: 0, total: 0, stage: '' });

  // 结果弹窗
  const [resultVisible, setResultVisible] = useState(false);
  const [resultData, setResultData] = useState<BackupResultData | null>(null);
  const showResult = useCallback((data: BackupResultData) => {
    setResultData(data);
    setResultVisible(true);
  }, []);
  const hideResult = useCallback(() => setResultVisible(false), []);

  // 加载统计数据
  const loadStats = useCallback(async () => {
    try {
      setLoading(true);

      // 获取本地统计
      const storageStats = await unifiedStorageService.getStorageStats();
      const localTicketCount = storageStats.ticketCount;
      const localImageCount = storageStats.totalImages;

      setStats({
        ticketCount: localTicketCount,
        imageCount: localImageCount,
      });
    } catch (error) {
      console.error('加载统计数据失败:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  const webDav = useWebDavBackup({ setProgress });
  const exportFlow = useBackupExport({
    ticketCount: stats.ticketCount,
    selectedTicketIds,
    invalidTicketSelection,
    setProgress,
    webDav,
    onResult: showResult,
    onDismissResult: hideResult,
  });
  const restoreFlow = useBackupRestore({ loadStats, onResult: showResult });

  useFocusEffect(
    useCallback(() => {
      loadStats();
      void (async () => {
        if (autoBackupPromptedRef.current) return;
        const settings = await unifiedStorageService.getSettings();
        if (settings.webdav && shouldAttemptAutoBackup(settings.webdav)) {
          autoBackupPromptedRef.current = true;
          Alert.alert(
            t("WebDAV 备份待执行"),
            settings.webdav.uploadAfterLocalBackup
              ? t("已达到设置的备份间隔。完成本地备份后，应用会自动上传同一份加密备份到 WebDAV。")
              : t("已达到设置的备份间隔。完成本地备份后，您可以在结果弹窗中选择是否上传到 WebDAV。"),
          );
        }
      })().catch(() => undefined);
    }, [loadStats, t])
  );

  // 独占遮罩会盖住本页，把阶段与进度同步过去，用户才能看到备份进行到哪一步。
  useEffect(() => {
    if (!exportFlow.exporting) {
      updateOperationProgress(null);
      return;
    }
    updateOperationProgress(progress);
  }, [exportFlow.exporting, progress, updateOperationProgress]);

  const discardPendingWebDavUpload = webDav.discardPendingUpload;
  const closeResultModal = useCallback(() => {
    void discardPendingWebDavUpload();
    setResultVisible(false);
  }, [discardPendingWebDavUpload]);

  // 计算总数据量
  const totalTickets = stats.ticketCount;
  const totalImages = stats.imageCount;

  if (loading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("数据备份")} />
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator size="large" color={theme.accent} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("数据备份")} />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* 功能说明 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("数据备份")}</ThemedText>
          <View style={[styles.card, { paddingVertical: Spacing.md }]}>
            <ThemedText variant="small" color={theme.textMuted} style={{ lineHeight: 20 }}>
               {t("将本机票据数据和图片打包导出为备份文件，可保存到手机或个人云盘中并在需要时恢复。")}</ThemedText>
          </View>
        </View>

        {/* 数据统计 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("当前数据")}</ThemedText>
          <View style={styles.card}>
            <View style={styles.infoRow}>
              <ThemedText variant="body" color={theme.textSecondary}>
                {t("本地票据")}</ThemedText>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("{count} 张 ({total} 张图片)", { count: stats.ticketCount, total: stats.imageCount })}</ThemedText>
            </View>
            <View style={[styles.infoRow, styles.infoRowLast]}>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("合计")}</ThemedText>
              <ThemedText variant="bodyMedium" color={theme.accent}>
                {t("{count} 张票据 ({total} 张图片)", { count: totalTickets, total: totalImages })}</ThemedText>
            </View>
          </View>
        </View>

        <BackupPasswordField
          password={exportFlow.backupPassword}
          onChangePassword={exportFlow.setBackupPassword}
          theme={theme}
          styles={styles}
        />

        {/* 操作按钮 */}
        <View style={styles.section}>
          <PressableScale
            style={[styles.actionButton, (exportFlow.exporting || totalTickets === 0) && styles.actionButtonDisabled]}
            onPress={exportFlow.handleExportPress}
            disabled={exportFlow.exporting || totalTickets === 0}
            accessibilityRole="button"
            accessibilityLabel={t("立即备份")}
            accessibilityState={{ disabled: exportFlow.exporting || totalTickets === 0, busy: exportFlow.exporting }}
          >
            {exportFlow.exporting ? (
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <ActivityIndicator size="small" color={theme.onAccent} />
                <ThemedText variant="bodyMedium" style={[styles.actionButtonText, { marginLeft: Spacing.sm }]}>
                  {progress.stage || t("备份中...")}
                </ThemedText>
              </View>
            ) : (
              <>
                <FontAwesome6 name="file-export" size={18} color={theme.onAccent} />
                <ThemedText variant="bodyMedium" style={styles.actionButtonText}>
                  {t("立即备份")}</ThemedText>
              </>
            )}
          </PressableScale>

          {Platform.OS !== 'web' && <PressableScale
            style={[styles.actionButton, styles.secondaryButton, restoreFlow.importing && styles.actionButtonDisabled]}
            onPress={restoreFlow.handleImport}
            disabled={restoreFlow.importing}
          >
            {restoreFlow.importing ? (
              <ActivityIndicator size="small" color={theme.textPrimary} />
            ) : (
              <>
                <FontAwesome6 name="file-import" size={18} color={theme.textPrimary} />
                <ThemedText
                  variant="bodyMedium"
                  style={[styles.actionButtonText, styles.secondaryButtonText]}
                >
                  {t("恢复备份")}</ThemedText>
              </>
            )}
          </PressableScale>}
        </View>

        {/* 注意事项 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("注意事项")}</ThemedText>
          <View style={[styles.card, styles.warningCard]}>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("恢复备份会按备份内容增量更新本地数据")}</ThemedText>
            </View>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                 {t("备份文件包含当前设备中的票据和图片")}</ThemedText>
            </View>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("数据较多时备份时间会较长，请耐心等待")}</ThemedText>
            </View>
            <View style={[styles.warningItem, { borderBottomWidth: 0 }]}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("建议定期备份并保存到多个位置")}</ThemedText>
            </View>
          </View>
        </View>

        {/* Web端提示 */}
        {Platform.OS === 'web' && (
          <View style={[styles.card, { backgroundColor: theme.accentSoft }]}>
            <ThemedText variant="small" color={theme.textSecondary}>
              {t("Web端备份文件将下载到浏览器默认下载目录")}</ThemedText>
          </View>
        )}
      </ScrollView>

      <BackupScopeModal
        visible={exportFlow.showScopeModal}
        onClose={() => exportFlow.setShowScopeModal(false)}
        selectedTimeRange={exportFlow.selectedTimeRange}
        onSelectTimeRange={exportFlow.setSelectedTimeRange}
        selectedTicketIds={selectedTicketIds}
        invalidTicketSelection={invalidTicketSelection}
        totalImages={totalImages}
        onConfirm={() => void exportFlow.handleExportWithScope('local', exportFlow.selectedTimeRange)}
        theme={theme}
        styles={styles}
      />

      <BackupResultModal
        visible={resultVisible}
        result={resultData}
        canUpload={Boolean(webDav.pendingUpload && !webDav.pendingUpload.stateUnknown)}
        onClose={closeResultModal}
        onUpload={() => void exportFlow.handleUploadPendingWebDav()}
        theme={theme}
        styles={styles}
      />

      <RestoreConfirmationModal
        visible={restoreFlow.restoreConfirmation !== null}
        ticketCount={restoreFlow.restoreConfirmation?.backupData.tickets.length ?? 0}
        imageCount={restoreFlow.restoreConfirmation?.manifest.imageCount ?? 0}
        isPlain={restoreFlow.restoreConfirmation?.isPlain ?? false}
        onCancel={restoreFlow.cancelRestoreConfirmation}
        onConfirm={restoreFlow.submitRestoreConfirmation}
        theme={theme}
        styles={styles}
      />

      <ImportPasswordModal
        visible={restoreFlow.showImportPasswordModal}
        fileName={restoreFlow.pendingImportFileName}
        password={restoreFlow.importPassword}
        submitting={restoreFlow.importSubmitting}
        onChangePassword={restoreFlow.setImportPassword}
        onCancel={restoreFlow.cancelPendingImport}
        onConfirm={() => void restoreFlow.handleConfirmImportPassword()}
        theme={theme}
        styles={styles}
      />
    </Screen>
  );
}
