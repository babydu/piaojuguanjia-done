import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const KEY_PREFIX = 'ticketkeeper.credentials.';
const MAX_SECRET_LENGTH = 4096;

function getStorageKey(name: string): string {
  if (!/^[\w.-]{1,80}$/.test(name)) {
    throw new Error('凭据名称格式无效');
  }
  return `${KEY_PREFIX}${name}`;
}

function ensureNativeStorage(): void {
  if (Platform.OS === 'web') {
    throw new Error('Web 平台不保存服务凭据，请在移动端配置');
  }
}

export async function saveCredential(name: string, value: string): Promise<void> {
  ensureNativeStorage();
  if (!value || value.length > MAX_SECRET_LENGTH) {
    throw new Error('凭据长度无效');
  }
  await SecureStore.setItemAsync(getStorageKey(name), value, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

export async function getCredential(name: string): Promise<string | null> {
  ensureNativeStorage();
  return SecureStore.getItemAsync(getStorageKey(name));
}

export async function removeCredential(name: string): Promise<void> {
  ensureNativeStorage();
  await SecureStore.deleteItemAsync(getStorageKey(name));
}
