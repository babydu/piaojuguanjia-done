import * as Crypto from 'expo-crypto';
import { gcm } from '@noble/ciphers/aes.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import { nativePrivacyCrypto } from '../security/NativePrivacyCrypto';

const KDF_ITERATIONS = 210_000;
const MIN_ACCEPTED_KDF_ITERATIONS = 10_000;
const MAX_ACCEPTED_KDF_ITERATIONS = 1_000_000;

export const MIN_BACKUP_PASSWORD_LENGTH = 4;
export const MIN_IMPORT_BACKUP_PASSWORD_LENGTH = 1;
export const MAX_BACKUP_PASSWORD_LENGTH = 8;
export const MAX_IMPORT_BACKUP_PASSWORD_LENGTH = 1024;
const SALT_LENGTH = 32;
const NONCE_LENGTH = 12;
const KEY_LENGTH = 32;
const AAD_V2 = 'ticketkeeper-backup:v2';

type AeadCipher = {
  encrypt: (data: Uint8Array) => Uint8Array;
  decrypt: (data: Uint8Array) => Uint8Array;
};

export interface BackupEncryptionMetadata {
  algorithm: 'AES-256-GCM' | 'ChaCha20-Poly1305';
  kdf: {
    algorithm: 'PBKDF2-SHA-256';
    iterations: number;
    salt: string;
  };
  nonce: string;
  aad: string;
}

export interface EncryptedBackupEnvelope {
  format: 'ticketkeeper-encrypted-backup';
  version: 1 | 2;
  encryption: BackupEncryptionMetadata;
  ciphertext: string;
}

export interface PlainBackupEnvelope {
  format: 'ticketkeeper-plain-backup';
  version: 1;
  payload: string;
}

export type BackupEnvelope = EncryptedBackupEnvelope | PlainBackupEnvelope;

export function isEncryptedBackupEnvelope(value: unknown): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<EncryptedBackupEnvelope>;
  return candidate.format === 'ticketkeeper-encrypted-backup'
    && (candidate.version === 1 || candidate.version === 2)
    && typeof candidate.ciphertext === 'string';
}

export function isPlainBackupEnvelope(value: unknown): value is PlainBackupEnvelope {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<PlainBackupEnvelope>;
  return candidate.format === 'ticketkeeper-plain-backup'
    && candidate.version === 1
    && typeof candidate.payload === 'string';
}

export function wrapPlainBackupPayload(payload: string): PlainBackupEnvelope {
  return { format: 'ticketkeeper-plain-backup', version: 1, payload };
}

function ensurePassword(password: string, minimumLength: number, maximumLength: number): void {
  if (password.length < minimumLength || password.length > maximumLength) {
    throw new Error(`备份密码长度需为 ${minimumLength} 至 ${maximumLength} 个字符`);
  }
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const native = nativePrivacyCrypto();
  if (native) {
    try {
      const derived = await native.pbkdf2Sha256(password, Base64.fromUint8Array(salt), iterations, KEY_LENGTH);
      return Base64.toUint8Array(derived);
    } catch {
      // 回退到纯 JS 实现。
    }
  }
  return pbkdf2Async(sha256, password, salt, {
    c: iterations,
    dkLen: KEY_LENGTH,
    asyncTick: 8,
  });
}

function cipherV2(key: Uint8Array, nonce: Uint8Array): AeadCipher {
  return chacha20poly1305(key, nonce, new TextEncoder().encode(AAD_V2));
}

function cipherV1(key: Uint8Array, nonce: Uint8Array): AeadCipher {
  return gcm(key, nonce, new TextEncoder().encode('ticketkeeper-backup:v1'));
}

function getCipher(algorithm: string, key: Uint8Array, nonce: Uint8Array): AeadCipher {
  if (algorithm === 'ChaCha20-Poly1305') return cipherV2(key, nonce);
  if (algorithm === 'AES-256-GCM') return cipherV1(key, nonce);
  throw new Error('不支持的加密算法');
}

export async function encryptBackupPayload(payload: string, password: string): Promise<EncryptedBackupEnvelope> {
  ensurePassword(password, MIN_BACKUP_PASSWORD_LENGTH, MAX_BACKUP_PASSWORD_LENGTH);
  const [salt, nonce] = await Promise.all([
    Crypto.getRandomBytesAsync(SALT_LENGTH),
    Crypto.getRandomBytesAsync(NONCE_LENGTH),
  ]);
  // KDF 和 AEAD 都是同步 CPU 密集操作，yield 一次让 UI 刷新进度
  await new Promise(resolve => setTimeout(resolve, 0));
  const key = await deriveKey(password, salt, KDF_ITERATIONS);
  const ciphertext = cipherV2(key, nonce).encrypt(new TextEncoder().encode(payload));

  return {
    format: 'ticketkeeper-encrypted-backup',
    version: 2,
    encryption: {
      algorithm: 'ChaCha20-Poly1305',
      kdf: {
        algorithm: 'PBKDF2-SHA-256',
        iterations: KDF_ITERATIONS,
        salt: Base64.fromUint8Array(salt),
      },
      nonce: Base64.fromUint8Array(nonce),
      aad: AAD_V2,
    },
    ciphertext: Base64.fromUint8Array(ciphertext),
  };
}

export async function decryptBackupPayload(envelope: EncryptedBackupEnvelope, password: string): Promise<string> {
  ensurePassword(password, MIN_IMPORT_BACKUP_PASSWORD_LENGTH, MAX_IMPORT_BACKUP_PASSWORD_LENGTH);
  const { version, encryption } = envelope;
  if (envelope.format !== 'ticketkeeper-encrypted-backup' ||
      (version !== 1 && version !== 2) ||
      !encryption?.kdf ||
      encryption.kdf.algorithm !== 'PBKDF2-SHA-256' ||
      !Number.isInteger(encryption.kdf.iterations) ||
      encryption.kdf.iterations < MIN_ACCEPTED_KDF_ITERATIONS ||
      encryption.kdf.iterations > MAX_ACCEPTED_KDF_ITERATIONS) {
    throw new Error('备份加密格式不受支持');
  }

  const v1Aad = 'ticketkeeper-backup:v1';
  const v2Aad = AAD_V2;
  const expectedAad = version === 1 ? v1Aad : v2Aad;
  if (encryption.algorithm !== (version === 1 ? 'AES-256-GCM' : 'ChaCha20-Poly1305') ||
      encryption.aad !== expectedAad) {
    throw new Error('备份加密格式不受支持');
  }

  try {
    const salt = Base64.toUint8Array(encryption.kdf.salt);
    const nonce = Base64.toUint8Array(encryption.nonce);
    const ciphertext = Base64.toUint8Array(envelope.ciphertext);
    if (salt.length !== SALT_LENGTH || nonce.length !== NONCE_LENGTH || ciphertext.length === 0) {
      throw new Error('invalid envelope');
    }
    // 解密侧 KDF 同样是同步 CPU 密集操作，yield 一次让 UI 有机会刷新
    await new Promise(resolve => setTimeout(resolve, 0));
    const key = await deriveKey(password, salt, encryption.kdf.iterations);
    const plaintext = getCipher(encryption.algorithm, key, nonce).decrypt(ciphertext);
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error('备份密码错误或备份已损坏');
  }
}
