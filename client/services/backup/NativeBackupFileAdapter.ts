import { File, type FileHandle } from 'expo-file-system';
import type { BackupFileAdapter, BackupFileHandle } from './BackupStreamService';

const MAX_FILE_OFFSET = 0xffffffff;

class NativeBackupFileHandle implements BackupFileHandle {
  private closed = false;

  constructor(private readonly file: File, private readonly handle: FileHandle) {}

  get size(): number | null {
    return this.handle.size;
  }

  readAt(position: number, length: number): Uint8Array {
    this.assertOpen();
    this.assertRange(position, length);
    const size = this.handle.size;
    if (length > MAX_FILE_OFFSET - position || (size !== null && position + length > size)) {
      throw new RangeError('备份文件读取越界');
    }

    const previousOffset = this.handle.offset;
    try {
      this.handle.offset = position;
      return this.handle.readBytes(length);
    } finally {
      this.handle.offset = previousOffset;
    }
  }

  writeAt(position: number, bytes: Uint8Array): void {
    this.assertOpen();
    this.assertRange(position, bytes.length);
    if (bytes.length > MAX_FILE_OFFSET - position) {
      throw new RangeError('备份文件写入越界');
    }

    const previousOffset = this.handle.offset;
    try {
      this.handle.offset = position;
      this.handle.writeBytes(bytes);
    } finally {
      this.handle.offset = previousOffset;
    }
  }

  delete(): void {
    this.close();
    this.file.delete();
  }

  close(): void {
    if (this.closed) return;
    this.handle.close();
    this.closed = true;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('备份文件句柄已关闭');
  }

  private assertRange(position: number, length: number): void {
    if (!Number.isSafeInteger(position) || !Number.isSafeInteger(length) || position < 0 || length < 0 || position > MAX_FILE_OFFSET) {
      throw new RangeError('备份文件位置无效');
    }
  }
}

export class NativeBackupFileAdapter implements BackupFileAdapter {
  createFile(uri: string): BackupFileHandle {
    new File(uri).create();
    return this.openFile(uri);
  }

  openFile(uri: string): BackupFileHandle {
    const file = new File(uri);
    return new NativeBackupFileHandle(file, file.open());
  }
}
