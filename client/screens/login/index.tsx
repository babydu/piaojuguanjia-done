import React, { useState, useMemo } from 'react';
import {
  ScrollView,
  TextInput,
  TouchableOpacity,
  View,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useAuth } from '@/contexts/AuthContext';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { createStyles } from './styles';
import AsyncStorage from '@react-native-async-storage/async-storage';

const AGREEMENT_ACCEPTED_KEY = '@ticket_manager_agreement_accepted';

export default function LoginScreen() {
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const { login, sendVerificationCode, skipLogin, isLoading } = useAuth();

  // 短信验证码登录
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sentCode, setSentCode] = useState<string | null>(null); // 开发环境显示的验证码
  const [countdown, setCountdown] = useState(0);
  const [isSendingCode, setIsSendingCode] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  
  // 协议勾选状态
  const [agreementAccepted, setAgreementAccepted] = useState(false);

  // 检查本地是否已保存协议同意状态
  React.useEffect(() => {
    const checkAgreement = async () => {
      const accepted = await AsyncStorage.getItem(AGREEMENT_ACCEPTED_KEY);
      if (accepted === 'true') {
        setAgreementAccepted(true);
      }
    };
    checkAgreement();
  }, []);

  // 保存协议同意状态
  const handleAcceptAgreement = async () => {
    const newValue = !agreementAccepted;
    setAgreementAccepted(newValue);
    if (newValue) {
      await AsyncStorage.setItem(AGREEMENT_ACCEPTED_KEY, 'true');
    } else {
      await AsyncStorage.removeItem(AGREEMENT_ACCEPTED_KEY);
    }
  };

  // 发送验证码
  const handleSendCode = async () => {
    // 检查协议是否已勾选
    if (!agreementAccepted) {
      alert('请先阅读并同意用户协议和隐私政策');
      return;
    }
    
    const isPhoneValid = /^1[3-9]\d{9}$/.test(phone);
    if (!isPhoneValid || countdown > 0 || isSendingCode) return;

    setIsSendingCode(true);
    setSentCode(null); // 清除之前的验证码
    try {
      const result = await sendVerificationCode(phone);
      if (result.success) {
        setCountdown(60);
        const timer = setInterval(() => {
          setCountdown((prev) => {
            if (prev <= 1) {
              clearInterval(timer);
              return 0;
            }
            return prev - 1;
          });
        }, 1000);
        
        // 开发环境：如果后端返回了验证码，显示给用户
        // 后端返回 _devCode 字段用于开发调试
        if (result._devCode) {
          setSentCode(result._devCode);
          // 仅开发环境打印验证码，生产环境永不打印
          if (__DEV__) {
            console.log('[Login] 验证码:', result._devCode);
          }
        }
      } else {
        alert(result.error || '发送验证码失败');
      }
    } catch (error) {
      console.error('发送验证码失败:', error);
      alert('网络错误，请稍后重试');
    } finally {
      setIsSendingCode(false);
    }
  };

  // 短信验证码登录
  const handleSmsLogin = async () => {
    // 检查协议是否已勾选
    if (!agreementAccepted) {
      alert('请先阅读并同意用户协议和隐私政策');
      return;
    }
    
    const isPhoneValid = /^1[3-9]\d{9}$/.test(phone);
    const isCodeValid = /^\d{6}$/.test(code);
    if (!isPhoneValid || !isCodeValid || isLoggingIn) return;

    setIsLoggingIn(true);
    try {
      const result = await login(phone, code);
      if (result.success) {
        router.replace('/');
      } else {
        alert(result.error || '登录失败');
      }
    } catch (error) {
      console.error('登录失败:', error);
      alert('网络错误，请稍后重试');
    } finally {
      setIsLoggingIn(false);
    }
  };

  // 跳过登录（游客模式）
  const handleSkipLogin = async () => {
    // 检查协议是否已勾选
    if (!agreementAccepted) {
      alert('请先阅读并同意用户协议和隐私政策');
      return;
    }
    
    await skipLogin();
    router.replace('/');
  };

  const isPhoneValid = /^1[3-9]\d{9}$/.test(phone);
  const isCodeValid = /^\d{6}$/.test(code);
  const canSmsLogin = isPhoneValid && isCodeValid && !isLoggingIn;
  const canSendCode = isPhoneValid && countdown === 0 && !isSendingCode;

  if (isLoading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot}>
        <View style={styles.container}>
          <ActivityIndicator size="large" color={theme.primary} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Header */}
          <View style={styles.header}>
            <ThemedText variant="h1" color={theme.textPrimary} style={styles.title}>
              票夹管家
            </ThemedText>
            <ThemedText variant="body" color={theme.textSecondary} style={styles.subtitle}>
              收藏每一张票据，留住每一份回忆
            </ThemedText>
          </View>

          {/* 短信验证码登录 */}
          <View style={styles.form}>
            {/* Phone Input */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textPrimary} style={styles.label}>
                手机号
              </ThemedText>
              <TextInput
                style={styles.input}
                placeholder="请输入手机号"
                placeholderTextColor={theme.textMuted}
                value={phone}
                onChangeText={setPhone}
                keyboardType="phone-pad"
                maxLength={11}
                autoComplete="tel"
              />
            </View>

            {/* Verification Code */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textPrimary} style={styles.label}>
                验证码
              </ThemedText>
              <View style={styles.codeRow}>
                <TextInput
                  style={[styles.input, styles.codeInput]}
                  placeholder="请输入验证码"
                  placeholderTextColor={theme.textMuted}
                  value={code}
                  onChangeText={setCode}
                  keyboardType="number-pad"
                  maxLength={6}
                  autoComplete="sms-otp"
                />
                <TouchableOpacity
                  style={[styles.codeButton, !canSendCode && styles.codeButtonDisabled]}
                  onPress={handleSendCode}
                  disabled={!canSendCode}
                >
                  <ThemedText
                    variant="smallMedium"
                    color={canSendCode ? theme.primary : theme.textMuted}
                  >
                    {countdown > 0 ? `${countdown}s` : '获取验证码'}
                  </ThemedText>
                </TouchableOpacity>
              </View>
              
              {/* 开发环境：显示验证码 */}
              {__DEV__ && sentCode && (
                <View style={styles.codeHint}>
                  <ThemedText variant="small" color={theme.success}>
                    验证码已发送: {sentCode}
                  </ThemedText>
                </View>
              )}
            </View>

            {/* Login Button */}
            <TouchableOpacity
              style={[styles.loginButton, !canSmsLogin && styles.loginButtonDisabled]}
              onPress={handleSmsLogin}
              disabled={!canSmsLogin}
            >
              <ThemedText variant="bodyMedium" color={theme.buttonPrimaryText}>
                {isLoggingIn ? '登录中...' : '登录'}
              </ThemedText>
            </TouchableOpacity>

            {/* 协议勾选框 */}
            <View style={styles.agreementContainer}>
              <TouchableOpacity 
                style={styles.checkboxRow} 
                onPress={handleAcceptAgreement}
                activeOpacity={0.7}
              >
                <View style={[
                  styles.checkbox, 
                  agreementAccepted && { backgroundColor: theme.primary, borderColor: theme.primary }
                ]}>
                  {agreementAccepted && (
                    <FontAwesome6 name="check" size={10} color="#FFFFFF" />
                  )}
                </View>
                <ThemedText variant="caption" color={theme.textSecondary}>
                  我已阅读并同意
                </ThemedText>
              </TouchableOpacity>
              <View style={styles.agreementLinks}>
                <TouchableOpacity onPress={() => router.push('/user-agreement' as any)}>
                  <ThemedText variant="caption" color={theme.primary}>
                    《用户服务协议》
                  </ThemedText>
                </TouchableOpacity>
                <ThemedText variant="caption" color={theme.textSecondary}>
                  和
                </ThemedText>
                <TouchableOpacity onPress={() => router.push('/privacy-policy' as any)}>
                  <ThemedText variant="caption" color={theme.primary}>
                    《隐私政策》
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </View>
          </View>

          {/* Footer */}
          <View style={styles.footer}>
            {/* 跳过登录 */}
            <TouchableOpacity style={styles.skipButton} onPress={handleSkipLogin}>
              <ThemedText variant="small" color={theme.textSecondary}>
                暂不登录，先逛逛
              </ThemedText>
            </TouchableOpacity>
            
            <View style={styles.tip}>
              <ThemedText variant="caption" color={theme.textMuted} style={styles.tipText}>
                验证码将发送到您的手机
              </ThemedText>
            </View>
            
            {/* 游客模式提示 */}
            <View style={styles.guestTip}>
              <ThemedText variant="caption" color={theme.textMuted}>
                游客模式下数据仅保存在本地，登录后可云端同步
              </ThemedText>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}
