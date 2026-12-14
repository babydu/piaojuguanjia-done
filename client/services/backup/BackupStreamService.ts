import * as Crypto from 'expo-crypto';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import {
  MAX_BACKUP_ENTRY_BYTES,
  MAX_BACKUP_EXPORT_SOURCE_BYTES,
  MAX_BACKUP_FILE_BYTES,
  MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES,
  validateBackupExportEntrySize,
  validateBackupExportSourceSize,
} from './BackupRestoreValidation';
import { MIN_BACKUP_PASSWORD_LENGTH, MIN_IMPORT_BACKUP_PASSWORD_LENGTH, MAX_BACKUP_PASSWORD_LENGTH, MAX_IMPORT_BACKUP_PASSWORD_LENGTH } from './BackupCryptoService';
import { nativePrivacyCrypto } from '../security/NativePrivacyCrypto';

export type MaybePromise<T> = T | Promise<T>;

/**
 * Random-access handle. A native adapter can wrap File.open()/FileHandle by
 * saving offset, assigning it, calling readBytes/writeBytes synchronously, and
 * restoring offset in a finally block. File.delete() belongs to the adapter's
 * delete() closure, not FileHandle. All methods may return Promises for tests.
 */
export interface BackupFileHandle {
  readonly size: number | null;
  writeAt(position: number, bytes: Uint8Array): MaybePromise<number | void>;
  readAt(position: number, length: number): MaybePromise<Uint8Array>;
  delete(): MaybePromise<void>;
  close(): MaybePromise<void>;
}

export interface BackupFileAdapter {
  createFile(uri: string): MaybePromise<BackupFileHandle>;
  openFile(uri: string): MaybePromise<BackupFileHandle>;
}

export interface BackupProgress {
  phase: 'writing' | 'verifying' | 'decrypting' | 'extracting';
  completedBytes: number;
  totalBytes?: number;
  entryName?: string;
}

export interface BackupStreamOptions {
  onProgress?: (progress: BackupProgress) => MaybePromise<void>;
}

export const BACKUP_STREAM_CHUNK_BYTES = 256 * 1024;
const KDF_ITERATIONS = 210_000;
const SALT_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MAX_HEADER_BYTES = 64 * 1024;
const UINT32_MAX = 0xffff_ffff;
const CORRUPT_BACKUP = '备份密码错误或备份已损坏';
const TEXT_ENTRIES = new Set(['manifest.json', 'data.json']);
const MAGIC = new Uint8Array([0x54, 0x4b, 0x42, 0x33]); // TKB3
const AAD_PREFIX = new TextEncoder().encode('ticketkeeper-backup:v3:');
const CRC_TABLE = createCrcTable();

type ZipEntry = {
  name: string;
  crc: number;
  size: number;
  localOffset: number;
  dataOffset: number;
};

type StreamHeader = {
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

type ByteSource = {
  size: number;
  readAt(position: number, length: number): Promise<Uint8Array>;
};

function createCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
}

function crc32Update(crc: number, bytes: Uint8Array): number {
  let value = crc;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value;
}

function crc32(bytes: Uint8Array): number {
  return (crc32Update(0xffff_ffff, bytes) ^ 0xffff_ffff) >>> 0;
}

function uint16(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
}

