let mockRandomSeed = 0;
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => {
    mockRandomSeed += 1;
    return Uint8Array.from({ length }, (_, index) => (mockRandomSeed * 29 + index) & 0xff);
  }),
}), { virtual: true });

import JSZip from 'jszip';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import {
  BACKUP_STREAM_CHUNK_BYTES,
  BackupFileAdapter,
  BackupFileHandle,
  BackupReaderReleaseRegistry,
  createBackupWriter,
  openBackupFile,
} from './BackupStreamService';

jest.setTimeout(60_000);

const PASSWORD = 'pass1234';
const CORRUPT = '备份密码错误或备份已损坏';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

type MemoryFile = {
  bytes: Uint8Array;
  closed: boolean;
  deleted: boolean;
  maxRead: number;
  maxWrite: number;
  handle?: BackupFileHandle;
};

class MemoryAdapter implements BackupFileAdapter {
  readonly files = new Map<string, MemoryFile>();
  readonly operations: string[] = [];

  async createFile(uri: string): Promise<BackupFileHandle> {
    this.operations.push(`create:${uri}`);
    if (this.files.has(uri)) throw new Error('file already exists');
    const file: MemoryFile = { bytes: new Uint8Array(0), closed: false, deleted: false, maxRead: 0, maxWrite: 0 };
    this.files.set(uri, file);
    file.handle = this.handle(uri, file);
    return file.handle;
  }

  async openFile(uri: string): Promise<BackupFileHandle> {
    this.operations.push(`open:${uri}`);
    const file = this.files.get(uri);
    if (!file) throw new Error('file not found');
    file.closed = false;
    file.handle = this.handle(uri, file);
    return file.handle;
  }

  put(uri: string, bytes: Uint8Array): void {
    this.files.set(uri, { bytes: bytes.slice(), closed: false, deleted: false, maxRead: 0, maxWrite: 0 });
  }

  bytes(uri: string): Uint8Array {
    const bytes = this.files.get(uri)?.bytes;
    if (!bytes) throw new Error(`missing ${uri}`);
    return bytes;
  }

  private handle(uri: string, file: MemoryFile): BackupFileHandle {
    return {
      get size() { return file.deleted ? null : file.bytes.length; },
      readAt: async (position, length) => {
        if (file.closed) throw new Error('closed');
        if (position < 0 || length < 0 || position + length > file.bytes.length) throw new Error(`read out of bounds ${uri}: ${position}+${length}>${file.bytes.length}`);
        file.maxRead = Math.max(file.maxRead, length);
        return file.bytes.slice(position, position + length);
      },
      writeAt: async (position, bytes) => {
        if (file.closed) throw new Error('closed');
        if (position < 0 || position + bytes.length > 0xffff_ffff) throw new Error('write out of bounds');
        file.maxWrite = Math.max(file.maxWrite, bytes.length);
        const next = new Uint8Array(Math.max(file.bytes.length, position + bytes.length));
        next.set(file.bytes);
        next.set(bytes, position);
        file.bytes = next;
        return bytes.length;
      },
      delete: async () => {
        file.closed = true;
        file.deleted = true;
        this.files.delete(uri);
        this.operations.push(`delete:${uri}`);
      },
      close: async () => {
        file.closed = true;
        this.operations.push(`close:${uri}`);
      },
    };
  }
}

function pattern(length: number, seed = 1): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (index * 31 + seed * 17) & 0xff);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function headerLength(bytes: Uint8Array): number {
  return view(bytes).getUint32(4, true);
}

function headerJson(bytes: Uint8Array): Record<string, any> {
  const length = headerLength(bytes);
  return JSON.parse(decoder.decode(bytes.subarray(8, 8 + length)));
}

function plainBackup(zip: Uint8Array): Uint8Array {
  const header = encoder.encode(JSON.stringify({ format: 'ticketkeeper-plain-stream', version: 1, plaintextBytes: zip.length }));
  return concat(new Uint8Array([0x54, 0x4b, 0x42, 0x33]), uint32LE(header.length), header, zip);
}

function uint32LE(value: number): Uint8Array {
  return new Uint8Array([value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]);
}

function uint32BE(value: number): Uint8Array {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffff_ffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffff_ffff) >>> 0;
}

function set16(bytes: Uint8Array, offset: number, value: number): void {
  view(bytes).setUint16(offset, value, true);
}

function set32(bytes: Uint8Array, offset: number, value: number): void {
  view(bytes).setUint32(offset, value, true);
}

