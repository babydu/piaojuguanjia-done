import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Switch, TextInput, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Constants from 'expo-constants';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme, type ThemeMode } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { unifiedStorageService, type LocalSettings } from '@/services/local-storage';
import { validateWebDavConfig } from '@/services/backup/WebDavBackupService';
import { validateUserApiKey, validateUserLlmConfig } from '@/services/ai/UserAiService';
import { getEndpointCredential, removeCredential, saveEndpointCredential } from '@/services/security/SecureCredentialStore';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useI18n } from '@/contexts/I18nProvider';
import type { AppLanguage } from '@/i18n';
import type { Theme } from '@/constants/theme';
import type { UserLlmConfig, WebDavBackupConfig } from '@/services/local-storage/types';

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

export default function SettingsScreen() {
  const { theme, isDark, themeMode, setThemeMode } = useTheme();
  const { t, language, setLanguage } = useI18n();
  const router = useSafeRouter();
  const styles = createStyles(theme);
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

  const THEME_OPTIONS: { key: ThemeMode; label: string; icon: 'sun' | 'moon' | 'circle-half-stroke' }[] = [
    { key: 'light', label: t("浅色"), icon: 'sun' },
    { key: 'dark', label: t("夜间"), icon: 'moon' },
    { key: 'system', label: t("跟随系统"), icon: 'circle-half-stroke' },
  ];
  const LANGUAGE_OPTIONS: Array<{ key: AppLanguage; label: string }> = [
    { key: 'zh-CN', label: t("简体中文") },
    { key: 'zh-TW', label: t("繁體中文") },
    { key: 'en', label: 'English' },
  ];

  const handleLanguageChange = async (next: AppLanguage) => {
    await setLanguage(next);
  };

  const handleThemeModeChange = async (mode: ThemeMode) => {
    await setThemeMode(mode);
    const label = THEME_OPTIONS.find(o => o.key === mode)?.label;
    Toast.show({ type: 'success', text1: t("已切换到{name}主题", { name: label ?? '' }) });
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

  if (!settings?.webdav || !settings.llm) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("设置")} />
        {loadError ? (
          <View style={styles.loading}>
            <ThemedText variant="body" color={theme.error}>{t(loadError)}</ThemedText>
            <TouchableOpacity style={styles.retryButton} onPress={() => void loadSettings()} disabled={isLoading} accessibilityRole="button" accessibilityLabel={t("重试")}>
              <ThemedText variant="bodyMedium" color={theme.buttonPrimaryText}>{t("重试")}</ThemedText>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.loading}><ActivityIndicator color={theme.primary} /></View>
        )}
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("设置")} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View>
        {loadError && (
          <View style={styles.errorBanner}>
            <ThemedText variant="small" color={theme.error} style={styles.errorText}>{t(loadError)}</ThemedText>
            <TouchableOpacity onPress={() => void loadSettings()} disabled={isLoading} accessibilityRole="button" accessibilityLabel={t("重试")}>
              <ThemedText variant="smallMedium" color={theme.primary}>{t("重试")}</ThemedText>
            </TouchableOpacity>
          </View>
        )}
        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t("外观")}</ThemedText>
        <View style={styles.group}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <ThemedText variant="body" color={theme.textPrimary}>{t("夜间（黑色）主题")}</ThemedText>
              <ThemedText variant="small" color={theme.textMuted}>{t("切换为深色背景，夜间使用更护眼")}</ThemedText>
            </View>
          </View>
          <View style={styles.themeRow}>
            {THEME_OPTIONS.map((option) => {
              const selected = themeMode === option.key;
              return (
                <TouchableOpacity
                  key={option.key}
                  style={[
                    styles.themeChip,
                    selected && { backgroundColor: theme.primary, borderColor: theme.primary },
                  ]}
                  onPress={() => handleThemeModeChange(option.key)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={option.label}
                >
                  <FontAwesome6
                    name={option.icon}
                    size={14}
                    color={selected ? theme.buttonPrimaryText : theme.textSecondary}
                  />
                  <ThemedText
                    variant="smallMedium"
                    color={selected ? theme.buttonPrimaryText : theme.textSecondary}
                  >
                    {option.label}
                  </ThemedText>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t('语言')}</ThemedText>
        <View style={styles.group}>
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <ThemedText variant="body" color={theme.textPrimary}>{t('选择应用语言')}</ThemedText>
              <ThemedText variant="small" color={theme.textMuted}>{t('语言切换即时生效')}</ThemedText>
            </View>
          </View>
          <View style={styles.themeRow}>
            {LANGUAGE_OPTIONS.map(option => {
              const selected = language === option.key;
              return (
                <TouchableOpacity
                  key={option.key}
                  style={[styles.themeChip, selected && { backgroundColor: theme.primary, borderColor: theme.primary }]}
                  onPress={() => handleLanguageChange(option.key)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={option.label}
                >
                  <ThemedText variant="smallMedium" color={selected ? theme.buttonPrimaryText : theme.textSecondary}>
                    {option.label}
                  </ThemedText>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t("数据")}</ThemedText>
        <View style={styles.group}>
          <View style={styles.row}><View><ThemedText variant="body" color={theme.textPrimary}>{t("本地优先")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{t("票据仅保存在当前设备")}</ThemedText></View><FontAwesome6 name="mobile-screen-button" size={18} color={theme.primary} /></View>
          <TouchableOpacity style={styles.row} onPress={() => router.push('/privacy-password')}><View><ThemedText variant="body" color={theme.textPrimary}>{t("隐私箱密码")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{t("使用设备安全存储验证")}</ThemedText></View><FontAwesome6 name="chevron-right" size={14} color={theme.textMuted} /></TouchableOpacity>
        </View>

        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t("WebDAV 备份")}</ThemedText>
        <View style={styles.group}>
          <Toggle label={t("启用 WebDAV 备份")} value={settings.webdav.enabled} onChange={(enabled) => updateWebDav({ enabled })} theme={theme} />
          <Field label={t("服务器地址")} value={settings.webdav.serverUrl} onChangeText={(serverUrl) => updateWebDav({ serverUrl })} placeholder="https://dav.example.com" theme={theme} />
          <Field label={t("用户名")} value={settings.webdav.username} onChangeText={(username) => updateWebDav({ username })} theme={theme} />
          <Field label={t("密码")} value={webDavPassword} onChangeText={setWebDavPassword} placeholder={hasWebDavPassword ? t("已配置，留空保持不变") : undefined} secureTextEntry theme={theme} />
          <Field label={t("备份目录")} value={settings.webdav.remotePath} onChangeText={(remotePath) => updateWebDav({ remotePath })} placeholder="/ticketkeeper" theme={theme} />
          <Toggle label={t("本地备份后自动上传")} value={settings.webdav.uploadAfterLocalBackup} onChange={(uploadAfterLocalBackup) => updateWebDav({ uploadAfterLocalBackup })} theme={theme} />
           <Toggle label={t("打开备份页时提醒")} value={settings.webdav.autoBackupOnLaunch} onChange={(autoBackupOnLaunch) => updateWebDav({ autoBackupOnLaunch })} theme={theme} />
        </View>

        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t("LLM 服务")}</ThemedText>
        <View style={styles.group}>
          <Toggle label={t("启用用户 LLM")} value={settings.llm.enabled} onChange={(enabled) => updateLlm({ enabled })} theme={theme} />
          <Field label={t("OpenAI 兼容地址")} value={settings.llm.baseUrl} onChangeText={(baseUrl) => updateLlm({ baseUrl })} placeholder="https://api.example.com/v1" theme={theme} />
          <ThemedText variant="small" color={theme.textMuted}>{t("填写 API 根地址，例如 https://api.example.com/v1，也支持直接填写 /chat/completions 地址。")}</ThemedText>
          <Field label={t("模型名称")} value={settings.llm.model} onChangeText={(model) => updateLlm({ model })} placeholder="model-name" theme={theme} />
          <Field label="API Key" value={llmApiKey} onChangeText={setLlmApiKey} placeholder={hasLlmApiKey ? t("已配置，留空保持不变") : undefined} secureTextEntry theme={theme} />
          <Toggle label={t("启用云端多模态识别")} value={settings.llm.vision?.enabled === true} onChange={(enabled) => updateLlm({ vision: { enabled } })} theme={theme} />
          <ThemedText variant="small" color={theme.textMuted}>{t("默认关闭。启用后，每次识别仍会单独确认；票据图片和已有文字将发送到您配置的服务商。私密票据禁止上传图片。")}</ThemedText>
          <ThemedText variant="small" color={theme.textMuted}>{t("开启多模态识别需要配置支持图片输入的云端多模态大模型，不能仅使用文本大模型。")}</ThemedText>
          <ThemedText variant="small" color={theme.textMuted}>{t("启用后，主识别流程不再运行本地 OCR；只有主动选择“使用本地 OCR”或使用私密票据时才会运行本地 OCR。")}</ThemedText>
        </View>
        <TouchableOpacity style={[styles.saveButton, saving && styles.saveButtonDisabled]} onPress={saveSettings} disabled={saving}>{saving ? <ActivityIndicator color={theme.buttonPrimaryText} /> : <ThemedText variant="bodyMedium" color={theme.buttonPrimaryText}>{t("保存本地设置")}</ThemedText>}</TouchableOpacity>
        </View>

        <View style={styles.aboutSection}>
        <ThemedText variant="small" color={theme.textMuted} style={styles.sectionTitle}>{t("关于")}</ThemedText>
        <View style={styles.group}>
          <View style={styles.row}><View style={{ flex: 1 }}><ThemedText variant="body" color={theme.textPrimary}>{t("版本")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{Constants.expoConfig?.version ?? '1.0.12'}</ThemedText></View></View>
          <View style={styles.row}><View style={{ flex: 1 }}><ThemedText variant="body" color={theme.textPrimary}>{t("数据处理说明")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{t("本地 OCR 不上传图片；文字 LLM 发送 OCR 与表单文字；云端多模态仅在启用并逐次确认后发送图片。")}</ThemedText></View></View>
          <TouchableOpacity style={styles.row} onPress={() => router.push('/privacy-policy')}><View><ThemedText variant="body" color={theme.textPrimary}>{t("隐私政策")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{t("了解我们如何处理您的数据")}</ThemedText></View><FontAwesome6 name="chevron-right" size={14} color={theme.textMuted} /></TouchableOpacity>
          <TouchableOpacity style={styles.row} onPress={() => router.push('/user-agreement')}><View><ThemedText variant="body" color={theme.textPrimary}>{t("用户协议")}</ThemedText><ThemedText variant="small" color={theme.textMuted}>{t("查看服务使用条款")}</ThemedText></View><FontAwesome6 name="chevron-right" size={14} color={theme.textMuted} /></TouchableOpacity>
        </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

function Toggle({ label, value, onChange, theme }: { label: string; value: boolean; onChange: (value: boolean) => void; theme: Theme }) {
  const { t } = useI18n();
  return <View style={styles.row}><ThemedText variant="body" color={theme.textPrimary}>{label}</ThemedText><Switch value={value} onValueChange={onChange} accessibilityLabel={label} accessibilityState={{ checked: value }} trackColor={{ false: theme.border, true: theme.primary }} /></View>;
}

function Field({ label, theme, ...props }: { label: string; theme: Theme; value: string; onChangeText: (value: string) => void; placeholder?: string; secureTextEntry?: boolean }) {
  const { t } = useI18n();
  return <View style={styles.field}><ThemedText variant="small" color={theme.textMuted}>{label}</ThemedText><TextInput style={[styles.input, { color: theme.textPrimary, borderColor: theme.borderLight, backgroundColor: theme.backgroundTertiary }]} placeholderTextColor={theme.textMuted} {...props} /></View>;
}

const styles = StyleSheet.create({
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  field: { gap: 6, paddingVertical: 8 },
  input: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
});

function createStyles(theme: Theme) {
  return StyleSheet.create({
    content: { padding: 16, paddingBottom: 40, flexGrow: 1 },
    loading: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16, padding: 24 },
    retryButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 24, borderRadius: 6, backgroundColor: theme.primary },
    errorBanner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 12, borderRadius: 6, backgroundColor: theme.error + '15' },
    errorText: { flex: 1 },
    aboutSection: { marginTop: 'auto', paddingTop: 20 },
    sectionTitle: { marginTop: 20, marginBottom: 8 },
    group: { backgroundColor: theme.backgroundDefault, borderRadius: 6, paddingHorizontal: 14, paddingVertical: 4 },
    row: styles.row,
    field: styles.field,
    input: styles.input,
    themeRow: { flexDirection: 'row', gap: 8, paddingVertical: 10 },
    themeChip: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 38, borderRadius: 6, borderWidth: 1, borderColor: theme.border },
    saveButton: { marginTop: 24, marginBottom: 16, minHeight: 48, borderRadius: 6, backgroundColor: theme.primary, alignItems: 'center', justifyContent: 'center' },
    saveButtonDisabled: { opacity: 0.6 },
  });
}