function uint32(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

function uint32BE(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function corrupted(): never {
  throw new Error(CORRUPT_BACKUP);
}

function assertStream(condition: unknown): asserts condition {
  if (!condition) corrupted();
}

function validInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function encodePath(name: string): Uint8Array {
  if (typeof name !== 'string' || name.length === 0 || name.includes('\0') || name.includes('\\') || name.startsWith('/')) {
    throw new Error('备份文件路径无效');
  }
  const segments = name.split('/');
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('备份文件路径无效');
  }
  const bytes = new TextEncoder().encode(name);
  if (bytes.length > 0xffff) throw new Error('备份文件路径过长');
  // Reject unpaired UTF-16 surrogates instead of silently changing the path.
  if (new TextDecoder('utf-8', { fatal: true }).decode(bytes) !== name) throw new Error('备份文件路径必须是有效 UTF-8');
  return bytes;
}

function decodePath(bytes: Uint8Array): string {
  try {
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    encodePath(name);
    return name;
  } catch {
    corrupted();
  }
}

async function handleSize(handle: BackupFileHandle): Promise<number> {
  const size = handle.size;
  assertStream(validInteger(size, 0, UINT32_MAX));
  return size;
}

/** Native handles can transiently reject close; cleanup paths get one safe retry. */
async function closeHandleWithRetry(handle: BackupFileHandle): Promise<void> {
  try {
    await handle.close();
  } catch {
    await handle.close();
  }
}

async function readExact(handle: BackupFileHandle, position: number, length: number): Promise<Uint8Array> {
  assertStream(validInteger(position, 0, UINT32_MAX) && validInteger(length, 0, UINT32_MAX));
  const bytes = await handle.readAt(position, length);
  assertStream(bytes instanceof Uint8Array && bytes.length === length);
  return bytes;
}

async function writeAll(handle: BackupFileHandle, position: number, bytes: Uint8Array): Promise<void> {
  assertStream(validInteger(position, 0, UINT32_MAX));
  const written = await handle.writeAt(position, bytes);
  assertStream(written === undefined || written === bytes.length);
}

function frameAad(headerBytes: Uint8Array, index: number): Uint8Array {
  return concat(AAD_PREFIX, headerBytes, uint32BE(index));
}

async function deriveKey(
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

async function report(options: BackupStreamOptions | undefined, progress: BackupProgress): Promise<void> {
  await options?.onProgress?.(progress);
}

/**
 * 原生文件适配器是同步 IO，连续 await 只会形成微任务链；每处理若干帧主动让出宏任务，
 * 让独占操作期间的进度界面能够重绘，避免大备份看起来像应用卡死。
 */
const UI_YIELD_FRAMES = 16;

function yieldEvery(framesProcessed: number): Promise<void> {
  return framesProcessed % UI_YIELD_FRAMES === 0
    ? new Promise(resolve => { setTimeout(resolve, 0); })
    : Promise.resolve();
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

function parseHeader(headerBytes: Uint8Array): { header: StreamHeader; salt: Uint8Array } {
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

function makeHeader(plaintextBytes: number, chunkBytes: number, chunkCount: number, salt: Uint8Array): StreamHeader {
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

function localHeader(entry: ZipEntry, nameBytes: Uint8Array): Uint8Array {
  const header = new Uint8Array(30 + nameBytes.length);
  header.set([0x50, 0x4b, 0x03, 0x04]);
  header.set(uint16(20), 4);
  header.set(uint16(0x0800), 6); // UTF-8 names, no data descriptor/encryption.
  header.set(uint16(0), 8); // STORE
  header.set(uint16(0x21), 10); // 1980-01-01
  header.set(uint32(entry.crc), 14);
  header.set(uint32(entry.size), 18);
  header.set(uint32(entry.size), 22);
  header.set(uint16(nameBytes.length), 26);
  header.set(nameBytes, 30);
  return header;
}

function centralHeader(entry: ZipEntry, nameBytes: Uint8Array): Uint8Array {
  const header = new Uint8Array(46 + nameBytes.length);
  header.set([0x50, 0x4b, 0x01, 0x02]);
  header.set(uint16(20), 4);
  header.set(uint16(20), 6);
  header.set(uint16(0x0800), 8);
  header.set(uint16(0), 10);
  header.set(uint16(0x21), 12);
  header.set(uint32(entry.crc), 16);
  header.set(uint32(entry.size), 20);
  header.set(uint32(entry.size), 24);
  header.set(uint16(nameBytes.length), 28);
  header.set(uint32(entry.localOffset), 42);
  header.set(nameBytes, 46);
  return header;
}

function endRecord(entryCount: number, centralSize: number, centralOffset: number): Uint8Array {
  const record = new Uint8Array(22);
  record.set([0x50, 0x4b, 0x05, 0x06]);
  record.set(uint16(entryCount), 8);
  record.set(uint16(entryCount), 10);
  record.set(uint32(centralSize), 12);
  record.set(uint32(centralOffset), 16);
  return record;
}

async function readZipDirectory(source: ByteSource): Promise<ZipEntry[]> {
  const size = source.size;
  assertStream(validInteger(size, 22, UINT32_MAX));
  const tailLength = Math.min(size, 65_557);
  const tail = await source.readAt(size - tailLength, tailLength);
  const endOffset = size - 22;
  assertStream(readUint32(tail, tailLength - 22) === 0x0605_4b50);
  const record = tail.subarray(tailLength - 22);
  const disk = readUint16(record, 4);
  const centralDisk = readUint16(record, 6);
  const diskCount = readUint16(record, 8);
  const count = readUint16(record, 10);
  const centralSize = readUint32(record, 12);
  const centralOffset = readUint32(record, 16);
  const commentLength = readUint16(record, 20);
  assertStream(disk === 0 && centralDisk === 0 && diskCount === count && commentLength === 0);
  assertStream(count > 0 && count < 0xffff && centralSize !== UINT32_MAX && centralOffset !== UINT32_MAX);
  assertStream(centralOffset + centralSize === endOffset && centralOffset >= 22);
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let position = centralOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < count; index += 1) {
    assertStream(position + 46 <= endOffset);
    const fixed = await source.readAt(position, 46);
    assertStream(readUint32(fixed, 0) === 0x0201_4b50);
    const flags = readUint16(fixed, 8);
    const method = readUint16(fixed, 10);
    const crc = readUint32(fixed, 16);
    const compressedSize = readUint32(fixed, 20);
    const entrySize = readUint32(fixed, 24);
    const nameLength = readUint16(fixed, 28);
    const extraLength = readUint16(fixed, 30);
    const entryCommentLength = readUint16(fixed, 32);
    const startDisk = readUint16(fixed, 34);
    const localOffset = readUint32(fixed, 42);
    assertStream(flags === 0x0800 && method === 0 && startDisk === 0);
    assertStream(extraLength === 0 && entryCommentLength === 0 && nameLength > 0);
    assertStream(compressedSize !== UINT32_MAX && entrySize !== UINT32_MAX && localOffset !== UINT32_MAX);
    assertStream(compressedSize === entrySize && entrySize <= MAX_BACKUP_ENTRY_BYTES);
    totalUncompressed += entrySize;
    assertStream(totalUncompressed <= MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES);
    const entryLength = 46 + nameLength;
    assertStream(position + entryLength <= endOffset);
    const name = decodePath(await source.readAt(position + 46, nameLength));
    assertStream(!names.has(name));
    names.add(name);
    assertStream(localOffset + 30 <= centralOffset);
    const local = await source.readAt(localOffset, 30);
    assertStream(readUint32(local, 0) === 0x0403_4b50);
    assertStream(readUint16(local, 6) === 0x0800 && readUint16(local, 8) === 0);
    assertStream(readUint32(local, 14) === crc && readUint32(local, 18) === entrySize && readUint32(local, 22) === entrySize);
    const localNameLength = readUint16(local, 26);
    const localExtraLength = readUint16(local, 28);
    assertStream(localNameLength === nameLength && localExtraLength === 0);
    const localName = await source.readAt(localOffset + 30, localNameLength);
    assertStream(Base64.fromUint8Array(localName) === Base64.fromUint8Array(new TextEncoder().encode(name)));
    const dataOffset = localOffset + 30 + localNameLength;
    assertStream(dataOffset + entrySize <= centralOffset);
    entries.push({ name, crc, size: entrySize, localOffset, dataOffset });
    position += entryLength;
  }
  assertStream(position === endOffset); // The central directory must fill its declared boundary exactly.

  const localOrder = [...entries].sort((left, right) => left.localOffset - right.localOffset);
  let nextLocalOffset = 0;
  for (const entry of localOrder) {
    assertStream(entry.localOffset === nextLocalOffset);
    nextLocalOffset = entry.dataOffset + entry.size;
  }
  assertStream(nextLocalOffset === centralOffset);
  assertStream(names.has('manifest.json') && names.has('data.json'));
  return entries;
}

class HandleByteSource implements ByteSource {
  constructor(private readonly handle: BackupFileHandle, public readonly size: number, private readonly baseOffset = 0) {}

  async readAt(position: number, length: number): Promise<Uint8Array> {
    if (!validInteger(position, 0, this.size) || !validInteger(length, 0, this.size - position)) corrupted();
    return readExact(this.handle, this.baseOffset + position, length);
  }
}

class EncryptedByteSource implements ByteSource {
  private constructor(
    private readonly handle: BackupFileHandle,
    public readonly size: number,
    private readonly baseOffset: number,
    private readonly header: StreamHeader,
    private readonly headerBytes: Uint8Array,
    private readonly key: Uint8Array,
    private readonly frameOffsets: number[],
  ) {}

  private cachedChunkIndex = -1;
  private cachedChunkPlaintext?: Uint8Array;

  static async create(
    handle: BackupFileHandle,
    fileSize: number,
    headerBytes: Uint8Array,
    header: StreamHeader,
    salt: Uint8Array,
    password: string,
    options?: BackupStreamOptions,
  ): Promise<EncryptedByteSource> {
    const baseOffset = 8 + headerBytes.length;
    const frameCount = header.chunkCount + 1;
    assertStream(validInteger(frameCount, 2, Math.floor(fileSize / 20)));
    assertStream(baseOffset + frameCount * 20 + header.ciphertextBytes === fileSize);
    // 历史 v3 头部没有 saltEncoding：原生产物是 base64-text，JS 产物是 raw。
    // 先验证首帧再完整扫描，避免用错误密钥把整份备份解密一遍。
    const encodings: Array<'raw' | 'base64-text'> = header.kdf.saltEncoding
      ? [header.kdf.saltEncoding]
      : ['base64-text', 'raw'];
    let lastError: unknown;
    for (const encoding of encodings) {
      try {
        return await EncryptedByteSource.createWithSaltEncoding(
          handle, fileSize, headerBytes, header, salt, password, options, encoding,
        );
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error('decrypt failed');
  }

  private static async createWithSaltEncoding(
    handle: BackupFileHandle,
    fileSize: number,
    headerBytes: Uint8Array,
    header: StreamHeader,
    salt: Uint8Array,
    password: string,
    options: BackupStreamOptions | undefined,
    encoding: 'raw' | 'base64-text',
  ): Promise<EncryptedByteSource> {
    const baseOffset = 8 + headerBytes.length;
    const frameCount = header.chunkCount + 1;
    const key = await deriveKey(password, salt, encoding);
    const frameOffsets: number[] = [];
    const source = new EncryptedByteSource(handle, header.plaintextBytes, baseOffset, header, headerBytes, key, frameOffsets);
    const nonces = new Set<string>();
    let position = baseOffset;

    for (let index = 0; index < frameCount; index += 1) {
      frameOffsets.push(position);
      const prefix = await readExact(handle, position, 20);
      assertStream(readUint32BE(prefix, 0) === index);
      const ciphertextLength = readUint32BE(prefix, 4);
      const expectedLength = index === header.chunkCount ? TAG_BYTES : header.chunkBytes + TAG_BYTES;
      if (index === header.chunkCount - 1 && header.plaintextBytes % header.chunkBytes !== 0) {
        assertStream(ciphertextLength === (header.plaintextBytes % header.chunkBytes) + TAG_BYTES);
      } else {
        assertStream(ciphertextLength === expectedLength);
      }
      const nonce = prefix.subarray(8, 20);
      const nonceKey = Base64.fromUint8Array(nonce);
      assertStream(!nonces.has(nonceKey));
      nonces.add(nonceKey);
      const ciphertext = await readExact(handle, position + 20, ciphertextLength);
      const plaintext = chacha20poly1305(key, nonce, frameAad(headerBytes, index)).decrypt(ciphertext);
      assertStream(plaintext.length === (index === header.chunkCount ? 0 : Math.min(header.chunkBytes, header.plaintextBytes - index * header.chunkBytes)));
      position += 20 + ciphertextLength;
      await report(options, { phase: 'decrypting', completedBytes: index * header.chunkBytes, totalBytes: header.plaintextBytes });
      await yieldEvery(index + 1);
    }
    assertStream(position === fileSize);
    return source;
  }

  async readAt(position: number, length: number): Promise<Uint8Array> {
    if (!validInteger(position, 0, this.size) || !validInteger(length, 0, this.size - position)) corrupted();
    if (length === 0) return new Uint8Array(0);
    const firstChunk = Math.floor(position / this.header.chunkBytes);
    const lastChunk = Math.floor((position + length - 1) / this.header.chunkBytes);
    const result = new Uint8Array(length);
    let outputOffset = 0;
    for (let index = firstChunk; index <= lastChunk; index += 1) {
      const chunkOffset = index * this.header.chunkBytes;
      const plaintext = await this.decryptFrame(index);
      const start = Math.max(position, chunkOffset);
      const end = Math.min(position + length, chunkOffset + plaintext.length);
      result.set(plaintext.subarray(start - chunkOffset, end - chunkOffset), outputOffset);
      outputOffset += end - start;
    }
    return result;
  }

  /**
   * ZIP 目录解析会按条目反复小段读取同一帧；纯 JS ChaCha20-Poly1305 每帧解密都不便宜，
   * 因此缓存最近一帧明文（最多 256 KiB），避免数千条目时把同一段密文反复解密。
   */
  private async decryptFrame(index: number): Promise<Uint8Array> {
    if (index === this.cachedChunkIndex && this.cachedChunkPlaintext) return this.cachedChunkPlaintext;
    const frameOffset = this.frameOffsets[index];
    assertStream(validInteger(frameOffset, this.baseOffset, this.handle.size ?? UINT32_MAX));
    const prefix = await readExact(this.handle, frameOffset, 20);
    assertStream(readUint32BE(prefix, 0) === index);
    const chunkSize = Math.min(this.header.chunkBytes, this.size - index * this.header.chunkBytes);
    const ciphertext = await readExact(this.handle, frameOffset + 20, chunkSize + TAG_BYTES);
    const plaintext = chacha20poly1305(this.key, prefix.subarray(8, 20), frameAad(this.headerBytes, index)).decrypt(ciphertext);
    assertStream(plaintext.length === chunkSize);
    this.cachedChunkIndex = index;
    this.cachedChunkPlaintext = plaintext;
    return plaintext;
  }

  clearKey(): void {
    this.key.fill(0);
    this.cachedChunkPlaintext?.fill(0);
    this.cachedChunkPlaintext = undefined;
    this.cachedChunkIndex = -1;
  }
}

/** Plain or encrypted STORE ZIP writer. closeAndVerify() also closes the destination. */
export class BackupStreamWriter {
  private handle?: BackupFileHandle;
  private position = 0;
  private archiveOffset = 0;
  private headerLength = 0;
  private salt?: Uint8Array;
  private key?: Uint8Array;
  private readonly entries: ZipEntry[] = [];
  private readonly names = new Set<string>();
  private totalEntryBytes = 0;
  private totalImageBytes = 0;
  private closed = false;
  private verified = false;
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly adapter: BackupFileAdapter,
    readonly destinationPath: string,
    private readonly password: string | undefined,
    private readonly options?: BackupStreamOptions,
  ) {}

  /** 归档内容已通过完整性校验；关闭句柄失败时调用方不应删除这份有效备份。 */
  get isVerified(): boolean {
    return this.verified;
  }

  static async create(
    adapter: BackupFileAdapter,
    destinationPath: string,
    password: string | undefined,
    options?: BackupStreamOptions,
  ): Promise<BackupStreamWriter> {
    if (password !== undefined && (typeof password !== 'string' || password.length < MIN_BACKUP_PASSWORD_LENGTH || password.length > MAX_BACKUP_PASSWORD_LENGTH)) {
      throw new Error(`备份密码长度需为 ${MIN_BACKUP_PASSWORD_LENGTH} 至 ${MAX_BACKUP_PASSWORD_LENGTH} 个字符`);
    }
    const writer = new BackupStreamWriter(adapter, destinationPath, password, options);
    try {
      writer.handle = await adapter.createFile(destinationPath);
      let provisional: StreamHeader | { format: 'ticketkeeper-plain-stream'; version: 1; plaintextBytes: number };
      if (password === undefined) {
        provisional = { format: 'ticketkeeper-plain-stream', version: 1, plaintextBytes: MAX_BACKUP_FILE_BYTES };
      } else {
        writer.salt = await Crypto.getRandomBytesAsync(SALT_BYTES);
        assertStream(writer.salt.length === SALT_BYTES);
        provisional = makeHeader(MAX_BACKUP_FILE_BYTES, BACKUP_STREAM_CHUNK_BYTES, Math.ceil(MAX_BACKUP_FILE_BYTES / BACKUP_STREAM_CHUNK_BYTES), writer.salt);
      }
      const headerBytes = new TextEncoder().encode(JSON.stringify(provisional));
      writer.headerLength = headerBytes.length;
      writer.position = 8 + headerBytes.length;
      writer.archiveOffset = writer.position;
      await writeAll(writer.handle, 0, concat(MAGIC, uint32(headerBytes.length), headerBytes));
      return writer;
    } catch (error) {
      await writer.close();
      throw error;
    }
  }

  addText(name: string, text: string): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      if (typeof text !== 'string') throw new Error('备份文本无效');
      validateBackupExportEntrySize(new TextEncoder().encode(text).byteLength);
      const bytes = new TextEncoder().encode(text);
      await this.addBytes(name, bytes, false);
    });
  }

  addFileFromPath(name: string, sourcePath: string, size: number): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      validateBackupExportEntrySize(size);
      validateBackupExportSourceSize(this.totalImageBytes + size);
      const source = await this.adapter.openFile(sourcePath);
      try {
        assertStream(await handleSize(source) === size);
        await this.addBytes(name, undefined, true, source, size);
      } finally {
        await closeHandleWithRetry(source);
      }
    });
  }

  closeAndVerify(): Promise<void> {
    return this.enqueue(async () => {
      if (this.verified) return;
      this.assertOpen();
      const handle = this.handle!;
      try {
        const centralParts = this.entries.map(entry => centralHeader(entry, encodePath(entry.name)));
        const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
        const centralWritePosition = this.position;
        const centralOffset = centralWritePosition - this.archiveOffset;
        const central = new Uint8Array(centralSize);
        let centralPosition = 0;
        for (const part of centralParts) {
          central.set(part, centralPosition);
          centralPosition += part.length;
        }
        await writeAll(handle, centralWritePosition, central);
        this.position += centralSize;
        await writeAll(handle, this.position, endRecord(this.entries.length, centralSize, centralOffset));
        this.position += 22;
        assertStream(this.position <= MAX_BACKUP_FILE_BYTES);
        assertStream(this.totalEntryBytes <= MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES);

        const plaintextBytes = this.position - this.archiveOffset;
        if (this.password === undefined) {
          assertStream(await handleSize(handle) === this.position);
          await this.verifyPlainArchive(new HandleByteSource(handle, plaintextBytes, this.archiveOffset));
          const header = { format: 'ticketkeeper-plain-stream', version: 1, plaintextBytes };
          const headerBytes = new TextEncoder().encode(JSON.stringify(header));
          assertStream(headerBytes.length <= this.headerLength);
          const paddedHeader = new Uint8Array(this.headerLength);
          paddedHeader.fill(0x20);
          paddedHeader.set(headerBytes);
          await writeAll(handle, 8, paddedHeader);
          this.verified = true;
          await closeHandleWithRetry(handle);
          this.handle = undefined;
          return;
        }
        const chunkCount = Math.ceil(plaintextBytes / BACKUP_STREAM_CHUNK_BYTES);
        const frameOverhead = (chunkCount + 1) * (20 + TAG_BYTES);
        assertStream(this.position + frameOverhead <= MAX_BACKUP_FILE_BYTES);
        // Make room for frame prefixes/tags before encrypting in place. Moving
        // backwards preserves unread ZIP bytes; each frame write then ends at or
        // before the plaintext block it is about to read.
        for (let end = plaintextBytes, moved = 0; end > 0;) {
          const start = Math.max(0, end - BACKUP_STREAM_CHUNK_BYTES);
          const chunk = await readExact(handle, this.archiveOffset + start, end - start);
          await writeAll(handle, this.archiveOffset + frameOverhead + start, chunk);
          end = start;
          moved += 1;
          await yieldEvery(moved);
        }
        this.archiveOffset += frameOverhead;
        const header = makeHeader(plaintextBytes, BACKUP_STREAM_CHUNK_BYTES, chunkCount, this.salt!);
        const headerBytes = new TextEncoder().encode(JSON.stringify(header));
        assertStream(headerBytes.length <= this.headerLength);
        const paddedHeader = new Uint8Array(this.headerLength);
        paddedHeader.fill(0x20); // JSON whitespace keeps the reserved header length stable.
        paddedHeader.set(headerBytes);
        await writeAll(handle, 8, paddedHeader);
        this.key = await deriveKey(this.password, this.salt!);
        this.salt!.fill(0);
        let framePosition = this.archiveOffset - frameOverhead;
        for (let index = 0; index < chunkCount; index += 1) {
          const offset = index * BACKUP_STREAM_CHUNK_BYTES;
          const plaintext = await readExact(handle, this.archiveOffset + offset, Math.min(BACKUP_STREAM_CHUNK_BYTES, plaintextBytes - offset));
          const nonce = await Crypto.getRandomBytesAsync(NONCE_BYTES);
          assertStream(nonce.length === NONCE_BYTES);
          const ciphertext = chacha20poly1305(this.key, nonce, frameAad(paddedHeader, index)).encrypt(plaintext);
          await writeAll(handle, framePosition, concat(uint32BE(index), uint32BE(ciphertext.length), nonce, ciphertext));
          framePosition += 20 + ciphertext.length;
          await report(this.options, { phase: 'writing', completedBytes: offset + plaintext.length, totalBytes: plaintextBytes });
          await yieldEvery(index + 1);
        }
        const finalNonce = await Crypto.getRandomBytesAsync(NONCE_BYTES);
        assertStream(finalNonce.length === NONCE_BYTES);
        const finalCiphertext = chacha20poly1305(this.key, finalNonce, frameAad(paddedHeader, chunkCount)).encrypt(new Uint8Array(0));
        await writeAll(handle, framePosition, concat(uint32BE(chunkCount), uint32BE(TAG_BYTES), finalNonce, finalCiphertext));
        framePosition += 20 + TAG_BYTES;
        assertStream(framePosition <= MAX_BACKUP_FILE_BYTES);
        await this.verifyFrames(paddedHeader, header);
        this.verified = true;
        await closeHandleWithRetry(handle);
        this.handle = undefined;
      } catch (error) {
        await this.closeImmediately().catch(() => undefined);
        throw error;
      } finally {
        this.key?.fill(0);
        this.key = undefined;
      }
    });
  }

  /** Abort an incomplete export and delete its destination. Idempotent. */
  close(): Promise<void> {
    return this.enqueue(() => this.closeImmediately());
  }

  private async closeImmediately(): Promise<void> {
    if (this.closed) return;
    const handle = this.handle;
    this.handle = undefined;
    let cleanupError: unknown;
    try {
      try {
        await handle?.close();
      } catch (error) {
        cleanupError = error;
      }
      // close 失败也必须继续尝试删除，避免不完整备份长期占用存储。
      if (!this.verified) {
        try {
          await handle?.delete();
        } catch (error) {
          cleanupError ??= error;
        }
      }
    } finally {
      this.key?.fill(0);
      this.key = undefined;
      this.salt?.fill(0);
      this.closed = true;
    }
    if (cleanupError !== undefined) throw cleanupError;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private assertOpen(): void {
    if (this.closed || !this.handle) throw new Error('备份写入器已关闭');
  }

  private async addBytes(
    name: string,
    bytes?: Uint8Array,
    isImage = false,
    source?: BackupFileHandle,
    sourceSize = 0,
  ): Promise<void> {
    const nameBytes = encodePath(name);
    assertStream(!this.names.has(name));
    const size = bytes?.length ?? sourceSize;
    const projectedSize = this.totalEntryBytes + size;
    assertStream(projectedSize <= MAX_BACKUP_TOTAL_UNCOMPRESSED_BYTES);
    assertStream(this.position + 30 + nameBytes.length + size + 46 + nameBytes.length + 22 <= MAX_BACKUP_FILE_BYTES);
    const entry: ZipEntry = { name, crc: 0, size, localOffset: this.position - this.archiveOffset, dataOffset: 0 };
    const header = localHeader(entry, nameBytes);
    await writeAll(this.handle!, this.position, header);
    this.position += header.length;
    entry.dataOffset = this.position - this.archiveOffset;
    let state = 0xffff_ffff;
    let completed = 0;
    while (completed < size) {
      const length = Math.min(BACKUP_STREAM_CHUNK_BYTES, size - completed);
      const chunk = bytes?.subarray(completed, completed + length) ?? await readExact(source!, completed, length);
      assertStream(chunk.length === length);
      state = crc32Update(state, chunk);
      await writeAll(this.handle!, this.position, chunk);
      this.position += length;
      completed += length;
      await report(this.options, { phase: 'writing', completedBytes: this.position, entryName: name });
    }
    entry.crc = (state ^ 0xffff_ffff) >>> 0;
    const localHeaderOffset = this.archiveOffset + entry.localOffset;
    await writeAll(this.handle!, localHeaderOffset + 14, uint32(entry.crc));
    await writeAll(this.handle!, localHeaderOffset + 18, uint32(size));
    await writeAll(this.handle!, localHeaderOffset + 22, uint32(size));
    this.entries.push(entry);
    this.names.add(name);
    this.totalEntryBytes = projectedSize;
    if (isImage) this.totalImageBytes += size;
  }

  private async verifyPlainArchive(source: ByteSource): Promise<void> {
    const entries = await readZipDirectory(source);
    for (const entry of entries) {
      let state = 0xffff_ffff;
      let completed = 0;
      let frames = 0;
      while (completed < entry.size) {
        const length = Math.min(BACKUP_STREAM_CHUNK_BYTES, entry.size - completed);
        const chunk = await source.readAt(entry.dataOffset + completed, length);
        state = crc32Update(state, chunk);
        completed += length;
        frames += 1;
        await report(this.options, { phase: 'verifying', completedBytes: completed, totalBytes: entry.size, entryName: entry.name });
        await yieldEvery(frames);
      }
      assertStream(((state ^ 0xffff_ffff) >>> 0) === entry.crc);
    }
  }

  private async verifyFrames(headerBytes: Uint8Array, header: StreamHeader): Promise<void> {
    const handle = this.handle!;
    let framePosition = this.archiveOffset - (header.chunkCount + 1) * (20 + TAG_BYTES);
    let entryIndex = 0;
    let entryPosition = this.entries[0]?.dataOffset ?? 0;
    let state = 0xffff_ffff;
    for (let index = 0; index <= header.chunkCount; index += 1) {
      const prefix = await readExact(handle, framePosition, 20);
      assertStream(readUint32BE(prefix, 0) === index);
      const ciphertextLength = readUint32BE(prefix, 4);
      const expectedSize = index === header.chunkCount ? 0 : Math.min(header.chunkBytes, header.plaintextBytes - index * header.chunkBytes);
      assertStream(ciphertextLength === expectedSize + TAG_BYTES);
      const ciphertext = await readExact(handle, framePosition + 20, ciphertextLength);
      const plaintext = chacha20poly1305(this.key!, prefix.subarray(8, 20), frameAad(headerBytes, index)).decrypt(ciphertext);
      assertStream(plaintext.length === expectedSize);
      const chunkOffset = index * header.chunkBytes;
      const chunkEnd = chunkOffset + plaintext.length;
      while (entryIndex < this.entries.length) {
        const entry = this.entries[entryIndex];
        if (chunkEnd < entryPosition) break;
        const overlapStart = Math.max(entryPosition, chunkOffset);
        const overlapEnd = Math.min(entryPosition + entry.size, chunkEnd);
        if (overlapEnd > overlapStart) {
          state = crc32Update(state, plaintext.subarray(overlapStart - chunkOffset, overlapEnd - chunkOffset));
        }
        if (chunkEnd < entryPosition + entry.size) break;
        assertStream(((state ^ 0xffff_ffff) >>> 0) === entry.crc);
        entryIndex += 1;
        if (entryIndex < this.entries.length) {
          entryPosition = this.entries[entryIndex].dataOffset;
          state = 0xffff_ffff;
        }
      }
      framePosition += 20 + ciphertextLength;
      await report(this.options, { phase: 'verifying', completedBytes: chunkOffset + plaintext.length, totalBytes: header.plaintextBytes });
      await yieldEvery(index + 1);
    }
    assertStream(entryIndex === this.entries.length && framePosition === this.archiveOffset + header.ciphertextBytes - (header.chunkCount + 1) * TAG_BYTES);
  }
}