/** Independent, tiny STORE ZIP fixture builder (always UTF-8, no ZIP64). */
function makeZip(entries: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const local = new Uint8Array(30 + name.length + entry.bytes.length);
    set32(local, 0, 0x04034b50);
    set16(local, 4, 20);
    set16(local, 6, 0x0800);
    set16(local, 10, 0x21);
    set32(local, 14, crc32(entry.bytes));
    set32(local, 18, entry.bytes.length);
    set32(local, 22, entry.bytes.length);
    set16(local, 26, name.length);
    local.set(name, 30);
    local.set(entry.bytes, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    set32(central, 0, 0x02014b50);
    set16(central, 4, 20);
    set16(central, 6, 20);
    set16(central, 8, 0x0800);
    set16(central, 12, 0x21);
    set32(central, 16, crc32(entry.bytes));
    set32(central, 20, entry.bytes.length);
    set32(central, 24, entry.bytes.length);
    set16(central, 28, name.length);
    set32(central, 42, offset);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }
  const central = concat(...centrals);
  const end = new Uint8Array(22);
  set32(end, 0, 0x06054b50);
  set16(end, 8, entries.length);
  set16(end, 10, entries.length);
  set32(end, 12, central.length);
  set32(end, 16, offset);
  return concat(...locals, central, end);
}

function centralPosition(zip: Uint8Array, index: number): number {
  const end = zip.length - 22;
  const centralOffset = view(zip).getUint32(end + 16, true);
  let position = centralOffset;
  for (let current = 0; current < index; current += 1) {
    position += 46 + view(zip).getUint16(position + 28, true);
  }
  return position;
}

function localPosition(zip: Uint8Array, index: number): number {
  return view(zip).getUint32(centralPosition(zip, index) + 42, true);
}

async function exportRoundtrip(
  adapter: MemoryAdapter,
  images: { name: string; bytes: Uint8Array }[],
  password = PASSWORD,
): Promise<string> {
  const uri = '/backup.tkb3';
  const writer = await createBackupWriter(adapter, uri, password);
  await writer.addText('manifest.json', JSON.stringify({ format: 3, private: true }));
  await writer.addText('data.json', JSON.stringify({ tickets: ['票据'] }));
  for (const image of images) {
    adapter.put(`/source/${image.name}`, image.bytes);
    await writer.addFileFromPath(image.name, `/source/${image.name}`, image.bytes.length);
  }
  await writer.closeAndVerify();
  return uri;
}

