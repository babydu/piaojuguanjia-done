/**
 * 私密明文图片缓存控制器。
 * 负责把私密图片解密到系统缓存目录、串行化缓存清理，并维护原生导出期间的缓存租约。
 * 缓存目录由宿主提供（随账号切换变化），本控制器不持有任何账号状态。
 */

import * as FileSystem from 'expo-file-system/legacy';
import { decryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';

export interface PrivateImageCacheControllerOptions {
  /** 当前账号的明文缓存根目录；切换账号后必须返回新目录。 */
  getCacheDir: () => string;
}

export class PrivateImageCacheController {
  // 解密与清理必须串行：锁定发生在解密过程中时，清理会等待解密结束后删除明文。
  private tail: Promise<void> = Promise.resolve();
  private leases = 0;
  private readonly options: PrivateImageCacheControllerOptions;

  constructor(options: PrivateImageCacheControllerOptions) {
    this.options = options;
  }

  /** 解析私密图片的明文缓存路径，必要时先解密。 */
  async resolveCachedImage(
    sourcePath: string,
    imagePath: string,
    location: 'active' | 'trash',
    ticketId: string,
  ): Promise<string> {
    const operation = this.tail.then(async () => {
      if (!isPrivacySessionUnlocked()) throw new Error('请先解锁隐私箱');
      const cacheDir = `${this.options.getCacheDir()}/${location}/${ticketId}`;
      await FileSystem.makeDirectoryAsync(cacheDir, { intermediates: true });
      const fileName = imagePath.split('/').pop()?.replace(/\.enc$/, '') || 'image.jpg';
      const targetPath = `${cacheDir}/${fileName}`;
      const targetInfo = await FileSystem.getInfoAsync(targetPath);
      if (!targetInfo.exists) await decryptFile(sourcePath, targetPath);
      if (!isPrivacySessionUnlocked()) throw new Error('隐私会话已锁定');
      return targetPath;
    });
    this.tail = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /** PDF 原生写入期间持有租约，避免隐私锁提前删除正在读取的图片。 */
  retain(): void {
    this.leases += 1;
  }

  async release(): Promise<void> {
    if (this.leases === 0) return;
    this.leases -= 1;
    if (this.leases === 0) {
      await this.clear();
    }
  }

  /** 删除单个票据的缓存目录；与解密/清理共用同一条串行链。 */
  enqueueDeletion(path: string): Promise<void> {
    const cleanup = this.tail.then(async () => {
      await FileSystem.deleteAsync(path, { idempotent: true });
    });
    this.tail = cleanup.catch(() => undefined);
    return cleanup;
  }

  async clear(): Promise<void> {
    if (this.leases > 0) return;
    const cleanup = this.tail.then(async () => {
      await FileSystem.deleteAsync(this.options.getCacheDir(), { idempotent: true });
    });
    this.tail = cleanup.catch(() => undefined);
    return cleanup;
  }
}
