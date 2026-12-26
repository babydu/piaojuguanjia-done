import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import { nativePrivacyCrypto } from '../security/NativePrivacyCrypto';
import { UINT32_MAX, assertStream, concat, corrupted, uint32BE, validInteger } from './backupBinary';

export const BACKUP_STREAM_CHUNK_BYTES = 256 * 1024;
const KDF_ITERATIONS = 210_000;
export const SALT_BYTES = 32;
export const NONCE_BYTES = 12;
export const TAG_BYTES = 16;
const KEY_BYTES = 32;
export const MAX_HEADER_BYTES = 64 * 1024;
export const MAGIC = new Uint8Array([0x54, 0x4b, 0x42, 0x33]); // TKB3
export const AAD_PREFIX = new TextEncoder().encode('ticketkeeper-backup:v3:');

export type StreamHeader = {
  format: 'ticketkeeper-encrypted-stream';
  version: 3;
  kdf: {
    algorithm: 'PBKDF2-SHA-256';
    iterations: number;
    salt: string;
    /** 缺失表示历史格式，读取时兼容 raw 与 base64-text 两种盐字节口径。 */
    saltEncoding?: 'raw' | 'base64-text';
  };
  plaintextBytes: number;
  chunkBytes: number;
  chunkCount: number;
  ciphertextBytes: number;
};

export function frameAad(headerBytes: Uint8Array, index: number): Uint8Array {
  return concat(AAD_PREFIX, headerBytes, uint32BE(index));
}

export async function deriveKey(
  password: string,
  salt: Uint8Array,
  encoding: 'raw' | 'base64-text' = 'base64-text',
): Promise<Uint8Array> {
  const saltText = Base64.fromUint8Array(salt);
  const native = nativePrivacyCrypto();
  if (native && encoding === 'base64-text') {
    try {
      const derived = await native.pbkdf2Sha256(password, saltText, KDF_ITERATIONS, KEY_BYTES);
      return Base64.toUint8Array(derived);
    } catch {
      // 回退到纯 JS 实现。
    }
  }
  const kdfSalt = encoding === 'base64-text' ? new TextEncoder().encode(saltText) : salt;
  return pbkdf2Async(sha256, password, kdfSalt, { c: KDF_ITERATIONS, dkLen: KEY_BYTES, asyncTick: 8 });
}

function parseSalt(value: unknown): Uint8Array {
  if (typeof value !== 'string' || value.length !== 44 || !/^[a-z0-9+/]{43}=$/i.test(value)) corrupted();
  let salt: Uint8Array;
  try {
    salt = Base64.toUint8Array(value);
  } catch {
    corrupted();
  }
  assertStream(salt.length === SALT_BYTES && Base64.fromUint8Array(salt) === value);
  return salt;
}

export function parseHeader(headerBytes: Uint8Array): { header: StreamHeader; salt: Uint8Array } {
  assertStream(headerBytes.length > 0 && headerBytes.length <= MAX_HEADER_BYTES);
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes));
  } catch {
    corrupted();
  }
  assertStream(value !== null && typeof value === 'object' && !Array.isArray(value));
  const header = value as Record<string, unknown>;
  assertStream(header.format === 'ticketkeeper-encrypted-stream' && header.version === 3);
  assertStream(header.kdf !== null && typeof header.kdf === 'object' && !Array.isArray(header.kdf));
  const kdf = header.kdf as Record<string, unknown>;
  assertStream(kdf.algorithm === 'PBKDF2-SHA-256' && kdf.iterations === KDF_ITERATIONS);
  const salt = parseSalt(kdf.salt);
  assertStream(kdf.saltEncoding === undefined || kdf.saltEncoding === 'raw' || kdf.saltEncoding === 'base64-text');
  assertStream(validInteger(header.plaintextBytes, 1, UINT32_MAX));
  // v3 是本项目新格式，固定分块大小；拒绝极小分块造成数百万帧的 CPU/内存放大。
  assertStream(header.chunkBytes === BACKUP_STREAM_CHUNK_BYTES);
  assertStream(validInteger(header.chunkCount, 1, Math.ceil(header.plaintextBytes / header.chunkBytes)));
  assertStream(header.chunkCount === Math.ceil(header.plaintextBytes / header.chunkBytes));
  assertStream(validInteger(header.ciphertextBytes, 0, UINT32_MAX));
  assertStream(header.ciphertextBytes === header.plaintextBytes + TAG_BYTES * (header.chunkCount + 1));
  return { header: header as unknown as StreamHeader, salt };
}

export function makeHeader(plaintextBytes: number, chunkBytes: number, chunkCount: number, salt: Uint8Array): StreamHeader {
  return {
    format: 'ticketkeeper-encrypted-stream',
    version: 3,
    kdf: {
      algorithm: 'PBKDF2-SHA-256',
      iterations: KDF_ITERATIONS,
      salt: Base64.fromUint8Array(salt),
      saltEncoding: 'base64-text',
    },
    plaintextBytes,
    chunkBytes,
    chunkCount,
    ciphertextBytes: plaintextBytes + TAG_BYTES * (chunkCount + 1),
  };
}
