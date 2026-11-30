jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => new Uint8Array(length).fill(7)),
  randomUUID: jest.fn(() => 'decrypt-temp'),
}));
jest.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  readAsStringAsync: jest.fn(),
  readDirectoryAsync: jest.fn(),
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

import { cleanupLegacyPrivateTemporaryFiles, clearPrivateStorageKeyCache, decryptFile, encryptFile, resetKeyCacheForTest } from './PrivateStorageCryptoService';

const mockFileSystem = jest.requireMock('expo-file-system/legacy');
const mockCredentialStore = jest.requireMock('./SecureCredentialStore');

function getDecryptTemporaryPath(targetPath: string): string {
  const call = mockFileSystem.writeAsStringAsync.mock.calls.find((args: unknown[]) => {
    const path = args[0];
    return typeof path === 'string' && path.startsWith(`${targetPath}.`) && path.endsWith('.tmp');
  });
  expect(call).toBeDefined();
  return call![0] as string;
}

describe('PrivateStorageCryptoService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetKeyCacheForTest();
    mockFileSystem.getInfoAsync.mockResolvedValue({ exists: false });
    mockFileSystem.moveAsync.mockResolvedValue(undefined);
    mockFileSystem.deleteAsync.mockResolvedValue(undefined);
    mockFileSystem.readDirectoryAsync.mockResolvedValue([]);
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

  it('解密仅写同目录临时文件，完整写入后原子 rename 到最终缓存', async () => {
    mockCredentialStore.getCredential.mockResolvedValue('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({
      version: 1,
      nonce: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AQID',
    }));

    await decryptFile('private.enc', 'file:///cache/active/private.jpg');

    const targetPath = 'file:///cache/active/private.jpg';
    const temporaryPath = getDecryptTemporaryPath(targetPath);
    expect(mockFileSystem.writeAsStringAsync).toHaveBeenCalledWith(
      temporaryPath,
      'AQID',
      { encoding: 'base64' },
    );
    expect(mockFileSystem.writeAsStringAsync).not.toHaveBeenCalledWith(
      targetPath, expect.anything(), expect.anything(),
    );
    expect(mockFileSystem.moveAsync).toHaveBeenCalledWith({
      from: temporaryPath,
      to: targetPath,
    });
    expect(mockFileSystem.deleteAsync).toHaveBeenCalledWith(
      temporaryPath, { idempotent: true },
    );
  });

  it('解密写入期间锁定不会发布半文件，并清理临时明文', async () => {
    mockCredentialStore.getCredential.mockResolvedValue('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({
      version: 1,
      nonce: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AQID',
    }));
    mockFileSystem.writeAsStringAsync.mockImplementationOnce(async () => { clearPrivateStorageKeyCache(); });

    await expect(decryptFile('private.enc', 'private.jpg')).rejects.toThrow('隐私会话已锁定');
    const temporaryPath = getDecryptTemporaryPath('private.jpg');
    expect(mockFileSystem.moveAsync).not.toHaveBeenCalled();
    expect(mockFileSystem.deleteAsync).toHaveBeenCalledWith(temporaryPath, { idempotent: true });
    expect(mockFileSystem.deleteAsync).not.toHaveBeenCalledWith('private.jpg', { idempotent: true });
  });

  it('解密写入失败时保留原最终缓存并删除临时文件', async () => {
    mockCredentialStore.getCredential.mockResolvedValue('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
    mockFileSystem.readAsStringAsync.mockResolvedValue(JSON.stringify({
      version: 1,
      nonce: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AQID',
    }));
    mockFileSystem.writeAsStringAsync.mockRejectedValueOnce(new Error('disk full'));

    await expect(decryptFile('private.enc', 'private.jpg')).rejects.toThrow('私密票据文件已损坏');
    const temporaryPath = getDecryptTemporaryPath('private.jpg');
    expect(mockFileSystem.moveAsync).not.toHaveBeenCalled();
    expect(mockFileSystem.deleteAsync).toHaveBeenCalledWith(temporaryPath, { idempotent: true });
    expect(mockFileSystem.deleteAsync).not.toHaveBeenCalledWith('private.jpg', { idempotent: true });
  });

  it('启动清理递归删除嵌套 .plain/.tmp，但保留正式密文和图片', async () => {
    const directories = new Set([
      'file:///docs/tickets',
      'file:///docs/tickets/ticket-1',
      'file:///docs/tickets/ticket-1/images',
      'file:///docs/tickets/ticket-1/images/nested',
    ]);
    const children: Record<string, string[]> = {
      'file:///docs/tickets': ['ticket-1'],
      'file:///docs/tickets/ticket-1': ['meta.enc', '.meta.json.plain', 'images'],
      'file:///docs/tickets/ticket-1/images': ['photo.jpg.enc', 'photo.jpg.tmp', 'nested'],
      'file:///docs/tickets/ticket-1/images/nested': ['abandoned.plain', 'keep.jpg'],
    };
    mockFileSystem.getInfoAsync.mockImplementation(async (path: string) => ({
      exists: directories.has(path) || !path.endsWith('.plain') && !path.endsWith('.tmp'),
      isDirectory: directories.has(path),
    }));
    mockFileSystem.readDirectoryAsync.mockImplementation(async (path: string) => children[path] ?? []);

    await cleanupLegacyPrivateTemporaryFiles('file:///docs/tickets');

    expect(mockFileSystem.deleteAsync.mock.calls.map(call => call[0])).toEqual([
      'file:///docs/tickets/ticket-1/.meta.json.plain',
      'file:///docs/tickets/ticket-1/images/photo.jpg.tmp',
      'file:///docs/tickets/ticket-1/images/nested/abandoned.plain',
    ]);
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
