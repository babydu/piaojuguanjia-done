/**
 * 存储统计。
 * 只读统计当前可见票据的图片数量与图片目录体积；隐私箱锁定态下私密票据不参与统计。
 */

import * as FileSystem from 'expo-file-system/legacy';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';

import { type LocalTicket, type TicketIndex } from './types';
import { IMAGES_DIR, TICKETS_DIR } from './storagePaths';

export interface StorageStats {
  ticketCount: number;
  totalImages: number;
  estimatedSize: number;
}

export interface StorageStatsOptions {
  baseDir: string;
  index: TicketIndex;
  loadTicket: (ticketId: string) => Promise<LocalTicket | null>;
}

export async function collectStorageStats(options: StorageStatsOptions): Promise<StorageStats> {
  const { baseDir, index, loadTicket } = options;
  const visibleTickets = isPrivacySessionUnlocked()
    ? index.tickets
    : index.tickets.filter(item => item.isPrivate === false);
  let totalImages = 0;
  let estimatedSize = 0;

  const stats = await Promise.all(visibleTickets.map(async item => {
    const [ticket, size] = await Promise.all([
      loadTicket(item.id),
      estimateImagesSize(`${baseDir}/${TICKETS_DIR}/${item.id}/${IMAGES_DIR}`),
    ]);
    return { imageCount: ticket?.images.length ?? 0, size };
  }));
  for (const stat of stats) {
    totalImages += stat.imageCount;
    estimatedSize += stat.size;
  }

  return {
    ticketCount: visibleTickets.length,
    totalImages,
    estimatedSize,
  };
}

export async function estimateImagesSize(imagesDir: string): Promise<number> {
  const dirInfo = await FileSystem.getInfoAsync(imagesDir);
  if (!dirInfo.exists) return 0;
  const files = await FileSystem.readDirectoryAsync(imagesDir);
  const sizes = await Promise.all(files.map(async fileName => {
    const fileInfo = await FileSystem.getInfoAsync(`${imagesDir}/${fileName}`);
    return fileInfo.exists && 'size' in fileInfo ? (fileInfo.size || 0) : 0;
  }));
  return sizes.reduce((sum, size) => sum + size, 0);
}
