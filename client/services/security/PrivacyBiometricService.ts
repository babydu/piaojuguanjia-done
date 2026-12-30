import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { getCredential, removeCredential, saveCredential } from './SecureCredentialStore';

const CREDENTIAL_NAME = 'privacy-biometric.v1';

export type BiometricUnavailableReason =
  | 'unsupported_platform'
  | 'no_hardware'
  | 'not_enrolled'
  | 'weak_only'
  | 'error';

export interface PrivacyBiometricState {
  /** 当前设备是否具备可用的强生物识别能力（硬件、已录入且满足安全等级）。 */
  supported: boolean;
  /** 用户是否已开启且设备当前可用。 */
  enabled: boolean;
  unavailableReason: BiometricUnavailableReason | null;
}

export type BiometricAuthFailureReason =
  | 'unavailable'
  | 'disabled'
  | 'cancelled'
  | 'lockout'
  | 'failed'
  | 'error';

export type BiometricAuthResult =
  | { success: true }
  | { success: false; reason: BiometricAuthFailureReason };

export interface PrivacyBiometricPromptOptions {
  promptMessage?: string;
  cancelLabel?: string;
}

interface BiometricPreferenceRecord {
  version: 1;
  enabled: boolean;
}

function isBiometricAuthType(type: LocalAuthentication.AuthenticationType): boolean {
  return type === LocalAuthentication.AuthenticationType.FINGERPRINT
    || type === LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION
    || type === LocalAuthentication.AuthenticationType.IRIS;
}

async function getUnavailableReason(): Promise<BiometricUnavailableReason | null> {
  if (Platform.OS === 'web') return 'unsupported_platform';
  try {
    if (!(await LocalAuthentication.hasHardwareAsync())) return 'no_hardware';
    const [enrolled, types, level] = await Promise.all([
      LocalAuthentication.isEnrolledAsync(),
      LocalAuthentication.supportedAuthenticationTypesAsync(),
      LocalAuthentication.getEnrolledLevelAsync(),
    ]);
    if (!enrolled || !types.some(isBiometricAuthType)) return 'not_enrolled';
    // Android 仅接受 Class 3 强生物识别（指纹、3D 人脸）；iOS 不做 weak/strong 区分。
    if (Platform.OS === 'android' && level < LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG) {
      return 'weak_only';
    }
    return null;
  } catch {
    return 'error';
  }
}

async function runBiometricPrompt(options?: PrivacyBiometricPromptOptions): Promise<BiometricAuthResult> {
  const unavailableReason = await getUnavailableReason();
  if (unavailableReason) {
    return { success: false, reason: 'unavailable' };
  }

  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: options?.promptMessage ?? '验证生物识别以解锁隐私箱',
      cancelLabel: options?.cancelLabel ?? '取消',
      // 失败时不回退到系统锁屏密码，统一回到应用内隐私密码输入，避免绕开隐私箱密码。
      disableDeviceFallback: true,
      ...(Platform.OS === 'android' ? { biometricsSecurityLevel: 'strong' as const } : {}),
    });
    if (result.success) {
      return { success: true };
    }
    switch (result.error) {
      case 'user_cancel':
      case 'system_cancel':
      case 'app_cancel':
      case 'user_fallback':
        return { success: false, reason: 'cancelled' };
      case 'lockout':
        return { success: false, reason: 'lockout' };
      case 'not_enrolled':
      case 'not_available':
      case 'passcode_not_set':
        return { success: false, reason: 'unavailable' };
      default:
        return { success: false, reason: 'failed' };
    }
  } catch {
    return { success: false, reason: 'error' };
  }
}

async function isBiometricPreferenceEnabled(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    const raw = await getCredential(CREDENTIAL_NAME);
    if (!raw) return false;
    const record = JSON.parse(raw) as BiometricPreferenceRecord;
    return record.version === 1 && record.enabled === true;
  } catch {
    return false;
  }
}

export async function getPrivacyBiometricState(): Promise<PrivacyBiometricState> {
  const [unavailableReason, enabled] = await Promise.all([
    getUnavailableReason(),
    isBiometricPreferenceEnabled(),
  ]);
  const supported = unavailableReason === null;
  return {
    supported,
    enabled: supported && enabled,
    unavailableReason,
  };
}

/**
 * 开启生物识别解锁：必须先完成一次真实生物识别验证，通过后才写入本地开关，
 * 避免仅修改本地标记就绕过验证。
 */
export async function enablePrivacyBiometricUnlock(
  options?: PrivacyBiometricPromptOptions,
): Promise<BiometricAuthResult> {
  const result = await runBiometricPrompt({
    promptMessage: options?.promptMessage ?? '验证生物识别以启用隐私箱解锁',
    cancelLabel: options?.cancelLabel ?? '取消',
  });
  if (!result.success) return result;
  try {
    const record: BiometricPreferenceRecord = { version: 1, enabled: true };
    await saveCredential(CREDENTIAL_NAME, JSON.stringify(record));
    return { success: true };
  } catch {
    return { success: false, reason: 'error' };
  }
}

export async function disablePrivacyBiometricUnlock(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await removeCredential(CREDENTIAL_NAME);
  } catch {
    // 关闭失败时保持原状态即可，下次进入页面会重新读取。
    throw new Error('无法关闭生物识别解锁');
  }
}

/**
 * 使用已开启的生物识别解锁隐私箱。
 * 未开启、设备能力变化或用户取消均返回失败，调用方必须保留密码输入兜底。
 */
export async function authenticatePrivacyBiometric(
  options?: PrivacyBiometricPromptOptions,
): Promise<BiometricAuthResult> {
  if (!(await isBiometricPreferenceEnabled())) {
    return { success: false, reason: 'disabled' };
  }
  return runBiometricPrompt(options);
}
