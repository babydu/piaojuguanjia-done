import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import Toast from 'react-native-toast-message';
import { useTheme, type ThemeMode } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { Button, Card, EmptyState, ListRow, TextField } from '@/components/ui';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, Spacing, type Theme } from '@/constants/theme';
import { unifiedStorageService, type LocalSettings } from '@/services/local-storage';
import { validateWebDavConfig } from '@/services/backup/WebDavBackupService';
import { validateUserApiKey, validateUserLlmConfig } from '@/services/ai/UserAiService';
import { getEndpointCredential, removeCredential, saveEndpointCredential } from '@/services/security/SecureCredentialStore';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { openUpdateDownload, checkForUpdate, type UpdateInfo } from '@/services/updateCheck';
import { useI18n } from '@/contexts/I18nProvider';
import type { AppLanguage } from '@/i18n';
import type { UserLlmConfig, WebDavBackupConfig } from '@/services/local-storage/types';
import appPackage from '../../package.json';

const DEFAULT_WEBDAV = {
  enabled: false,
  serverUrl: '',
  username: '',
  remotePath: '/ticketkeeper',
  uploadAfterLocalBackup: false,
  autoBackupOnLaunch: true,
  autoBackupMinimumHours: 24,
};
const DEFAULT_LLM: UserLlmConfig = { enabled: false, baseUrl: '', model: '', timeoutMs: 40_000, vision: { enabled: false } };

/** 版本号兜底取自 package.json，避免再出现写死的旧版本号。 */
const APP_VERSION = Constants.expoConfig?.version ?? appPackage.version;