describe('BackupStreamService', () => {
  beforeEach(() => { mockRandomSeed = 0; });

  it('加密 roundtrip，按 <=256KiB 复制并关闭所有句柄', async () => {
    const adapter = new MemoryAdapter();
    const images = [
      { name: 'images/票据/a.jpg', bytes: pattern(BACKUP_STREAM_CHUNK_BYTES, 2) },
      { name: 'images/b.png', bytes: pattern(BACKUP_STREAM_CHUNK_BYTES + 137, 3) },
    ];
    const progress: string[] = [];
    const writer = await createBackupWriter(adapter, '/backup.tkb3', PASSWORD, { onProgress: item => { progress.push(item.phase); } });
    await writer.addText('manifest.json', '{"format":3}');
    await writer.addText('data.json', '{"tickets":[]}');
    for (const image of images) {
      adapter.put(`/source/${image.name}`, image.bytes);
      await writer.addFileFromPath(image.name, `/source/${image.name}`, image.bytes.length);
    }
    await writer.closeAndVerify();
    await writer.close();

    const backup = adapter.bytes('/backup.tkb3');
    const header = headerJson(backup);
    expect(decoder.decode(backup.subarray(0, 4))).toBe('TKB3');
    expect(header).toMatchObject({ format: 'ticketkeeper-encrypted-stream', version: 3, chunkBytes: BACKUP_STREAM_CHUNK_BYTES });
    expect(header.kdf).toMatchObject({ algorithm: 'PBKDF2-SHA-256', iterations: 210_000 });
    expect(header.chunkCount).toBe(Math.ceil(header.plaintextBytes / BACKUP_STREAM_CHUNK_BYTES));
    expect(header.chunkCount).toBeGreaterThan(1);
    expect(backup.length).toBe(8 + headerLength(backup) + (header.chunkCount + 1) * 20 + header.ciphertextBytes);
    expect(progress).toEqual(expect.arrayContaining(['writing', 'verifying']));

    const reader = await openBackupFile(adapter, '/backup.tkb3', PASSWORD, { onProgress: item => { progress.push(item.phase); } });
    expect(JSON.parse(await reader.readText('manifest.json'))).toEqual({ format: 3 });
    expect(JSON.parse(await reader.readText('data.json'))).toEqual({ tickets: [] });
    for (const image of images) {
      const target = `/restored/${image.name}`;
      await reader.extractEntryToFile(image.name, target);
      expect(adapter.bytes(target)).toEqual(image.bytes);
    }
    await expect(reader.readText('images/b.png')).rejects.toThrow(CORRUPT);
    await reader.close();
    await reader.close();
    expect(progress).toEqual(expect.arrayContaining(['decrypting', 'extracting']));
    for (const file of adapter.files.values()) expect(file.closed).toBe(true);
    for (const image of images) expect(adapter.files.get(`/source/${image.name}`)?.maxRead).toBeLessThanOrEqual(BACKUP_STREAM_CHUNK_BYTES);
    expect(adapter.files.get('/backup.tkb3')?.maxRead).toBeLessThanOrEqual(BACKUP_STREAM_CHUNK_BYTES + 16);
  });

  it('兼容无 saltEncoding 的 raw 盐历史流式备份', async () => {
    const adapter = new MemoryAdapter();
    const uri = '/legacy-raw-salt.tkb3';
    const writer = await createBackupWriter(adapter, uri, PASSWORD);
    await writer.addText('manifest.json', '{"format":3}');
    await writer.addText('data.json', '{"legacy":"raw-salt"}');
    await writer.closeAndVerify();

    const modern = adapter.bytes(uri);
    const oldHeader = { ...headerJson(modern) };
    delete oldHeader.kdf.saltEncoding;
    // 旧实现保留固定长度 header，并用空格填充 JSON 后的区域；认证覆盖的是实际 headerLength。
    const oldJson = encoder.encode(JSON.stringify(oldHeader));
    const paddedHeaderLength = headerLength(modern);
    expect(oldJson.length).toBeLessThanOrEqual(paddedHeaderLength);
    const oldHeaderBytes = new Uint8Array(paddedHeaderLength).fill(0x20);
    oldHeaderBytes.set(oldJson);

    const salt = Base64.toUint8Array(oldHeader.kdf.salt);
    const iterations = oldHeader.kdf.iterations;
    const key = pbkdf2(sha256, PASSWORD, salt, { c: iterations, dkLen: 32 });
    const modernKey = pbkdf2(sha256, PASSWORD, encoder.encode(oldHeader.kdf.salt), { c: iterations, dkLen: 32 });
    const aadPrefix = encoder.encode('ticketkeeper-backup:v3:');
    const modernHeaderBytes = modern.subarray(8, 8 + paddedHeaderLength);
    const frames: Uint8Array[] = [];
    let position = 8 + paddedHeaderLength;
    for (let index = 0; index < oldHeader.chunkCount + 1; index += 1) {
      const prefix = modern.subarray(position, position + 20);
      const ciphertextLength = view(modern).getUint32(position + 4, false);
      const nonce = prefix.subarray(8, 20);
      const ciphertext = modern.subarray(position + 20, position + 20 + ciphertextLength);
      const modernAad = concat(aadPrefix, modernHeaderBytes, uint32BE(index));
      const plaintext = chacha20poly1305(modernKey, nonce, modernAad).decrypt(ciphertext);
      const aad = concat(aadPrefix, oldHeaderBytes, uint32BE(index));
      const reencrypted = chacha20poly1305(key, nonce, aad).encrypt(plaintext);
      frames.push(concat(uint32BE(index), uint32BE(reencrypted.length), nonce, reencrypted));
      position += 20 + ciphertextLength;
    }
    expect(position).toBe(modern.length);
    adapter.put(uri, concat(modern.subarray(0, 8), oldHeaderBytes, ...frames));

    const reader = await openBackupFile(adapter, uri, PASSWORD);
    await expect(reader.readText('data.json')).resolves.toBe('{"legacy":"raw-salt"}');
    await reader.close();
  });

  it('无密码 roundtrip，写定长明文 header 且文件大小正好 header+ZIP', async () => {
    const adapter = new MemoryAdapter();
    const image = pattern(BACKUP_STREAM_CHUNK_BYTES + 137, 3);
    const progress: string[] = [];
    const writer = await createBackupWriter(adapter, '/plain-backup.tkb3', undefined, { onProgress: item => { progress.push(item.phase); } });
    await writer.addText('manifest.json', '{"format":3}');
    await writer.addText('data.json', '{"tickets":[]}');
    adapter.put('/source/plain.jpg', image);
    await writer.addFileFromPath('images/plain.jpg', '/source/plain.jpg', image.length);
    await writer.closeAndVerify();
    await writer.close();

    const backup = adapter.bytes('/plain-backup.tkb3');
    const header = headerJson(backup);
    expect(decoder.decode(backup.subarray(0, 4))).toBe('TKB3');
    expect(header).toMatchObject({ format: 'ticketkeeper-plain-stream', version: 1 });
    expect(header.plaintextBytes).toBe(backup.length - 8 - headerLength(backup));
    expect(backup.length).toBe(8 + headerLength(backup) + header.plaintextBytes);
    expect(backup.subarray(8 + encoder.encode(JSON.stringify(header)).length, 8 + headerLength(backup)).every(byte => byte === 0x20)).toBe(true);
    expect(progress).toContain('verifying');

    const reader = await openBackupFile(adapter, '/plain-backup.tkb3');
    expect(JSON.parse(await reader.readText('manifest.json'))).toEqual({ format: 3 });
    expect(JSON.parse(await reader.readText('data.json'))).toEqual({ tickets: [] });
    await reader.extractEntryToFile('images/plain.jpg', '/restored/plain.jpg');
    expect(adapter.bytes('/restored/plain.jpg')).toEqual(image);
    await reader.close();
    for (const file of adapter.files.values()) expect(file.closed).toBe(true);
    expect(adapter.files.get('/source/plain.jpg')?.maxRead).toBeLessThanOrEqual(BACKUP_STREAM_CHUNK_BYTES);
    expect(adapter.files.get('/plain-backup.tkb3')?.maxRead).toBeLessThanOrEqual(BACKUP_STREAM_CHUNK_BYTES);
  });

  it('写出的明文 ZIP 可由独立 JSZip 解析并通过 CRC', async () => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/interop.tkb3', undefined);
    await writer.addText('manifest.json', '{"version":2}');
    await writer.addText('data.json', '{"tickets":[]}');
    const image = pattern(1027, 11);
    adapter.put('/source/interop.jpg', image);
    await writer.addFileFromPath('images/local/a/0.jpg', '/source/interop.jpg', image.length);
    await writer.closeAndVerify();
    const backup = adapter.bytes('/interop.tkb3');
    const zipBytes = backup.subarray(8 + headerLength(backup));
    const zip = await JSZip.loadAsync(zipBytes, { checkCRC32: true });
    expect(Object.keys(zip.files).sort()).toEqual(['data.json', 'images/local/a/0.jpg', 'manifest.json']);
    expect(await zip.file('manifest.json')!.async('string')).toBe('{"version":2}');
    expect(await zip.file('images/local/a/0.jpg')!.async('uint8array')).toEqual(image);
  });

  it('无密码 closeAndVerify 读取 central directory 并拒绝明文 archive CRC 损坏', async () => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/plain-crc.tkb3', undefined);
    await writer.addText('manifest.json', '{}');
    await writer.addText('data.json', '{}');
    const file = adapter.files.get('/plain-crc.tkb3')!;
    const writeAt = file.handle!.writeAt;
    let corrupted = false;
    jest.spyOn(file.handle!, 'writeAt').mockImplementation(async (position, bytes) => {
      await writeAt(position, bytes);
      if (!corrupted && bytes.length === 22 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x05 && bytes[3] === 0x06) {
        const archiveOffset = 8 + headerLength(file.bytes);
        file.bytes[archiveOffset + 30 + encoder.encode('manifest.json').length] ^= 0xff;
        corrupted = true;
      }
      return bytes.length;
    });
    await expect(writer.closeAndVerify()).rejects.toThrow(CORRUPT);
    expect(corrupted).toBe(true);
    expect(adapter.files.has('/plain-crc.tkb3')).toBe(false);
    expect(file.closed).toBe(true);
  });

  it.each([
    ['header 长度', (backup: Uint8Array) => { set32(backup, 4, headerLength(backup) + 1); }],
    ['plaintextBytes 大小', (backup: Uint8Array) => {
      const header = headerJson(backup);
      header.plaintextBytes += 1;
      const raw = encoder.encode(JSON.stringify(header));
      backup.set(raw, 8);
    }],
    ['EOCD 尾部数据', (backup: Uint8Array) => { backup[backup.length - 1] ^= 1; }],
  ])('拒绝无密码备份%s篡改', async (_name, mutate) => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/plain-valid.tkb3', undefined);
    await writer.addText('manifest.json', '{}');
    await writer.addText('data.json', '{}');
    await writer.closeAndVerify();
    const changed = adapter.bytes('/plain-valid.tkb3').slice();
    mutate(changed);
    adapter.put('/plain-invalid.tkb3', changed);
    await expect(openBackupFile(adapter, '/plain-invalid.tkb3')).rejects.toThrow(CORRUPT);
    expect(adapter.files.get('/plain-invalid.tkb3')?.closed).toBe(true);
  });

  it('支持 TKB3 明文流，并拒绝越界路径和重复导出路径', async () => {
    const adapter = new MemoryAdapter();
    const zip = makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{"plain":true}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: pattern(19, 7) },
    ]);
    adapter.put('/plain.tkb3', plainBackup(zip));
    const reader = await openBackupFile(adapter, '/plain.tkb3');
    expect(await reader.readText('manifest.json')).toBe('{"plain":true}');
    await reader.extractEntryToFile('images/a.jpg', '/restored.jpg');
    expect(adapter.bytes('/restored.jpg')).toEqual(pattern(19, 7));
    await reader.close();

    const writer = await createBackupWriter(adapter, '/paths.tkb3', PASSWORD);
    await expect(writer.addText('../escape.json', '{}')).rejects.toThrow('备份文件路径无效');
    await writer.addText('manifest.json', '{}');
    await expect(writer.addText('manifest.json', '{}')).rejects.toThrow(CORRUPT);
    await writer.close();
    expect(adapter.files.has('/paths.tkb3')).toBe(false);
  });

  it('明文 ZIP 数据 CRC 损坏时拒绝读取和提取，并清理目标', async () => {
    const original = makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: pattern(40, 4) },
    ]);
    const dataCorrupt = original.slice();
    const imageLocal = localPosition(dataCorrupt, 2);
    dataCorrupt[imageLocal + 30 + view(dataCorrupt).getUint16(imageLocal + 26, true) + 10] ^= 0xff;
    const adapter = new MemoryAdapter();
    adapter.put('/crc.tkb3', plainBackup(dataCorrupt));
    const reader = await openBackupFile(adapter, '/crc.tkb3');
    await expect(reader.extractEntryToFile('images/a.jpg', '/bad.jpg')).rejects.toThrow(CORRUPT);
    expect(adapter.files.has('/bad.jpg')).toBe(false);
    await reader.close();

    const textCorrupt = original.slice();
    const textLocal = localPosition(textCorrupt, 0);
    textCorrupt[textLocal + 30 + view(textCorrupt).getUint16(textLocal + 26, true) + 1] ^= 0xff;
    adapter.put('/text-crc.tkb3', plainBackup(textCorrupt));
    const textReader = await openBackupFile(adapter, '/text-crc.tkb3');
    await expect(textReader.readText('manifest.json')).rejects.toThrow(CORRUPT);
    await textReader.close();
  });

  it('错密码、缺失密码、密文损坏、截断和尾部附加数据统一报错', async () => {
    const adapter = new MemoryAdapter();
    const uri = await exportRoundtrip(adapter, [{ name: 'images/a.jpg', bytes: pattern(100, 5) }]);
    const backup = adapter.bytes(uri);

    await expect(openBackupFile(adapter, uri, 'wrong-password')).rejects.toThrow(CORRUPT);
    await expect(openBackupFile(adapter, uri)).rejects.toThrow(CORRUPT);
    const flipped = backup.slice();
    flipped[flipped.length - 1] ^= 1;
    adapter.put('/flipped.tkb3', flipped);
    await expect(openBackupFile(adapter, '/flipped.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);
    adapter.put('/truncated.tkb3', backup.slice(0, -1));
    await expect(openBackupFile(adapter, '/truncated.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);
    adapter.put('/trailing.tkb3', concat(backup, new Uint8Array([0])));
    await expect(openBackupFile(adapter, '/trailing.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);
    for (const file of adapter.files.values()) expect(file.closed).toBe(true);
  });

  it('拒绝认证帧重排、重复 nonce 和 header 篡改', async () => {
    const adapter = new MemoryAdapter();
    const uri = await exportRoundtrip(adapter, [
      { name: 'images/a.jpg', bytes: pattern(BACKUP_STREAM_CHUNK_BYTES + 11, 8) },
    ]);
    const backup = adapter.bytes(uri);
    const header = headerJson(backup);
    const start = 8 + headerLength(backup);
    const firstLength = 20 + view(backup).getUint32(start + 4, false);
    const secondOffset = start + firstLength;
    const secondLength = 20 + view(backup).getUint32(secondOffset + 4, false);
    const reordered = concat(
      backup.subarray(0, start),
      backup.subarray(secondOffset, secondOffset + secondLength),
      backup.subarray(start, start + firstLength),
      backup.subarray(secondOffset + secondLength),
    );
    adapter.put('/reordered.tkb3', reordered);
    await expect(openBackupFile(adapter, '/reordered.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);

    const repeatedNonce = backup.slice();
    repeatedNonce.set(backup.subarray(start + 8, start + 20), secondOffset + 8);
    adapter.put('/nonce.tkb3', repeatedNonce);
    await expect(openBackupFile(adapter, '/nonce.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);

    const alteredHeader = backup.slice();
    alteredHeader[8 + 2] ^= 1; // Authenticated raw header byte, still valid UTF-8 JSON.
    adapter.put('/header.tkb3', alteredHeader);
    await expect(openBackupFile(adapter, '/header.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);
  });

  it.each([
    ['chunkBytes=0', (header: Record<string, any>) => { header.chunkBytes = 0; }],
    ['chunkBytes=1', (header: Record<string, any>) => { header.chunkBytes = 1; header.chunkCount = header.plaintextBytes; header.ciphertextBytes = header.plaintextBytes + 16 * (header.chunkCount + 1); }],
    ['chunkCount mismatch', (header: Record<string, any>) => { header.chunkCount += 1; }],
    ['ciphertextBytes mismatch', (header: Record<string, any>) => { header.ciphertextBytes -= 1; }],
    ['bad salt', (header: Record<string, any>) => { header.kdf.salt = 'AAAA'; }],
    ['bad iterations', (header: Record<string, any>) => { header.kdf.iterations = 209999; }],
    ['bad version', (header: Record<string, any>) => { header.version = 2; }],
  ])('拒绝非法 TKB3 header: %s', async (_name, mutate) => {
    const adapter = new MemoryAdapter();
    const uri = await exportRoundtrip(adapter, [{ name: 'images/a.jpg', bytes: pattern(10, 9) }]);
    const backup = adapter.bytes(uri);
    const header = headerJson(backup);
    mutate(header);
    const raw = encoder.encode(JSON.stringify(header));
    const changed = concat(backup.subarray(0, 4), uint32LE(raw.length), raw, backup.subarray(8 + headerLength(backup)));
    adapter.put('/invalid-header.tkb3', changed);
    await expect(openBackupFile(adapter, '/invalid-header.tkb3', PASSWORD)).rejects.toThrow(CORRUPT);
  });

  it('拒绝 central directory 重复路径', async () => {
    const zip = makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: pattern(8, 1) },
      { name: 'images/b.jpg', bytes: pattern(8, 2) },
    ]);
    const central = centralPosition(zip, 3);
    const nameLength = view(zip).getUint16(central + 28, true);
    zip.set(encoder.encode('images/a.jpg').subarray(0, nameLength), central + 46);
    const adapter = new MemoryAdapter();
    adapter.put('/duplicate.tkb3', plainBackup(zip));
    await expect(openBackupFile(adapter, '/duplicate.tkb3')).rejects.toThrow(CORRUPT);
  });

  it.each([
    ['central offset beyond EOCD', (zip: Uint8Array) => { set32(zip, zip.length - 6, view(zip).getUint32(zip.length - 6, true) + 1); }],
    ['central size beyond EOCD', (zip: Uint8Array) => { set32(zip, zip.length - 10, 0xffffffff); }],
    ['local offset beyond central', (zip: Uint8Array) => { set32(zip, centralPosition(zip, 2) + 42, zip.length); }],
    ['overlapping local entries', (zip: Uint8Array) => { set32(zip, centralPosition(zip, 3) + 42, localPosition(zip, 2)); }],
  ])('拒绝 central directory 边界攻击: %s', async (_name, mutate) => {
    const zip = makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: pattern(8, 1) },
      { name: 'images/b.jpg', bytes: pattern(8, 2) },
    ]);
    mutate(zip);
    const adapter = new MemoryAdapter();
    adapter.put('/bounds.tkb3', plainBackup(zip));
    await expect(openBackupFile(adapter, '/bounds.tkb3')).rejects.toThrow(CORRUPT);
  });

  it.each([
    ['central DEFLATE', (zip: Uint8Array) => { set16(zip, centralPosition(zip, 2) + 10, 8); }],
    ['local DEFLATE', (zip: Uint8Array) => { set16(zip, localPosition(zip, 2) + 8, 8); }],
    ['encrypted flag', (zip: Uint8Array) => { set16(zip, centralPosition(zip, 2) + 8, 0x0801); }],
    ['ZIP64 count', (zip: Uint8Array) => { set16(zip, zip.length - 14, 0xffff); }],
  ])('拒绝不支持的 ZIP 编码: %s', async (_name, mutate) => {
    const zip = makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: pattern(8, 1) },
    ]);
    mutate(zip);
    const adapter = new MemoryAdapter();
    adapter.put('/method.tkb3', plainBackup(zip));
    await expect(openBackupFile(adapter, '/method.tkb3')).rejects.toThrow(CORRUPT);
  });

  it('校验源大小、单图限制、密码必选和失败清理', async () => {
    const adapter = new MemoryAdapter();
    await expect(createBackupWriter(adapter, '/short.tkb3', 'ab')).rejects.toThrow('备份密码长度需为 4 至 8 个字符');
    const writer = await createBackupWriter(adapter, '/limits.tkb3', PASSWORD);
    await expect(writer.addFileFromPath('images/huge.jpg', '/missing', 20 * 1024 * 1024 + 1)).rejects.toThrow('单张备份图片超出大小限制');
    adapter.put('/wrong-size.jpg', pattern(3, 1));
    await expect(writer.addFileFromPath('images/a.jpg', '/wrong-size.jpg', 4)).rejects.toThrow(CORRUPT);
    await writer.close();
    expect(adapter.files.has('/limits.tkb3')).toBe(false);
    expect(adapter.files.get('/wrong-size.jpg')?.closed).toBe(true);
    await expect(writer.addText('manifest.json', '{}')).rejects.toThrow('备份写入器已关闭');
  });

  it('closeAndVerify 写失败时删除不完整备份并释放句柄', async () => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/failed.tkb3', PASSWORD);
    await writer.addText('manifest.json', '{}');
    await writer.addText('data.json', '{}');
    const file = adapter.files.get('/failed.tkb3')!;
    jest.spyOn(file.handle!, 'writeAt').mockRejectedValueOnce(new Error('disk full'));
    const closeAndVerify = writer.closeAndVerify();
    await expect(closeAndVerify).rejects.toThrow();
    expect(adapter.files.has('/failed.tkb3')).toBe(false);
    expect(file.closed).toBe(true);
  });

  it('writer 首次 close 失败后仍删除不完整文件', async () => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/close-failed.tkb3', PASSWORD);
    await writer.addText('manifest.json', '{}');
    const file = adapter.files.get('/close-failed.tkb3')!;
    const close = file.handle!.close.bind(file.handle);
    jest.spyOn(file.handle!, 'close').mockRejectedValueOnce(new Error('close unavailable')).mockImplementation(close);

    await expect(writer.close()).rejects.toThrow('close unavailable');
    expect(adapter.files.has('/close-failed.tkb3')).toBe(false);
    expect(file.closed).toBe(true);
  });

  it.each([undefined, PASSWORD])('closeAndVerify 首次 close 失败后重试成功并保留完整备份（password=%s）', async password => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/verified-close.tkb3', password);
    await writer.addText('manifest.json', '{}');
    await writer.addText('data.json', '{}');
    const file = adapter.files.get('/verified-close.tkb3')!;
    const close = file.handle!.close.bind(file.handle);
    jest.spyOn(file.handle!, 'close').mockRejectedValueOnce(new Error('close unavailable')).mockImplementation(close);

    await expect(writer.closeAndVerify()).resolves.toBeUndefined();
    expect(writer.isVerified).toBe(true);
    expect(file.closed).toBe(true);
    expect(adapter.files.has('/verified-close.tkb3')).toBe(true);
    const reader = await openBackupFile(adapter, '/verified-close.tkb3', password);
    expect(reader.listEntryNames()).toEqual(['manifest.json', 'data.json']);
    await reader.close();
  });

  it('提取目标首次 close 失败时重试并保留已校验文件', async () => {
    const image = pattern(64, 12);
    const adapter = new MemoryAdapter();
    adapter.put('/extract-close.tkb3', plainBackup(makeZip([
      { name: 'manifest.json', bytes: encoder.encode('{}') },
      { name: 'data.json', bytes: encoder.encode('{}') },
      { name: 'images/a.jpg', bytes: image },
    ])));
    const reader = await openBackupFile(adapter, '/extract-close.tkb3');
    const originalCreate = adapter.createFile.bind(adapter);
    let closeSpy: jest.SpyInstance;
    jest.spyOn(adapter, 'createFile').mockImplementation(async uri => {
      const handle = await originalCreate(uri);
      if (uri === '/restored-close.jpg') {
        const close = handle.close.bind(handle);
        closeSpy = jest.spyOn(handle, 'close')
          .mockRejectedValueOnce(new Error('close unavailable'))
          .mockImplementation(close);
      }
      return handle;
    });

    await expect(reader.extractEntryToFile('images/a.jpg', '/restored-close.jpg')).resolves.toBeUndefined();
    expect(closeSpy!).toHaveBeenCalledTimes(2);
    expect(adapter.bytes('/restored-close.jpg')).toEqual(image);
    expect(adapter.files.get('/restored-close.jpg')?.closed).toBe(true);
    await reader.close();
  });

  it('源图片句柄首次 close 失败时重试关闭', async () => {
    const adapter = new MemoryAdapter();
    const writer = await createBackupWriter(adapter, '/source-close.tkb3', PASSWORD);
    adapter.put('/source.jpg', pattern(128, 4));
    const originalOpen = adapter.openFile.bind(adapter);
    let closeSpy: jest.SpyInstance;
    jest.spyOn(adapter, 'openFile').mockImplementation(async uri => {
      const handle = await originalOpen(uri);
      if (uri === '/source.jpg') {
        const close = handle.close.bind(handle);
        closeSpy = jest.spyOn(handle, 'close')
          .mockRejectedValueOnce(new Error('close unavailable'))
          .mockImplementation(close);
      }
      return handle;
    });

    await writer.addFileFromPath('images/source.jpg', '/source.jpg', 128);
    expect(closeSpy!).toHaveBeenCalledTimes(2);
    expect(adapter.files.get('/source.jpg')?.closed).toBe(true);
    await writer.close();
  });

  it('打开备份失败时重试关闭句柄并保留统一损坏错误', async () => {
    const adapter = new MemoryAdapter();
    const invalid = plainBackup(makeZip([]));
    set32(invalid, 4, 0);
    adapter.put('/invalid-open.tkb3', invalid);
    const originalOpen = adapter.openFile.bind(adapter);
    let closeSpy: jest.SpyInstance;
    jest.spyOn(adapter, 'openFile').mockImplementation(async uri => {
      const handle = await originalOpen(uri);
      const close = handle.close.bind(handle);
      closeSpy = jest.spyOn(handle, 'close')
        .mockRejectedValueOnce(new Error('close unavailable'))
        .mockImplementation(close);
      return handle;
    });

    await expect(openBackupFile(adapter, '/invalid-open.tkb3')).rejects.toThrow(CORRUPT);
    expect(closeSpy!).toHaveBeenCalledTimes(2);
    expect(adapter.files.get('/invalid-open.tkb3')?.closed).toBe(true);
  });

  it('reader 首次 close 失败后允许重试关闭', async () => {
    const adapter = new MemoryAdapter();
    const uri = await exportRoundtrip(adapter, []);
    const reader = await openBackupFile(adapter, uri, PASSWORD);
    const file = adapter.files.get(uri)!;
    const close = file.handle!.close.bind(file.handle);
    jest.spyOn(file.handle!, 'close').mockRejectedValueOnce(new Error('close unavailable')).mockImplementation(close);

    await expect(reader.close()).rejects.toThrow('close unavailable');
    await expect(reader.close()).resolves.toBeUndefined();
    expect(file.closed).toBe(true);
  });

  it('关闭失败时保留 reader 实例，重试成功后返回同一来源', async () => {
    const adapter = new MemoryAdapter();
    const uri = '/retained-reader.tkb3';
    const writer = await createBackupWriter(adapter, uri, undefined);
    await writer.addText('manifest.json', '{}');
    await writer.addText('data.json', '{}');
    await writer.closeAndVerify();
    const reader = await openBackupFile(adapter, uri);
    const file = adapter.files.get(uri)!;
    const close = file.handle!.close.bind(file.handle);
    jest.spyOn(file.handle!, 'close').mockRejectedValueOnce(new Error('close unavailable')).mockImplementation(close);
    const registry = new BackupReaderReleaseRegistry();

    expect(await registry.release(reader, uri)).toBe(false);
    expect(file.closed).toBe(false);
    expect(await registry.retry()).toEqual([{ reader, sourceUri: uri }]);
    expect(file.closed).toBe(true);
    expect(await registry.retry()).toEqual([]);
  });
});
