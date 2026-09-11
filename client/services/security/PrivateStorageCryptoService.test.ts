jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => new Uint8Array(length).fill(7)),
}), { virtual: true });
jest.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
}), { virtual: true });
jest.mock('./SecureCredentialStore', () => ({ getCredential: jest.fn(), saveCredential: jest.fn() }));
jest.mock('@noble/ciphers/aes.js', () => ({
  gcm: jest.fn(() => ({
    encrypt: jest.fn(() => new Uint8Array([1, 2, 3])),
    decrypt: jest.fn(() => new Uint8Array([1, 2, 3])),
  })),
}));

import { decryptFile, encryptFile, resetKeyCacheForTest } from './PrivateStorageCryptoService';

const mockFileSystem = jest.requireMock('expo-file-system/legacy');
const mockCredentialStore = jest.requireMock('./SecureCredentialStore');

describe('PrivateStorageCryptoService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetKeyCacheForTest();
  });

  it('解密时缺少密钥不会生成替代密钥', async () => {
    mockCredentialStore.getCredential.mockResolvedValue(null);
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({ version: 1, nonce: 'AA==', ciphertext: 'AA==' }));

    await expect(decryptFile('private.enc', 'private.json')).rejects.toThrow('私密票据文件已损坏');
    expect(mockCredentialStore.saveCredential).not.toHaveBeenCalled();
  });

  it('解密时拒绝非法 nonce 长度', async () => {
    mockCredentialStore.getCredential.mockResolvedValue('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({
      version: 1,
      nonce: 'AA==',
      ciphertext: 'AQID',
    }));

    await expect(decryptFile('private.enc', 'private.json')).rejects.toThrow('私密票据文件已损坏');
    expect(mockFileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });

  it('首次加密时创建并保存设备密钥', async () => {
    mockCredentialStore.getCredential.mockResolvedValue(null);
    mockFileSystem.readAsStringAsync.mockResolvedValue('AA==');

    await encryptFile('source.jpg', 'target.enc');

    expect(mockCredentialStore.saveCredential).toHaveBeenCalledTimes(1);
    expect(mockFileSystem.writeAsStringAsync).toHaveBeenCalledTimes(1);
  });
});
