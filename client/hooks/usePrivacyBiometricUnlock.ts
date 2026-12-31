import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import { useI18n } from '@/contexts/I18nProvider';
import {
  authenticatePrivacyBiometric,
  getPrivacyBiometricState,
} from '@/services/security/PrivacyBiometricService';
import { getPrivacySessionGeneration } from '@/services/security/PrivacySession';

/**
 * 统一封装生物识别解锁：检测“已开启且设备可用”，并在验证成功时回调解锁动作。
 * 失败时只提示用户改用密码，不会解锁会话。
 */
export function usePrivacyBiometricUnlock(onUnlocked: () => void | Promise<void>) {
  const { t } = useI18n();
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricAuthenticating, setBiometricAuthenticating] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const onUnlockedRef = useRef(onUnlocked);
  onUnlockedRef.current = onUnlocked;

  const refreshBiometric = useCallback(async () => {
    try {
      const state = await getPrivacyBiometricState();
      setBiometricAvailable(state.enabled);
    } catch {
      setBiometricAvailable(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void refreshBiometric();
  }, [refreshBiometric]));

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') void refreshBiometric();
    });
    return () => subscription?.remove();
  }, [refreshBiometric]);

  const unlockWithBiometrics = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBiometricAuthenticating(true);
    const generation = getPrivacySessionGeneration();
    try {
      const result = await authenticatePrivacyBiometric({
        promptMessage: t('验证生物识别以解锁隐私箱'),
        cancelLabel: t('取消'),
      });
      // 弹窗期间退后台或超时自动锁定会递增 generation；页面卸载或会话重新锁定后不再回调解锁。
      if (result.success) {
        if (!mountedRef.current || AppState.currentState !== 'active' || generation !== getPrivacySessionGeneration()) {
          return false;
        }
        await onUnlockedRef.current();
        return true;
      }
      if (result.reason === 'cancelled') return false;
      if (result.reason === 'unavailable' || result.reason === 'disabled') {
        setBiometricAvailable(false);
        Toast.show({ type: 'info', text1: t('生物识别不可用，请使用密码解锁') });
      } else if (result.reason === 'lockout') {
        Toast.show({ type: 'error', text1: t('生物识别已暂时锁定，请使用密码解锁') });
      } else {
        Toast.show({ type: 'error', text1: t('生物识别验证失败，请使用密码解锁') });
      }
      return false;
    } catch {
      Toast.show({ type: 'error', text1: t('无法进行生物识别验证，请使用密码解锁') });
      return false;
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBiometricAuthenticating(false);
    }
  }, [t]);

  return {
    biometricAvailable,
    biometricAuthenticating,
    unlockWithBiometrics,
    refreshBiometric,
  };
}
