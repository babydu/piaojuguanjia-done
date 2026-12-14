jest.mock('../security/NativePrivacyCrypto', () => ({
  nativePrivacyCrypto: jest.fn(),
}));

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async () => new Uint8Array(32).fill(7)),
}));

jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => Promise.resolve(new Uint8Array(length).fill(length))),
}), { virtual: true });

import { Base64 } from 'js-base64';

type Service = typeof import('./BackupCryptoService');

function load(): {
  nativePrivacyCrypto: jest.Mock;
  pbkdf2Async: jest.Mock;
  service: Service;
} {
  const native = require('../security/NativePrivacyCrypto');
  const noble = require('@noble/hashes/pbkdf2.js');
  const service = require('./BackupCryptoService') as Service;
  return { nativePrivacyCrypto: native.nativePrivacyCrypto, pbkdf2Async: noble.pbkdf2Async, service };
}

describe('BackupCryptoService native PBKDF2 path', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const { nativePrivacyCrypto } = load();
    nativePrivacyCrypto.mockReturnValue(null);
  });

  it('uses the native bridge to encrypt and skips the JS KDF when available', async () => {
    const { nativePrivacyCrypto, pbkdf2Async, service } = load();
    const pbkdf2 = jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(9)));
    nativePrivacyCrypto.mockReturnValue({ pbkdf2Sha256: pbkdf2 });

    const envelope = await service.encryptBackupPayload('backup content', 'backup12');

    expect(pbkdf2).toHaveBeenCalledTimes(1);
    expect(pbkdf2).toHaveBeenCalledWith('backup12', expect.any(String), 210_000, 32);
    expect(Base64.toUint8Array(pbkdf2.mock.calls[0][1] as string).length).toBe(32);
    expect(pbkdf2Async).not.toHaveBeenCalled();
    expect(envelope.version).toBe(2);
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });

  it('round-trips encrypt/decrypt through the native bridge', async () => {
    const { nativePrivacyCrypto, service } = load();
    nativePrivacyCrypto.mockReturnValue({
      pbkdf2Sha256: jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(5))),
    });

    const envelope = await service.encryptBackupPayload('round-trip content', 'backup12');
    await expect(service.decryptBackupPayload(envelope, 'backup12')).resolves.toBe('round-trip content');
  });

  it('falls back to the JS KDF when the native bridge rejects', async () => {
    const { nativePrivacyCrypto, pbkdf2Async, service } = load();
    nativePrivacyCrypto.mockReturnValue({
      pbkdf2Sha256: jest.fn(async () => { throw new Error('native boom'); }),
    });

    const envelope = await service.encryptBackupPayload('backup content', 'backup12');
    expect(pbkdf2Async).toHaveBeenCalled();
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });

  it('falls back to the JS KDF when the native module is absent', async () => {
    const { pbkdf2Async, service } = load();

    const envelope = await service.encryptBackupPayload('backup content', 'backup12');
    expect(pbkdf2Async).toHaveBeenCalled();
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });
});
