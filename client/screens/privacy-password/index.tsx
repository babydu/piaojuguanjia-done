import { useI18n } from '@/contexts/I18nProvider';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard, ScrollView, Switch, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { Button, TextField } from '@/components/ui';
import { IconSize } from '@/constants/theme';
import { createStyles } from './styles';
import {
  getPrivacyPasswordStatus,
  getPrivacyPasswordRuleError,
  setPrivacyPassword,
  PRIVACY_PASSWORD_HINT_MAX_LENGTH,
  PRIVACY_PASSWORD_MAX_LENGTH,
  PRIVACY_PASSWORD_MIN_LENGTH,
} from '@/services/security/PrivacyPasswordService';
import {
  disablePrivacyBiometricUnlock,
  enablePrivacyBiometricUnlock,
  getPrivacyBiometricState,
} from '@/services/security/PrivacyBiometricService';

export default function PrivacyPasswordScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordHint, setPasswordHint] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // 首次提交前不打扰用户；提交后改为字段级内联错误。
  const [submitted, setSubmitted] = useState(false);
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);

  const refreshBiometricState = useCallback(async () => {
    try {
      const state = await getPrivacyBiometricState();
      setBiometricSupported(state.supported);
      setBiometricEnabled(state.enabled);
    } catch {
      setBiometricSupported(false);
      setBiometricEnabled(false);
    }
  }, []);

  useEffect(() => {
    getPrivacyPasswordStatus()
      .then((status) => {
        setHasPassword(status.hasPassword);
        setPasswordHint(status.hint ?? '');
      })
      .catch(() => Toast.show({ type: 'error', text1: t("无法读取隐私箱配置") }));
    void refreshBiometricState();
  }, [t, refreshBiometricState]);

  // 从系统生物识别设置返回或修改密码后回到本页时，同步最新的硬件可用性与开关状态。
  useFocusEffect(useCallback(() => {
    void refreshBiometricState();
  }, [refreshBiometricState]));

  const handleToggleBiometric = async (nextEnabled: boolean) => {
    if (biometricBusy) return;
    setBiometricBusy(true);
    try {
      if (!nextEnabled) {
        try {
          await disablePrivacyBiometricUnlock();
          setBiometricEnabled(false);
          Toast.show({ type: 'success', text1: t("已关闭生物识别解锁") });
        } catch {
          Toast.show({ type: 'error', text1: t("无法关闭生物识别解锁") });
        }
        await refreshBiometricState();
        return;
      }

      const result = await enablePrivacyBiometricUnlock({
        promptMessage: t("验证生物识别以启用隐私箱解锁"),
        cancelLabel: t("取消"),
      });
      if (result.success) {
        setBiometricEnabled(true);
        Toast.show({ type: 'success', text1: t("已开启生物识别解锁") });
        return;
      }
      if (result.reason === 'cancelled') return;
      if (result.reason === 'unavailable') {
        Toast.show({ type: 'info', text1: t("当前设备不支持或未录入安全生物识别") });
      } else if (result.reason === 'lockout') {
        Toast.show({ type: 'error', text1: t("生物识别已暂时锁定，请使用密码解锁") });
      } else {
        Toast.show({ type: 'error', text1: t("开启生物识别解锁失败") });
      }
      await refreshBiometricState();
    } finally {
      setBiometricBusy(false);
    }
  };

  const currentPasswordError = submitted && hasPassword && !currentPassword
    ? t("请输入当前密码")
    : null;
  const newPasswordRuleError = getPrivacyPasswordRuleError(newPassword);
  const newPasswordError = submitted && newPasswordRuleError ? t(newPasswordRuleError) : null;
  const confirmPasswordError = submitted && newPassword !== confirmPassword
    ? t("两次输入的密码不一致")
    : null;

  const handleSubmit = async () => {
    Keyboard.dismiss();
    setSubmitted(true);
    if (hasPassword && !currentPassword) return;
    if (getPrivacyPasswordRuleError(newPassword)) return;
    if (newPassword !== confirmPassword) return;

    setIsLoading(true);
    try {
      await setPrivacyPassword(newPassword, { currentPassword, hint: passwordHint });
      Toast.show({ type: 'success', text1: hasPassword ? t("密码已修改") : t("密码设置成功") });
      router.back();
    } catch (error) {
      Toast.show({ type: 'error', text1: error instanceof Error ? t(error.message) : t("保存失败") });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={hasPassword ? t("修改密码") : t("设置密码")} />
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={[styles.iconContainer, { backgroundColor: theme.accentSoft }]}>
          <FontAwesome6 name="lock" size={IconSize["2xl"]} color={theme.accent} />
        </View>
        <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>
          {t("密码仅保存在当前设备的安全存储中。")}
        </ThemedText>
        <View style={[styles.warningBox, { backgroundColor: theme.warningSoft }]}>
          <FontAwesome6 name="circle-exclamation" size={IconSize.md} color={theme.warning} />
          <ThemedText variant="small" color={theme.warning} style={styles.warningText}>
            {t("请妥善保管密码，设备本地密码无法通过短信找回。")}
          </ThemedText>
        </View>
        <View style={styles.form}>
          {hasPassword && (
            <TextField
              label={t("当前密码")}
              value={currentPassword}
              onChangeText={setCurrentPassword}
              placeholder={t("请输入当前密码")}
              secureTextEntry
              error={currentPasswordError}
              style={styles.field}
            />
          )}
          <TextField
            label={t("新密码")}
            value={newPassword}
            onChangeText={setNewPassword}
            placeholder={t("请输入新密码（{min}-{max} 位）", {
              min: PRIVACY_PASSWORD_MIN_LENGTH,
              max: PRIVACY_PASSWORD_MAX_LENGTH,
            })}
            secureTextEntry
            error={newPasswordError}
            style={styles.field}
          />
          <TextField
            label={t("确认密码")}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            placeholder={t("请再次输入新密码")}
            secureTextEntry
            error={confirmPasswordError}
            style={styles.field}
          />
          <TextField
            label={t("密码提示语（选填）")}
            value={passwordHint}
            onChangeText={setPasswordHint}
            placeholder={t("设置提示语帮助回忆密码")}
            maxLength={PRIVACY_PASSWORD_HINT_MAX_LENGTH}
            style={styles.field}
          />
          <ThemedText variant="caption" color={theme.textMuted} style={styles.hintCount}>
            {passwordHint.length}/{PRIVACY_PASSWORD_HINT_MAX_LENGTH}
          </ThemedText>
        </View>
        {hasPassword && (
          <View style={[styles.biometricCard, { backgroundColor: theme.backgroundTertiary }]}>
            <View style={styles.biometricInfo}>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("启用生物识别解锁")}
              </ThemedText>
              <ThemedText variant="small" color={theme.textMuted} style={styles.biometricDesc}>
                {biometricSupported
                  ? t("使用指纹或面容快速解锁隐私箱；密码仍可作为备用方式。")
                  : t("当前设备不支持或未录入安全生物识别")}
              </ThemedText>
            </View>
            <Switch
              value={biometricEnabled}
              onValueChange={(value) => { void handleToggleBiometric(value); }}
              disabled={!biometricSupported || biometricBusy}
              accessibilityLabel={t("启用生物识别解锁")}
            />
          </View>
        )}
        <Button
          label={hasPassword ? t("保存修改") : t("设置密码")}
          onPress={() => { void handleSubmit(); }}
          size="lg"
          fullWidth
          loading={isLoading}
        />
      </ScrollView>
    </Screen>
  );
}
