import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const KEY_PREFIX = 'ticketkeeper.credentials.';
const MAX_SECRET_LENGTH = 8192;

interface EndpointCredentialRecord {
  version: 1;
  endpoint: string;
  value: string;
}

function normalizeEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('凭据绑定地址无效');
  }
  return url.origin;
}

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

/** 将服务密钥绑定到 HTTPS 源，防止恢复的恶意配置把已有密钥发往其他主机。 */
export async function saveEndpointCredential(name: string, endpoint: string, value: string): Promise<void> {
  const record: EndpointCredentialRecord = {
    version: 1,
    endpoint: normalizeEndpoint(endpoint),
    value,
  };
  await saveCredential(name, JSON.stringify(record));
}

/** 旧版未绑定凭据一律视为失效，要求用户重新输入。 */
export async function getEndpointCredential(name: string, endpoint: string): Promise<string | null> {
  const stored = await getCredential(name);
  if (!stored) return null;
  try {
    const record = JSON.parse(stored) as EndpointCredentialRecord;
    if (
      record.version !== 1 ||
      record.endpoint !== normalizeEndpoint(endpoint) ||
      typeof record.value !== 'string' ||
      !record.value
    ) {
      return null;
    }
    return record.value;
  } catch {
    return null;
  }
}
