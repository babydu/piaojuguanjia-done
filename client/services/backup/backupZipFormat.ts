import { corrupted, uint16, uint32 } from './backupBinary';

export type ZipEntry = {
  name: string;
  crc: number;
  size: number;
  localOffset: number;
  dataOffset: number;
};

export function encodePath(name: string): Uint8Array {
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

export function decodePath(bytes: Uint8Array): string {
  try {
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    encodePath(name);
    return name;
  } catch {
    corrupted();
  }
}

export function localHeader(entry: ZipEntry, nameBytes: Uint8Array): Uint8Array {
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

export function centralHeader(entry: ZipEntry, nameBytes: Uint8Array): Uint8Array {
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

export function endRecord(entryCount: number, centralSize: number, centralOffset: number): Uint8Array {
  const record = new Uint8Array(22);
  record.set([0x50, 0x4b, 0x05, 0x06]);
  record.set(uint16(entryCount), 8);
  record.set(uint16(entryCount), 10);
  record.set(uint32(centralSize), 12);
  record.set(uint32(centralOffset), 16);
  return record;
}
