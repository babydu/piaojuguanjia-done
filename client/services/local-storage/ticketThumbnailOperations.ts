import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { LocalTicket } from './types';
import { IMAGES_DIR } from './storagePaths';
import { LocalTicketCollectionOperations } from './collectionOperations';

export abstract class LocalTicketThumbnailOperations extends LocalTicketCollectionOperations {


  /**
   * 在暂存阶段为图片生成列表缩略图（宽度 400px、JPEG 70%）。
   * 失败时返回 null，调用方回退到原图路径，不阻塞票据创建。
   */
  protected async generateStagedThumbnail(stagingDir: string, imagesDir: string, fileName: string): Promise<string | null> {
    try {
      const sourcePath = `${stagingDir}/${imagesDir}/${fileName}`;
      const thumbFileName = `thumb_${fileName.replace(/\.[^.]+$/, '')}.jpg`;
      const thumbRelative = `${imagesDir}/${thumbFileName}`;
      const manipulated = await ImageManipulator.manipulateAsync(
        sourcePath,
        [{ resize: { width: 400 } }],
        { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG },
      );
      await FileSystem.moveAsync({ from: manipulated.uri, to: `${stagingDir}/${thumbRelative}` });
      return thumbRelative;
    } catch (error) {
      console.warn('[LocalStorage] 缩略图生成失败，缩略图将回退为原图:', error);
      return null;
    }
  }



  protected async ensurePublicThumbnail(ticketDir: string, ticket: LocalTicket): Promise<LocalTicket> {
    if (ticket.isPrivate || ticket.images.length === 0) return ticket;
    const first = ticket.images[0];
    if (first.thumbnailPath && this.isSafeRelativeImagePath(first.thumbnailPath)) {
      const existing = await FileSystem.getInfoAsync(`${ticketDir}/${first.thumbnailPath}`);
      if (existing.exists) return ticket;
    }
    if (!this.isSafeRelativeImagePath(first.localPath) || first.localPath.endsWith('.enc')) return ticket;
    const fileName = first.localPath.split('/').pop();
    if (!fileName) return ticket;
    const thumbRelative = await this.generateStagedThumbnail(ticketDir, IMAGES_DIR, fileName);
    if (!thumbRelative) return ticket;
    const images = ticket.images.map((image, index) => (
      index === 0 ? { ...image, thumbnailPath: thumbRelative } : image
    ));
    const updated = { ...ticket, images };
    await this.writeTicketMetadata(ticketDir, updated);
    return updated;
  }
}
