jest.mock('expo-file-system', () => ({
  File: jest.fn(),
}), { virtual: true });

import { File } from 'expo-file-system';
import { NativeBackupFileAdapter } from './NativeBackupFileAdapter';

const MockFile = File as jest.MockedClass<typeof File>;

function installFile(uri: string, initialBytes = new Uint8Array([0, 1, 2, 3, 4])) {
  const operations: string[] = [];
  const state: { bytes: Uint8Array; offset: number | null; closed: boolean } = {
    bytes: initialBytes.slice(),
    offset: 7,
    closed: false,
  };
  const handle = {
    get offset() { return state.offset; },
    set offset(value: number | null) {
      state.offset = value;
      operations.push(`offset:${value}`);
    },
    get size() { return state.bytes.length; },
    readBytes: jest.fn((length: number) => {
      operations.push(`read:${state.offset}:${length}`);
      const start = state.offset ?? 0;
      const bytes = state.bytes.slice(start, start + length);
      state.offset = start + bytes.length;
      return bytes;
    }),
    writeBytes: jest.fn((bytes: Uint8Array) => {
      operations.push(`write:${state.offset}:${bytes.length}`);
      const start = state.offset ?? 0;
      const next = new Uint8Array(Math.max(state.bytes.length, start + bytes.length));
      next.set(state.bytes);
      next.set(bytes, start);
      state.bytes = next;
      state.offset = start + bytes.length;
    }),
    close: jest.fn(() => {
      operations.push('close');
      state.closed = true;
    }),
  };
  const file = {
    create: jest.fn(() => { operations.push('create'); }),
    open: jest.fn(() => {
      operations.push('open');
      return handle;
    }),
    delete: jest.fn(() => {
      operations.push('delete');
      state.bytes = new Uint8Array(0);
    }),
  };
  MockFile.mockImplementation(() => file as unknown as File);
  return { file, handle, operations, state, uri };
}

describe('NativeBackupFileAdapter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('createFile 先创建文件，再通过新 File 打开随机访问句柄', () => {
    const fake = installFile('file:///backup.tkb3');
    const handle = new NativeBackupFileAdapter().createFile(fake.uri);

    expect(MockFile).toHaveBeenNthCalledWith(1, fake.uri);
    expect(MockFile).toHaveBeenNthCalledWith(2, fake.uri);
    expect(fake.file.create).toHaveBeenCalledWith();
    expect(fake.file.open).toHaveBeenCalledTimes(1);
    expect(fake.operations.slice(0, 2)).toEqual(['create', 'open']);
    expect(handle.size).toBe(5);
  });

  it('openFile 的同步读写在成功和失败时都恢复 handle.offset，并返回实时 size', () => {
    const fake = installFile('file:///backup.tkb3');
    const handle = new NativeBackupFileAdapter().openFile(fake.uri);
    fake.handle.offset = 11;

    expect(handle.readAt(1, 3)).toEqual(new Uint8Array([1, 2, 3]));
    expect(fake.handle.offset).toBe(11);
    handle.writeAt(2, new Uint8Array([8, 9]));
    expect(fake.handle.offset).toBe(11);
    expect(fake.state.bytes).toEqual(new Uint8Array([0, 1, 8, 9, 4]));
    expect(handle.size).toBe(5);

    fake.handle.readBytes.mockImplementationOnce(() => {
      fake.state.offset = 99;
      throw new Error('read failed');
    });
    expect(() => handle.readAt(0, 1)).toThrow('read failed');
    expect(fake.handle.offset).toBe(11);

    fake.handle.writeBytes.mockImplementationOnce(() => {
      fake.state.offset = 99;
      throw new Error('write failed');
    });
    expect(() => handle.writeAt(0, new Uint8Array([1]))).toThrow('write failed');
    expect(fake.handle.offset).toBe(11);
  });

  it('拒绝负位置、非法长度和越界读写，且不调用底层 IO', () => {
    const fake = installFile('file:///backup.tkb3');
    const handle = new NativeBackupFileAdapter().openFile(fake.uri);
    fake.handle.offset = 6;

    expect(() => handle.readAt(-1, 1)).toThrow('备份文件位置无效');
    expect(() => handle.readAt(0, -1)).toThrow('备份文件位置无效');
    expect(() => handle.readAt(0, 1.5)).toThrow('备份文件位置无效');
    expect(() => handle.readAt(4, 2)).toThrow('备份文件读取越界');
    expect(() => handle.writeAt(-1, new Uint8Array([1]))).toThrow('备份文件位置无效');
    expect(() => handle.writeAt(0x100000000, new Uint8Array(0))).toThrow('备份文件位置无效');
    expect(() => handle.writeAt(0xffffffff, new Uint8Array([1, 2]))).toThrow('备份文件写入越界');
    expect(fake.handle.readBytes).not.toHaveBeenCalled();
    expect(fake.handle.writeBytes).not.toHaveBeenCalled();
    expect(fake.handle.offset).toBe(6);
  });

  it('close 幂等，delete 先关闭再删除文件', () => {
    const fake = installFile('file:///backup.tkb3');
    const handle = new NativeBackupFileAdapter().openFile(fake.uri);

    handle.close();
    handle.close();
    expect(fake.handle.close).toHaveBeenCalledTimes(1);
    expect(() => handle.readAt(0, 1)).toThrow('备份文件句柄已关闭');
    expect(() => handle.writeAt(0, new Uint8Array([1]))).toThrow('备份文件句柄已关闭');

    handle.delete();
    handle.close();
    expect(fake.handle.close).toHaveBeenCalledTimes(1);
    expect(fake.file.delete).toHaveBeenCalledTimes(1);
    expect(fake.file.delete.mock.invocationCallOrder[0]).toBeGreaterThan(fake.handle.close.mock.invocationCallOrder[0]);
  });
});
