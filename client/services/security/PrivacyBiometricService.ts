import { Platform } from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { getCredential, removeCredential, saveCredential } from './SecureCredentialStore';
import { getPrivacyPasswordVerifier } from './PrivacyPasswordService';

const CREDENTIAL_NAME = 'privacy-biometric.v1';

export type BiometricUnavailableReason =
  | 'unsupported_platform'
  | 'no_hardware'
  | 'not_enrolled'
  | 'weak_only'
  | 'error';

export interface PrivacyBiometricState {
  /** 当前设备是否具备可用的生物识别能力（硬件、已录入且安全等级满足要求）。 */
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
  /** 开启时的密码校验值：密码修改后旧开关自动失效，必须重新验证生物识别开启。 */
  passwordVerifier: string;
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
    // Android 部分机型的指纹/人脸录入级别被 ROM 标为 Class 2（WEAK），一刀切强等级会导致指纹开关不可用；
    // 仍拒绝仅有锁屏密码（SECRET/NONE）的设备。iOS 不做 weak/strong 区分。
    if (Platform.OS === 'android' && level < LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK) {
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
      ...(Platform.OS === 'android' ? {
        // 与弱等级检查保持一致，避免硬件支持但认证器组合不被系统允许。
        biometricsSecurityLevel: 'weak' as const,
        // 指纹（尤其是按压式指纹）默认识别后还需二次确认，容易表现为「指纹解锁没生效」。
        requireConfirmation: false,
      } : {}),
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
    const [raw, passwordVerifier] = await Promise.all([
      getCredential(CREDENTIAL_NAME),
      getPrivacyPasswordVerifier(),
    ]);
    if (!raw || !passwordVerifier) return false;
    const record = JSON.parse(raw) as BiometricPreferenceRecord;
    // 兼容说明：旧版本仅写入布尔标记的记录因缺少 passwordVerifier 视为未开启。
    return record.version === 1 && record.enabled === true
      && typeof record.passwordVerifier === 'string'
      && record.passwordVerifier === passwordVerifier;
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
  const passwordVerifier = await getPrivacyPasswordVerifier();
  if (!passwordVerifier) return { success: false, reason: 'error' };
  const result = await runBiometricPrompt({
    promptMessage: options?.promptMessage ?? '验证生物识别以启用隐私箱解锁',
    cancelLabel: options?.cancelLabel ?? '取消',
  });
  if (!result.success) return result;
  try {
    // 验证弹窗期间密码被修改时不落盘，避免把新密码绑定到旧授权上。
    if ((await getPrivacyPasswordVerifier()) !== passwordVerifier) {
      return { success: false, reason: 'error' };
    }
    const record: BiometricPreferenceRecord = { version: 1, enabled: true, passwordVerifier };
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