/** STORE ZIP reader over either a TKB3 plain stream or an authenticated TKB3 stream. */
export class BackupStreamReader {
  private closed = false;
  private closing?: Promise<void>;

  private constructor(
    private readonly adapter: BackupFileAdapter,
    private readonly handle: BackupFileHandle,
    private readonly source: ByteSource,
    private readonly entries: ZipEntry[],
    private readonly entryMap: Map<string, ZipEntry>,
    private readonly options?: BackupStreamOptions,
    private readonly encryptedSource?: EncryptedByteSource,
  ) {}

  static async open(
    adapter: BackupFileAdapter,
    uri: string,
    password?: string,
    options?: BackupStreamOptions,
  ): Promise<BackupStreamReader> {
    let handle: BackupFileHandle | undefined;
    let encryptedSource: EncryptedByteSource | undefined;
    try {
      handle = await adapter.openFile(uri);
      const fileSize = await handleSize(handle);
      assertStream(fileSize >= 8 && fileSize <= MAX_BACKUP_FILE_BYTES);
      const prefix = await readExact(handle, 0, 8);
      assertStream(Base64.fromUint8Array(prefix.subarray(0, 4)) === Base64.fromUint8Array(MAGIC));
      const headerLength = readUint32(prefix, 4);
      assertStream(headerLength > 0 && headerLength <= MAX_HEADER_BYTES && 8 + headerLength + 22 <= fileSize);
      const headerBytes = await readExact(handle, 8, headerLength);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes));
      } catch {
        corrupted();
      }
      assertStream(value !== null && typeof value === 'object' && !Array.isArray(value));
      const header = value as Record<string, unknown>;
      let source: ByteSource;
      if (header.format === 'ticketkeeper-plain-stream') {
        assertStream(header.version === 1 && validInteger(header.plaintextBytes, 22, MAX_BACKUP_FILE_BYTES));
        assertStream(8 + headerLength + header.plaintextBytes === fileSize);
        source = new HandleByteSource(handle, header.plaintextBytes, 8 + headerLength);
      } else {
        assertStream(header.format === 'ticketkeeper-encrypted-stream');
        assertStream(typeof password === 'string' && password.length >= MIN_IMPORT_BACKUP_PASSWORD_LENGTH && password.length <= MAX_IMPORT_BACKUP_PASSWORD_LENGTH);
        const parsed = parseHeader(headerBytes);
        encryptedSource = await EncryptedByteSource.create(handle, fileSize, headerBytes, parsed.header, parsed.salt, password, options);
        source = encryptedSource;
      }
      const entries = await readZipDirectory(source);
      return new BackupStreamReader(adapter, handle, source, entries, new Map(entries.map(entry => [entry.name, entry])), options, encryptedSource);
    } catch {
      encryptedSource?.clearKey();
      try {
        if (handle) await closeHandleWithRetry(handle);
      } catch {
        // Preserve the uniform corruption/password error.
      }
      corrupted();
    }
  }

  listEntryNames(): string[] {
    this.assertOpen();
    return this.entries.map(entry => entry.name);
  }

  async readText(name: string): Promise<string> {
    this.assertOpen();
    assertStream(TEXT_ENTRIES.has(name));
    const entry = this.entryMap.get(name);
    assertStream(entry && entry.size <= MAX_BACKUP_ENTRY_BYTES);
    const bytes = await this.readEntry(entry);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      corrupted();
    }
  }

  async extractEntryToFile(name: string, targetPath: string): Promise<void> {
    this.assertOpen();
    const entry = this.entryMap.get(name);
    assertStream(entry && !TEXT_ENTRIES.has(name));
    const target = await this.adapter.createFile(targetPath);
    try {
      let position = 0;
      let state = 0xffff_ffff;
      while (position < entry.size) {
        const length = Math.min(BACKUP_STREAM_CHUNK_BYTES, entry.size - position);
        const chunk = await this.source.readAt(entry.dataOffset + position, length);
        state = crc32Update(state, chunk);
        await writeAll(target, position, chunk);
        position += length;
        await report(this.options, { phase: 'extracting', completedBytes: position, totalBytes: entry.size, entryName: name });
      }
      assertStream(((state ^ 0xffff_ffff) >>> 0) === entry.crc);
      await closeHandleWithRetry(target);
    } catch (error) {
      try {
        await closeHandleWithRetry(target);
      } catch {
        // Preserve the original extraction error.
      }
      try {
        await target.delete();
      } catch {
        // Preserve the original extraction error.
      }
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.closing) return this.closing;
    this.closing = (async () => {
      this.encryptedSource?.clearKey();
      await this.handle.close();
      this.closed = true;
    })().finally(() => {
      // 关闭失败时允许调用方重试，不能提前标记为已关闭。
      this.closing = undefined;
    });
    return this.closing;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('备份读取器已关闭');
  }

  private async readEntry(entry: ZipEntry): Promise<Uint8Array> {
    const result = new Uint8Array(entry.size);
    let position = 0;
    let state = 0xffff_ffff;
    while (position < entry.size) {
      const length = Math.min(BACKUP_STREAM_CHUNK_BYTES, entry.size - position);
      const chunk = await this.source.readAt(entry.dataOffset + position, length);
      state = crc32Update(state, chunk);
      result.set(chunk, position);
      position += length;
    }
    assertStream(((state ^ 0xffff_ffff) >>> 0) === entry.crc);
    return result;
  }
}

