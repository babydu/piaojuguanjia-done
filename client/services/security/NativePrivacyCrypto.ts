import { NativeModules } from 'react-native';

/**
 * Android 原生密码派生桥。是否存在由原生模块注册情况决定；
 * iOS/Web 不会注册该模块，缺失时返回 null，调用方回退到纯 JS 实现。
 * 不额外依赖 Platform.OS，避免平台标记被测试或宿主改写后误禁用原生 KDF。
 */
export interface NativePrivacyCryptoBridge {
  pbkdf2Sha256(
    password: string,
    salt: string,
    iterations: number,
    derivedLength: number,
  ): Promise<string>;
}

/** 单独保留解析逻辑，便于在不模拟 RN 模块注册表的情况下验证桥接选择。 */
export function resolveNativePrivacyCrypto(nativeModules: unknown): NativePrivacyCryptoBridge | null {
  const modules = nativeModules as {
    TicketKeeperPrivacyCrypto?: NativePrivacyCryptoBridge;
  } | null | undefined;
  return modules?.TicketKeeperPrivacyCrypto ?? null;
}

export function nativePrivacyCrypto(): NativePrivacyCryptoBridge | null {
  return resolveNativePrivacyCrypto(NativeModules);
}
