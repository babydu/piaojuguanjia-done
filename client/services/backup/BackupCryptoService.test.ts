jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn((length: number) => Promise.resolve(new Uint8Array(length).fill(length))),
}), { virtual: true });

import {
  decryptBackupPayload,
  encryptBackupPayload,
  wrapPlainBackupPayload,
  isEncryptedBackupEnvelope,
  isPlainBackupEnvelope,
  MIN_BACKUP_PASSWORD_LENGTH,
  MAX_BACKUP_PASSWORD_LENGTH,
} from './BackupCryptoService';
import { gcm } from '@noble/ciphers/aes.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';

jest.setTimeout(30_000);

describe('BackupCryptoService', () => {
  it('使用正确密码解密加密备份', async () => {
    const envelope = await encryptBackupPayload('backup content', 'backup12');

    expect(envelope.version).toBe(2);
    expect(envelope.encryption.algorithm).toBe('ChaCha20-Poly1305');
    expect(envelope.encryption.kdf.iterations).toBe(210_000);
    expect(envelope.encryption.kdf.saltEncoding).toBe('base64-text');
    await expect(decryptBackupPayload(envelope, 'backup12')).resolves.toBe('backup content');
  });

  it('拒绝短密码和错误密码', async () => {
    await expect(encryptBackupPayload('backup content', 'x'.repeat(MIN_BACKUP_PASSWORD_LENGTH - 1))).rejects.toThrow(`备份密码长度需为 ${MIN_BACKUP_PASSWORD_LENGTH} 至 ${MAX_BACKUP_PASSWORD_LENGTH} 个字符`);
    await expect(encryptBackupPayload('backup content', 'x'.repeat(MAX_BACKUP_PASSWORD_LENGTH + 1))).rejects.toThrow(`备份密码长度需为 ${MIN_BACKUP_PASSWORD_LENGTH} 至 ${MAX_BACKUP_PASSWORD_LENGTH} 个字符`);
    const envelope = await encryptBackupPayload('backup content', 'pass1234');

    await expect(decryptBackupPayload(envelope, 'wrong-strong-password')).rejects.toThrow('备份密码错误或备份已损坏');
  });

  it('拒绝缺失密文的损坏备份', async () => {
    const envelope = await encryptBackupPayload('backup content', 'secret12');

    await expect(decryptBackupPayload({ ...envelope, ciphertext: '' }, 'secret12')).rejects.toThrow('备份密码错误或备份已损坏');
  });

  it('兼容解密 v1 旧 AES-256-GCM 备份', async () => {
    // 构造一个 v1 AES-256-GCM 格式备份，模拟旧版本生成的加密包
    const salt = new Uint8Array(32).fill(7);
    const nonce = new Uint8Array(12).fill(8);
    const key = pbkdf2(sha256, 'legacy-password', salt, { c: 50_000, dkLen: 32 });
    const aad = new TextEncoder().encode('ticketkeeper-backup:v1');
    const payload = new TextEncoder().encode('legacy backup content');
    const ciphertext = gcm(key, nonce, aad).encrypt(payload);

    const legacyEnvelope = {
      format: 'ticketkeeper-encrypted-backup' as const,
      version: 1 as const,
      encryption: {
        algorithm: 'AES-256-GCM' as const,
        kdf: {
          algorithm: 'PBKDF2-SHA-256' as const,
          iterations: 50_000,
          salt: Base64.fromUint8Array(salt),
        },
        nonce: Base64.fromUint8Array(nonce),
        aad: 'ticketkeeper-backup:v1',
      },
      ciphertext: Base64.fromUint8Array(ciphertext),
    };

    await expect(decryptBackupPayload(legacyEnvelope, 'legacy-password')).resolves.toBe('legacy backup content');
    await expect(decryptBackupPayload(legacyEnvelope, 'wrong-password')).rejects.toThrow('备份密码错误或备份已损坏');
  });

  it.each(['raw', 'base64-text'] as const)('兼容无 saltEncoding 的历史 v2 备份：%s', async saltEncoding => {
    const salt = new Uint8Array(32).fill(11);
    const nonce = new Uint8Array(12).fill(12);
    const password = 'legacy-pass';
    const iterations = 50_000;
    const saltBytes = saltEncoding === 'base64-text'
      ? new TextEncoder().encode(Base64.fromUint8Array(salt))
      : salt;
    const key = pbkdf2(sha256, password, saltBytes, { c: iterations, dkLen: 32 });
    const aad = new TextEncoder().encode('ticketkeeper-backup:v2');
    const ciphertext = chacha20poly1305(key, nonce, aad)
      .encrypt(new TextEncoder().encode(`legacy ${saltEncoding} payload`));
    const legacyEnvelope = {
      format: 'ticketkeeper-encrypted-backup' as const,
      version: 2 as const,
      encryption: {
        algorithm: 'ChaCha20-Poly1305' as const,
        kdf: {
          algorithm: 'PBKDF2-SHA-256' as const,
          iterations,
          salt: Base64.fromUint8Array(salt),
          // 历史包没有 saltEncoding，解密端必须依次尝试 raw 与 base64-text。
        },
        nonce: Base64.fromUint8Array(nonce),
        aad: 'ticketkeeper-backup:v2',
      },
      ciphertext: Base64.fromUint8Array(ciphertext),
    };

    await expect(decryptBackupPayload(legacyEnvelope, password))
      .resolves.toBe(`legacy ${saltEncoding} payload`);
  });

  it('拒绝迭代次数低于下限的备份', async () => {
    const envelope = await encryptBackupPayload('backup content', 'backup12');
    const tampered = {
      ...envelope,
      encryption: { ...envelope.encryption, kdf: { ...envelope.encryption.kdf, iterations: 5_000 } },
    };

    await expect(decryptBackupPayload(tampered, 'backup12')).rejects.toThrow('备份加密格式不受支持');
  });

  it('拒绝算法与版本不匹配的备份', async () => {
    const envelope = await encryptBackupPayload('backup content', 'backup12');
    // v2 + AES-256-GCM 是非法组合
    const tampered = {
      ...envelope,
      encryption: { ...envelope.encryption, algorithm: 'AES-256-GCM' as const, aad: 'ticketkeeper-backup:v1' },
    };

    await expect(decryptBackupPayload(tampered, 'backup12')).rejects.toThrow('备份加密格式不受支持');
  });

  it('生成明文备份信封并保留原始载荷', () => {
    const envelope = wrapPlainBackupPayload('plain zip content');

    expect(envelope).toEqual({
      format: 'ticketkeeper-plain-backup',
      version: 1,
      payload: 'plain zip content',
    });
  });

  it('区分明文信封与加密信封', async () => {
    const encryptedEnvelope = await encryptBackupPayload('backup content', 'backup12');

    expect(isEncryptedBackupEnvelope(encryptedEnvelope)).toBe(true);
    expect(isPlainBackupEnvelope(encryptedEnvelope)).toBe(false);

    const plainEnvelope = wrapPlainBackupPayload('plain zip content');
    expect(isPlainBackupEnvelope(plainEnvelope)).toBe(true);
    expect(isEncryptedBackupEnvelope(plainEnvelope)).toBe(false);
  });

  it('拒绝结构不完整的信封', () => {
    expect(isPlainBackupEnvelope({ format: 'ticketkeeper-plain-backup' })).toBe(false);
    expect(isPlainBackupEnvelope({ format: 'ticketkeeper-plain-backup', version: 2, payload: 'x' })).toBe(false);
    expect(isEncryptedBackupEnvelope({ format: 'ticketkeeper-encrypted-backup', version: 3, ciphertext: 'x' })).toBe(false);
    expect(isEncryptedBackupEnvelope('plain string')).toBe(false);
    expect(isPlainBackupEnvelope(null)).toBe(false);
    expect(isEncryptedBackupEnvelope(undefined)).toBe(false);
  });
});
