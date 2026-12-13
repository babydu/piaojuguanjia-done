import { NativeModules, Platform } from 'react-native';

/**
 * Android 原生密码派生桥。仅 Android 存在；其他平台或缺失时返回 null，
 * 调用方据此回退到 @noble/hashes 的纯 JS 实现。
 */
export interface NativePrivacyCryptoBridge {
  pbkdf2Sha256(
    password: string,
    salt: string,
    iterations: number,
    derivedLength: number,
  ): Promise<string>;
}

export function nativePrivacyCrypto(): NativePrivacyCryptoBridge | null {
  if (Platform.OS !== 'android') return null;
  return (NativeModules.TicketKeeperPrivacyCrypto as NativePrivacyCryptoBridge | undefined) ?? null;
}
