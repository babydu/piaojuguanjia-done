jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => new Uint8Array(length).fill(7)),
}), { virtual: true });
jest.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
  getInfoAsync: jest.fn(),
  moveAsync: jest.fn(),
  deleteAsync: jest.fn(),
}), { virtual: true });
jest.mock('./SecureCredentialStore', () => ({ getCredential: jest.fn(), saveCredential: jest.fn() }));
jest.mock('@noble/ciphers/aes.js', () => ({
  gcm: jest.fn(() => ({
    encrypt: jest.fn(() => new Uint8Array([1, 2, 3])),
    decrypt: jest.fn(() => new Uint8Array([1, 2, 3])),
  })),
}));

import { clearPrivateStorageKeyCache, decryptFile, encryptFile, resetKeyCacheForTest } from './PrivateStorageCryptoService';

const mockFileSystem = jest.requireMock('expo-file-system/legacy');
const mockCredentialStore = jest.requireMock('./SecureCredentialStore');

describe('PrivateStorageCryptoService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetKeyCacheForTest();
    mockFileSystem.getInfoAsync.mockResolvedValue({ exists: false });
    mockFileSystem.moveAsync.mockResolvedValue(undefined);
    mockFileSystem.deleteAsync.mockResolvedValue(undefined);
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

  it('密钥读取期间锁定会废弃旧请求且不写明文', async () => {
    let resolveKey!: (value: string) => void;
    mockCredentialStore.getCredential.mockReturnValue(new Promise<string>(resolve => { resolveKey = resolve; }));
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({
      version: 1,
      nonce: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AQID',
    }));

    const decrypting = decryptFile('private.enc', 'private.jpg');
    clearPrivateStorageKeyCache();
    resolveKey('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');

    await expect(decrypting).rejects.toThrow('隐私会话已锁定');
    expect(mockFileSystem.writeAsStringAsync).not.toHaveBeenCalled();
  });

  it('原子替换失败时恢复原密文并清理临时文件', async () => {
    mockCredentialStore.getCredential.mockResolvedValue(null);
    mockFileSystem.readAsStringAsync.mockResolvedValue('AA==');
    mockFileSystem.getInfoAsync.mockResolvedValue({ exists: true });
    mockFileSystem.moveAsync.mockImplementation(async ({ from }: { from: string }) => {
      if (from === 'target.enc.tmp') throw new Error('replace failed');
    });

    await expect(encryptFile('source.jpg', 'target.enc')).rejects.toThrow('replace failed');
    expect(mockFileSystem.moveAsync).toHaveBeenCalledWith({ from: 'target.enc', to: 'target.enc.bak' });
    expect(mockFileSystem.moveAsync).toHaveBeenCalledWith({ from: 'target.enc.bak', to: 'target.enc' });
    expect(mockFileSystem.deleteAsync).toHaveBeenCalledWith('target.enc.tmp', { idempotent: true });
  });
});