export function createBackupWriter(
  adapter: BackupFileAdapter,
  destinationPath: string,
  password: string | undefined,
  options?: BackupStreamOptions,
): Promise<BackupStreamWriter> {
  return BackupStreamWriter.create(adapter, destinationPath, password, options);
}

export function openBackupFile(
  adapter: BackupFileAdapter,
  uri: string,
  password?: string,
  options?: BackupStreamOptions,
): Promise<BackupStreamReader> {
  return BackupStreamReader.open(adapter, uri, password, options);
}

/** 保留关闭失败的 reader 实例，稍后重试同一句柄，而不是只保留已失效的路径。 */
export class BackupReaderReleaseRegistry {
  private readonly retained = new Map<BackupStreamReader, string | undefined>();

  async release(reader: BackupStreamReader, sourceUri?: string): Promise<boolean> {
    try {
      await reader.close();
    } catch {
      this.retained.set(reader, sourceUri);
      return false;
    }
    this.retained.delete(reader);
    return true;
  }

  async retry(): Promise<Array<{ reader: BackupStreamReader; sourceUri?: string }>> {
    const released: Array<{ reader: BackupStreamReader; sourceUri?: string }> = [];
    for (const [reader, sourceUri] of [...this.retained]) {
      if (await this.release(reader, sourceUri)) released.push({ reader, sourceUri });
    }
    return released;
  }
}
