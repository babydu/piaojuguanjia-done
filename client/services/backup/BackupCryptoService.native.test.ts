jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }), { virtual: true });

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async () => new Uint8Array(32).fill(7)),
}));

jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => Promise.resolve(new Uint8Array(length).fill(length))),
}), { virtual: true });

import { Base64 } from 'js-base64';

type Service = typeof import('./BackupCryptoService');

/**
 * 与 PrivacyPasswordService.native.test.ts 相同的模式：在同一模块作用域里取 react-native、
 * noble mock 与 service，对 NativeModules 的注入才能命中 service 实际使用的实例。
 */
function load(): {
  NativeModules: Record<string, unknown>;
  pbkdf2Async: jest.Mock;
  service: Service;
} {
  const rn = require('react-native');
  const noble = require('@noble/hashes/pbkdf2.js');
  const service = require('./BackupCryptoService') as Service;
  return { NativeModules: rn.NativeModules, pbkdf2Async: noble.pbkdf2Async, service };
}

describe('BackupCryptoService native PBKDF2 path', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it('uses the native bridge to encrypt and skips the JS KDF when available', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    const pbkdf2 = jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(9)));
    NativeModules.TicketKeeperPrivacyCrypto = { pbkdf2Sha256: pbkdf2 };

    const envelope = await service.encryptBackupPayload('backup content', 'a-strong-backup-password');

    expect(pbkdf2).toHaveBeenCalledTimes(1);
    expect(pbkdf2).toHaveBeenCalledWith('a-strong-backup-password', expect.any(String), 210_000, 32);
    expect(Base64.toUint8Array(pbkdf2.mock.calls[0][1] as string).length).toBe(32);
    expect(pbkdf2Async).not.toHaveBeenCalled();
    expect(envelope.version).toBe(2);
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });

  it('round-trips encrypt/decrypt through the native bridge', async () => {
    const { NativeModules, service } = load();
    NativeModules.TicketKeeperPrivacyCrypto = {
      pbkdf2Sha256: jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(5))),
    };

    const envelope = await service.encryptBackupPayload('round-trip content', 'a-strong-backup-password');
    await expect(service.decryptBackupPayload(envelope, 'a-strong-backup-password')).resolves.toBe('round-trip content');
  });

  it('falls back to the JS KDF when the native bridge rejects', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    NativeModules.TicketKeeperPrivacyCrypto = {
      pbkdf2Sha256: jest.fn(async () => { throw new Error('native boom'); }),
    };

    const envelope = await service.encryptBackupPayload('backup content', 'a-strong-backup-password');
    expect(pbkdf2Async).toHaveBeenCalled();
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });

  it('falls back to the JS KDF when the native module is absent', async () => {
    const { pbkdf2Async, service } = load();

    const envelope = await service.encryptBackupPayload('backup content', 'a-strong-backup-password');
    expect(pbkdf2Async).toHaveBeenCalled();
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
  });
});
