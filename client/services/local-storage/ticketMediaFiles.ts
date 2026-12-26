/**
 * 票据媒体文件路径与存在性检查。
 * 只负责票据目录下图片/缩略图的路径拼接与文件探测，不持有账号、缓存或队列状态。
 */

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import { TICKETS_DIR, TRASH_DIR, isSafeRelativeImagePath, isSafeTicketId } from './storagePaths';

/** 拼接票据图片的完整路径；非法票据 ID 或相对图片路径直接拒绝。 */
export function buildTicketImagePath(
  baseDir: string,
  ticketId: string,
  imagePath: string,
  location: 'active' | 'trash' = 'active',
): string {
  // imagePath 格式: images/original_0.jpg
  // 完整路径: baseDir/tickets/ticketId/images/original_0.jpg
  if (!isSafeTicketId(ticketId) || !isSafeRelativeImagePath(imagePath)) {
    throw new Error('图片路径无效');
  }
  const directory = location === 'trash' ? TRASH_DIR : TICKETS_DIR;
  const fullPath = `${baseDir}/${directory}/${ticketId}/${imagePath}`;
  return fullPath;
}

/** 检查票据图片文件是否真实存在；Web 平台不支持文件系统，始终返回 false。 */
export async function checkTicketImageFileExists(
  baseDir: string,
  ticketId: string,
  imagePath: string,
): Promise<boolean> {
  // Web平台不支持文件系统
  if (Platform.OS === 'web') {
    return false;
  }

  const fullPath = buildTicketImagePath(baseDir, ticketId, imagePath);
  try {
    const info = await FileSystem.getInfoAsync(fullPath);
    if (!info.exists) {
      console.log(`[LocalStorage] 图片不存在: ${fullPath}`);
    }
    return info.exists;
  } catch (error) {
    console.error('[LocalStorage] checkImageExists error:', error, 'path:', fullPath);
    return false;
  }
}
