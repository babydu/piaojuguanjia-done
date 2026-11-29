import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { createStyles } from './styles';
import { getPrivacyPasswordStatus, setPrivacyPassword } from '@/services/security/PrivacyPasswordService';

export default function PrivacyPasswordScreen() {
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordHint, setPasswordHint] = useState('');
  const [hasPassword, setHasPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    getPrivacyPasswordStatus()
      .then((status) => {
        setHasPassword(status.hasPassword);
        setPasswordHint(status.hint ?? '');
      })
      .catch(() => Toast.show({ type: 'error', text1: '无法读取隐私箱配置' }));
  }, []);

  const handleSubmit = async () => {
    Keyboard.dismiss();
    if (hasPassword && !currentPassword) {
      Toast.show({ type: 'error', text1: '请输入当前密码' });
      return;
    }
    if (newPassword !== confirmPassword) {
      Toast.show({ type: 'error', text1: '两次输入的密码不一致' });
      return;
    }

    setIsLoading(true);
    try {
      await setPrivacyPassword(newPassword, { currentPassword, hint: passwordHint });
      Toast.show({ type: 'success', text1: hasPassword ? '密码已修改' : '密码设置成功' });
      router.back();
    } catch (error) {
      Toast.show({ type: 'error', text1: error instanceof Error ? error.message : '保存失败' });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={hasPassword ? '修改密码' : '设置密码'} />
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.iconContainer}>
          <FontAwesome6 name="lock" size={40} color={theme.primary} />
        </View>
        <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>
          密码仅保存在当前设备的安全存储中。
        </ThemedText>
        <View style={styles.warningBox}>
          <FontAwesome6 name="circle-exclamation" size={16} color="#F59E0B" />
          <ThemedText variant="small" color="#F59E0B" style={styles.warningText}>
            请妥善保管密码，设备本地密码无法通过短信找回。
          </ThemedText>
        </View>
        <View style={styles.form}>
          {hasPassword && (
            <View style={styles.inputGroup}>
              <ThemedText variant="small" color={theme.textMuted} style={styles.label}>当前密码</ThemedText>
              <TextInput style={styles.input} placeholder="请输入当前密码" placeholderTextColor={theme.textMuted} secureTextEntry value={currentPassword} onChangeText={setCurrentPassword} />
            </View>
          )}
          <View style={styles.inputGroup}>
            <ThemedText variant="small" color={theme.textMuted} style={styles.label}>新密码</ThemedText>
            <TextInput style={styles.input} placeholder="请输入新密码（12-128 位）" placeholderTextColor={theme.textMuted} secureTextEntry value={newPassword} onChangeText={setNewPassword} />
          </View>
          <View style={styles.inputGroup}>
            <ThemedText variant="small" color={theme.textMuted} style={styles.label}>确认密码</ThemedText>
            <TextInput style={styles.input} placeholder="请再次输入新密码" placeholderTextColor={theme.textMuted} secureTextEntry value={confirmPassword} onChangeText={setConfirmPassword} />
          </View>
          <View style={styles.inputGroup}>
            <ThemedText variant="small" color={theme.textMuted} style={styles.label}>密码提示语（选填）</ThemedText>
            <TextInput style={styles.input} placeholder="设置提示语帮助回忆密码" placeholderTextColor={theme.textMuted} value={passwordHint} onChangeText={setPasswordHint} maxLength={100} />
          </View>
        </View>
        <TouchableOpacity style={[styles.button, isLoading && styles.buttonDisabled]} onPress={handleSubmit} disabled={isLoading}>
          {isLoading ? <ActivityIndicator color={theme.buttonPrimaryText} /> : <ThemedText style={styles.buttonText}>{hasPassword ? '保存修改' : '设置密码'}</ThemedText>}
        </TouchableOpacity>
      </ScrollView>
    </Screen>
  );
}