export default function SettingsScreen() {
  const { theme, isDark, themeMode } = useTheme();
  const { t, language, setLanguage } = useI18n();
  const router = useSafeRouter();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [settings, setSettings] = useState<LocalSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const loadRequestRef = useRef(0);
  const tRef = useRef(t);
  tRef.current = t;
  const [webDavPassword, setWebDavPassword] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [hasWebDavPassword, setHasWebDavPassword] = useState(false);
  const [hasLlmApiKey, setHasLlmApiKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);

  const THEME_MODE_LABEL: Record<ThemeMode, string> = {
    light: t("浅色"),
    dark: t("夜间"),
    system: t("跟随系统"),
  };
  const LANGUAGE_OPTIONS: Array<{ key: AppLanguage; label: string }> = [
    { key: 'zh-CN', label: t("简体中文") },
    { key: 'zh-TW', label: t("繁體中文") },
    { key: 'en', label: 'English' },
  ];

  const handleLanguageChange = async (next: AppLanguage) => {
    await setLanguage(next);
  };

  const loadSettings = useCallback(async () => {
    const requestId = ++loadRequestRef.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      await unifiedStorageService.initialize();
      const current = await unifiedStorageService.getSettings();
      const [savedWebDavPassword, savedLlmKey] = await Promise.all([
        current.webdav?.serverUrl ? getEndpointCredential('webdav-password', current.webdav.serverUrl) : Promise.resolve(null),
        current.llm?.baseUrl ? getEndpointCredential('llm-api-key', current.llm.baseUrl) : Promise.resolve(null),
      ]);
      if (requestId !== loadRequestRef.current) return;
      setSettings({
        ...current,
        webdav: current.webdav ?? DEFAULT_WEBDAV,
        llm: current.llm ? { ...current.llm, vision: { enabled: current.llm.vision?.enabled === true } } : DEFAULT_LLM,
      });
      setHasWebDavPassword(Boolean(savedWebDavPassword));
      setHasLlmApiKey(Boolean(savedLlmKey));
      // 重新聚焦或重试时保留用户尚未保存的密码输入。
    } catch (error) {
      if (requestId !== loadRequestRef.current) return;
      const message = error instanceof Error ? error.message : '无法加载本地设置';
      setLoadError(message);
      Toast.show({ type: 'error', text1: tRef.current(message) });
    } finally {
      if (requestId === loadRequestRef.current) setIsLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void loadSettings();
    return () => { loadRequestRef.current += 1; };
  }, [loadSettings]));

  useEffect(() => {
    let cancelled = false;
    void checkForUpdate().then((info) => {
      if (!cancelled) setUpdateInfo(info);
    });
    return () => { cancelled = true; };
  }, []);

  const updateWebDav = (value: Partial<WebDavBackupConfig>) => setSettings((current) => current ? { ...current, webdav: { ...current.webdav!, ...value } } : current);
  const updateLlm = (value: Partial<UserLlmConfig>) => setSettings((current) => current ? { ...current, llm: { ...current.llm!, ...value } } : current);

  const saveSettings = async () => {
    if (!settings?.webdav || !settings.llm) return;
    setSaving(true);
    try {
      const webdav = settings.webdav.enabled ? validateWebDavConfig(settings.webdav) : settings.webdav;
      const normalizedLlm = { ...settings.llm, vision: { enabled: settings.llm.vision?.enabled === true } };
      const llm = normalizedLlm.enabled ? validateUserLlmConfig(normalizedLlm) : normalizedLlm;
      const savedLlmApiKey = llmApiKey ? validateUserApiKey(llmApiKey, 'LLM') : '';
      const [boundWebDavPassword, boundLlmApiKey] = await Promise.all([
        webdav.enabled ? getEndpointCredential('webdav-password', webdav.serverUrl) : Promise.resolve(null),
        llm.enabled ? getEndpointCredential('llm-api-key', llm.baseUrl) : Promise.resolve(null),
      ]);
      if (webdav.enabled && !webDavPassword && !boundWebDavPassword) throw new Error(t("请填写 WebDAV 密码"));
      if (llm.enabled && !savedLlmApiKey && !boundLlmApiKey) throw new Error(t("请填写 LLM API Key"));

      await Promise.all([
        webdav.enabled ? (webDavPassword ? saveEndpointCredential('webdav-password', webdav.serverUrl, webDavPassword) : Promise.resolve()) : removeCredential('webdav-password'),
        llm.enabled ? (savedLlmApiKey ? saveEndpointCredential('llm-api-key', llm.baseUrl, savedLlmApiKey) : Promise.resolve()) : removeCredential('llm-api-key'),
      ]);
      await unifiedStorageService.updateSettings({
        storageMode: 'local-only',
        cloudBackup: false,
        allowPrivateCloudStorage: false,
        webdav,
        llm,
      });
      setSettings((current) => current ? { ...current, webdav, llm } : current);
      setHasWebDavPassword(webdav.enabled ? Boolean(webDavPassword) || hasWebDavPassword : false);
      setHasLlmApiKey(llm.enabled ? Boolean(savedLlmApiKey) || hasLlmApiKey : false);
      setWebDavPassword('');
      setLlmApiKey('');
      Toast.show({ type: 'success', text1: t("本地设置已保存") });
    } catch (error) {
      Toast.show({ type: 'error', text1: error instanceof Error ? t(error.message) : t("保存失败") });
    } finally {
      setSaving(false);
    }
  };

  const renderToggle = (label: string, value: boolean, onChange: (value: boolean) => void) => (
    <ListRow
      title={label}
      last
      right={(
        <Switch
          value={value}
          onValueChange={onChange}
          accessibilityLabel={label}
          accessibilityState={{ checked: value }}
          trackColor={{ false: theme.border, true: theme.accent }}
          thumbColor={theme.backgroundDefault}
        />
      )}
    />
  );

  if (!settings?.webdav || !settings.llm) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("设置")} />
        {loadError ? (
          <View style={styles.loading}>
            <EmptyState
              icon="triangle-exclamation"
              title={t(loadError)}
              description={t("请稍后重试")}
              actionLabel={t("重试")}
              onAction={() => { void loadSettings(); }}
            />
          </View>
        ) : (
          <View style={styles.loading}><ActivityIndicator color={theme.accent} /></View>
        )}
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("设置")} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View>
          {loadError && (
            <View style={styles.errorBanner}>
              <ThemedText variant="small" color={theme.error} style={styles.errorText}>{t(loadError)}</ThemedText>
              <Button label={t("重试")} onPress={() => { void loadSettings(); }} variant="ghost" size="sm" disabled={isLoading} />
            </View>
          )}

          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("外观")}</ThemedText>
          <Card padding={0} style={styles.group}>
            <ListRow
              icon="palette"
              iconColor={theme.accent}
              title={t("主题换肤")}
              subtitle={t("主题模式与强调色")}
              value={THEME_MODE_LABEL[themeMode]}
              onPress={() => router.push('/themes')}
              last
            />
          </Card>

          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t('语言')}</ThemedText>
          <Card padding={0} style={styles.group}>
            <ListRow title={t('选择应用语言')} subtitle={t('语言切换即时生效')} last showChevron={false} />
            <View style={styles.segmentRow}>
              {LANGUAGE_OPTIONS.map(option => {
                const selected = language === option.key;
                return (
                  <PressableScale
                    key={option.key}
                    style={[styles.segment, selected && styles.segmentSelected]}
                    onPress={() => { void handleLanguageChange(option.key); }}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={option.label}
                  >
                    <ThemedText variant="smallMedium" color={selected ? theme.accent : theme.textSecondary}>
                      {option.label}
                    </ThemedText>
                  </PressableScale>
                );
              })}
            </View>
          </Card>

          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("数据")}</ThemedText>
          <Card padding={0} style={styles.group}>
            <ListRow
              icon="mobile-screen-button"
              title={t("本地优先")}
              subtitle={t("票据仅保存在当前设备")}
              showChevron={false}
            />
            <ListRow
              icon="list-check"
              title={t("票据字段")}
              subtitle={t("管理金额以外的自定义字段")}
              onPress={() => router.push('/ticket-fields')}
            />
            <ListRow
              icon="lock"
              title={t("隐私箱密码")}
              subtitle={t("使用设备安全存储验证")}
              onPress={() => router.push('/privacy-password')}
              last
            />
          </Card>

          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("WebDAV 备份")}</ThemedText>
          <Card padding={0} style={styles.group}>
            {renderToggle(t("启用 WebDAV 备份"), settings.webdav.enabled, (enabled) => updateWebDav({ enabled }))}
            <TextField label={t("服务器地址")} value={settings.webdav.serverUrl} onChangeText={(serverUrl) => updateWebDav({ serverUrl })} placeholder="https://dav.example.com" style={styles.field} />
            <TextField label={t("用户名")} value={settings.webdav.username} onChangeText={(username) => updateWebDav({ username })} style={styles.field} />
            <TextField label={t("密码")} value={webDavPassword} onChangeText={setWebDavPassword} placeholder={hasWebDavPassword ? t("已配置，留空保持不变") : undefined} secureTextEntry style={styles.field} />
            <TextField label={t("备份目录")} value={settings.webdav.remotePath} onChangeText={(remotePath) => updateWebDav({ remotePath })} placeholder="/ticketkeeper" style={styles.field} />
            {renderToggle(t("本地备份后自动上传"), settings.webdav.uploadAfterLocalBackup, (uploadAfterLocalBackup) => updateWebDav({ uploadAfterLocalBackup }))}
            {renderToggle(t("打开备份页时提醒"), settings.webdav.autoBackupOnLaunch, (autoBackupOnLaunch) => updateWebDav({ autoBackupOnLaunch }))}
          </Card>

          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("LLM 服务")}</ThemedText>
          <Card padding={0} style={styles.group}>
            {renderToggle(t("启用用户 LLM"), settings.llm.enabled, (enabled) => {
              if (!enabled) {
                updateLlm({ enabled: false });
                return;
              }
              Alert.alert(
                t("启用第三方大模型服务"),
                t("启用后，OCR 文本与表单内容会发送到您在下方自行配置的第三方接口；数据如何处理与留存由该服务商决定，不经过票夹管家的服务器。私密票据不会发送。是否继续？"),
                [
                  { text: t("取消"), style: 'cancel' },
                  { text: t("我已了解，启用"), onPress: () => updateLlm({ enabled: true }) },
                ],
              );
            })}
            <TextField label={t("OpenAI 兼容地址")} value={settings.llm.baseUrl} onChangeText={(baseUrl) => updateLlm({ baseUrl })} placeholder="https://api.example.com/v1" style={styles.field} />
            <ThemedText variant="caption" color={theme.textMuted} style={styles.hint}>{t("填写 API 根地址，例如 https://api.example.com/v1，也支持直接填写 /chat/completions 地址。")}</ThemedText>
            <TextField label={t("模型名称")} value={settings.llm.model} onChangeText={(model) => updateLlm({ model })} placeholder="model-name" style={styles.field} />
            <TextField label="API Key" value={llmApiKey} onChangeText={setLlmApiKey} placeholder={hasLlmApiKey ? t("已配置，留空保持不变") : undefined} secureTextEntry style={styles.field} />
            {renderToggle(t("启用云端多模态识别"), settings.llm.vision?.enabled === true, (enabled) => updateLlm({ vision: { enabled } }))}
            <ThemedText variant="caption" color={theme.textMuted} style={styles.hint}>{t("默认关闭。启用后，每次识别仍会单独确认；票据图片和已有文字将发送到您配置的服务商。私密票据禁止上传图片。")}</ThemedText>
            <ThemedText variant="caption" color={theme.textMuted} style={styles.hint}>{t("开启多模态识别需要配置支持图片输入的云端多模态大模型，不能仅使用文本大模型。")}</ThemedText>
            <ThemedText variant="caption" color={theme.textMuted} style={styles.hint}>{t("启用后，主识别流程不再运行本地 OCR；只有主动选择“使用本地 OCR”或使用私密票据时才会运行本地 OCR。")}</ThemedText>
          </Card>

          <Button
            label={t("保存本地设置")}
            onPress={() => { void saveSettings(); }}
            loading={saving}
            size="lg"
            fullWidth
            style={styles.saveButton}
          />
        </View>

        {/* 关于固定在页面最下方 */}
        <View style={styles.aboutSection}>
          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("关于")}</ThemedText>
          <Card padding={0} style={styles.group}>
            <ListRow title={t("版本")} subtitle={APP_VERSION} showChevron={false} />
            {updateInfo && (
              <ListRow
                title={t("发现新版本 {version}", { version: updateInfo.version })}
                subtitle={t("点击下载更新")}
                onPress={() => { void openUpdateDownload(updateInfo).catch(() => undefined); }}
              />
            )}
            <View style={styles.noteRow}>
              <ThemedText variant="body" color={theme.textPrimary}>{t("数据处理说明")}</ThemedText>
              <ThemedText variant="caption" color={theme.textMuted}>{t("本地 OCR 不上传图片；文字 LLM 发送 OCR 与表单文字；云端多模态仅在启用并逐次确认后发送图片。")}</ThemedText>
            </View>
            <ListRow title={t("隐私政策")} subtitle={t("了解我们如何处理您的数据")} onPress={() => router.push('/privacy-policy')} />
            <ListRow title={t("用户协议")} subtitle={t("查看服务使用条款")} onPress={() => router.push('/user-agreement')} last />
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

function createStyles(theme: Theme) {
  return StyleSheet.create({
    content: { padding: Spacing.lg, paddingBottom: Spacing["4xl"], flexGrow: 1 },
    loading: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: Spacing["2xl"] },
    errorBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.md,
      padding: Spacing.md,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.errorSoft,
    },
    errorText: { flex: 1 },
    aboutSection: { marginTop: 'auto', paddingTop: Spacing.xl },
    sectionTitle: { marginTop: Spacing.xl, marginBottom: Spacing.sm },
    group: { paddingHorizontal: Spacing.lg, paddingVertical: Spacing.xs },
    noteRow: { paddingVertical: Spacing.md, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.divider },
    field: { paddingVertical: Spacing.sm },
    hint: { paddingBottom: Spacing.sm },
    segmentRow: { flexDirection: 'row', gap: Spacing.sm, paddingVertical: Spacing.md },
    segment: {
      flex: 1,
      minHeight: 40,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: BorderRadius.md,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.backgroundTertiary,
    },
    segmentSelected: {
      backgroundColor: theme.accentSoft,
      borderColor: theme.accent,
    },
    saveButton: { marginTop: Spacing["2xl"], marginBottom: Spacing.lg },
  });
}
