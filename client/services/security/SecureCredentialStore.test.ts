jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    setItemAsync: jest.fn(async (key: string, value: string) => { store.set(key, value); }),
    getItemAsync: jest.fn(async (key: string) => store.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key: string) => { store.delete(key); }),
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
  };
}, { virtual: true });

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }), { virtual: true });

import {
  getEndpointCredential,
  saveCredential,
  saveEndpointCredential,
} from './SecureCredentialStore';

describe('SecureCredentialStore endpoint binding', () => {
  beforeEach(() => jest.clearAllMocks());

  it('同一 HTTPS origin 下允许读取，切换主机后拒绝发送旧凭据', async () => {
    await saveEndpointCredential('llm-api-key', 'https://api.example.test/v1', 'secret');

    await expect(getEndpointCredential('llm-api-key', 'https://api.example.test/v2')).resolves.toBe('secret');
    await expect(getEndpointCredential('llm-api-key', 'https://other.example.test/v1')).resolves.toBeNull();
  });

  it('旧版未绑定凭据不会自动用于任意端点', async () => {
    await saveCredential('webdav-password', 'legacy-password');

    await expect(getEndpointCredential('webdav-password', 'https://dav.example.test')).resolves.toBeNull();
  });

  it('拒绝非 HTTPS 或内嵌用户密码的绑定地址', async () => {
    await expect(saveEndpointCredential('llm-api-key', 'http://api.example.test', 'secret')).rejects.toThrow('凭据绑定地址无效');
    await expect(saveEndpointCredential('llm-api-key', 'https://user:pass@api.example.test', 'secret')).rejects.toThrow('凭据绑定地址无效');
  });
});
