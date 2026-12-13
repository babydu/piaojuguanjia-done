jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }), { virtual: true });

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async () => new Uint8Array(32).fill(7)),
}));

let mockRandomCall = 0;
jest.mock('expo-crypto', () => ({
  getRandomBytesAsync: jest.fn(async (length: number) => {
    mockRandomCall += 1;
    return Uint8Array.from({ length }, (_, index) => (mockRandomCall * 29 + index) & 0xff);
  }),
}), { virtual: true });

import { Base64 } from 'js-base64';
import {
  BackupFileAdapter,
  BackupFileHandle,
  createBackupWriter,
  openBackupFile,
} from './BackupStreamService';

jest.setTimeout(30_000);

const PASSWORD = 'a-strong-stream-password';

type MemoryFile = {
  bytes: Uint8Array;
  closed: boolean;
  deleted: boolean;
  handle?: BackupFileHandle;
};

class MemoryAdapter implements BackupFileAdapter {
  readonly files = new Map<string, MemoryFile>();

  async createFile(uri: string): Promise<BackupFileHandle> {
    if (this.files.has(uri)) throw new Error('file already exists');
    const file: MemoryFile = { bytes: new Uint8Array(0), closed: false, deleted: false };
    this.files.set(uri, file);
    file.handle = this.handle(uri, file);
    return file.handle;
  }

  async openFile(uri: string): Promise<BackupFileHandle> {
    const file = this.files.get(uri);
    if (!file) throw new Error('file not found');
    file.closed = false;
    file.handle = this.handle(uri, file);
    return file.handle;
  }

  bytes(uri: string): Uint8Array {
    return this.files.get(uri)?.bytes ?? new Uint8Array(0);
  }

  private handle(uri: string, file: MemoryFile): BackupFileHandle {
    return {
      get size() { return file.deleted ? null : file.bytes.length; },
      readAt: async (position, length) => {
        if (file.closed) throw new Error('closed');
        if (position + length > file.bytes.length) throw new Error(`read out of bounds ${uri}`);
        return file.bytes.slice(position, position + length);
      },
      writeAt: async (position, bytes) => {
        if (file.closed) throw new Error('closed');
        const next = new Uint8Array(Math.max(file.bytes.length, position + bytes.length));
        next.set(file.bytes);
        next.set(bytes, position);
        file.bytes = next;
        return bytes.length;
      },
      delete: async () => { file.closed = true; file.deleted = true; this.files.delete(uri); },
      close: async () => { file.closed = true; },
    };
  }
}

type Service = typeof import('./BackupStreamService');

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
  const service = require('./BackupStreamService') as Service;
  return { NativeModules: rn.NativeModules, pbkdf2Async: noble.pbkdf2Async, service };
}

describe('BackupStreamService native PBKDF2 path', () => {
  beforeEach(() => {
    jest.resetModules();
    mockRandomCall = 0;
  });

  it('uses the native bridge to derive the encryption key and skips the JS KDF', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    const pbkdf2 = jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(9)));
    NativeModules.TicketKeeperPrivacyCrypto = { pbkdf2Sha256: pbkdf2 };

    const adapter = new MemoryAdapter();
    const writer = await service.createBackupWriter(adapter, '/tmp/backup.tkb', PASSWORD);
    await writer.addText('manifest.json', '{"version":1}');
    await writer.addText('data.json', '{"hello":"world"}');
    await writer.closeAndVerify();

    expect(writer.isVerified).toBe(true);
    expect(pbkdf2).toHaveBeenCalledWith(PASSWORD, expect.any(String), 210_000, 32);
    expect(Base64.toUint8Array(pbkdf2.mock.calls[0][1] as string).length).toBe(32);
    expect(pbkdf2Async).not.toHaveBeenCalled();
  });

  it('round-trips an encrypted stream through the native bridge on both encrypt and decrypt', async () => {
    const { NativeModules, service } = load();
    NativeModules.TicketKeeperPrivacyCrypto = {
      pbkdf2Sha256: jest.fn(async () => Base64.fromUint8Array(new Uint8Array(32).fill(5))),
    };

    const adapter = new MemoryAdapter();
    const writer = await service.createBackupWriter(adapter, '/tmp/backup.tkb', PASSWORD);
    await writer.addText('manifest.json', '{"version":1}');
    await writer.addText('data.json', 'round-trip payload');
    await writer.closeAndVerify();

    const reader = await service.openBackupFile(adapter, '/tmp/backup.tkb', PASSWORD);
    await expect(reader.readText('data.json')).resolves.toBe('round-trip payload');
    await reader.close();
  });

  it('falls back to the JS KDF when the native bridge rejects', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    NativeModules.TicketKeeperPrivacyCrypto = {
      pbkdf2Sha256: jest.fn(async () => { throw new Error('native boom'); }),
    };

    const adapter = new MemoryAdapter();
    const writer = await service.createBackupWriter(adapter, '/tmp/backup.tkb', PASSWORD);
    await writer.addText('manifest.json', '{"version":1}');
    await writer.addText('data.json', 'x');
    await writer.closeAndVerify();

    expect(writer.isVerified).toBe(true);
    expect(pbkdf2Async).toHaveBeenCalled();
  });

  it('falls back to the JS KDF when the native module is absent', async () => {
    const { pbkdf2Async, service } = load();

    const adapter = new MemoryAdapter();
    const writer = await service.createBackupWriter(adapter, '/tmp/backup.tkb', PASSWORD);
    await writer.addText('manifest.json', '{"version":1}');
    await writer.addText('data.json', 'x');
    await writer.closeAndVerify();

    expect(writer.isVerified).toBe(true);
    expect(pbkdf2Async).toHaveBeenCalled();
  });
});
