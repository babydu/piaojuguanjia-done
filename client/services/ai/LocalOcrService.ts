import { Image, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import {
  getAvailableLocalOcrLanguages,
  recognizeLocalOcrImage,
  type LocalOcrDetector,
} from './NativeLocalOcr';

const MAX_OCR_TEXT_LENGTH = 100_000;
const MAX_OCR_IMAGE_EDGE = 1_600;

export class LocalOcrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalOcrError';
  }
}

function normalizeText(text: unknown): string {
  if (typeof text !== 'string') {
    throw new LocalOcrError('设备端 OCR 未返回文本');
  }
  const normalized = text.replace(/\0/g, '').trim();
  if (!normalized) {
    throw new LocalOcrError('设备端 OCR 未识别到文本');
  }
  if (normalized.length > MAX_OCR_TEXT_LENGTH) {
    throw new LocalOcrError('设备端 OCR 结果过长');
  }
  return normalized;
}

async function recognizeTextOrNull(imageUri: string, detector: LocalOcrDetector): Promise<string | null> {
  try {
    return normalizeText((await recognizeLocalOcrImage(imageUri, detector)).text);
  } catch (error) {
    if (error instanceof LocalOcrError && error.message === '设备端 OCR 结果过长') {
      throw error;
    }
    return null;
  }
}

function getImageSize(imageUri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    Image.getSize(imageUri, (width, height) => resolve({ width, height }), reject);
  });
}

async function prepareImageForOcr(imageUri: string): Promise<{ uri: string; isTemporary: boolean }> {
  try {
    const { width, height } = await getImageSize(imageUri);
    if (width <= MAX_OCR_IMAGE_EDGE && height <= MAX_OCR_IMAGE_EDGE) {
      return { uri: imageUri, isTemporary: false };
    }
    const resize = width >= height
      ? { resize: { width: MAX_OCR_IMAGE_EDGE } }
      : { resize: { height: MAX_OCR_IMAGE_EDGE } };
    const result = await ImageManipulator.manipulateAsync(
      imageUri,
      [resize],
      { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG },
    );
    return { uri: result.uri, isTemporary: true };
  } catch {
    throw new LocalOcrError('OCR 图片无法预处理');
  }
}

export async function recognizeLocalOcrText(imageUri: string): Promise<string> {
  if (Platform.OS === 'web') {
    throw new LocalOcrError('当前平台不支持设备端 OCR');
  }
  if (!imageUri.trim()) {
    throw new LocalOcrError('OCR 图片路径无效');
  }

  const preparedImage = await prepareImageForOcr(imageUri);
  try {
    const languages = await getAvailableLocalOcrLanguages();
    const hasChinese = languages.includes('chinese');
    const hasLatin = languages.includes('latin');
    if (hasChinese) {
      // 中文模型同时覆盖票据中常见的数字和拉丁字符，优先单次调用以控制原生位图内存。
      const chineseText = await recognizeTextOrNull(preparedImage.uri, 'chinese');
      if (chineseText) {
        return chineseText;
      }
    }
    if (hasLatin) {
      const latinText = await recognizeTextOrNull(preparedImage.uri, 'latin');
      if (latinText) {
        return latinText;
      }
    }
    throw new LocalOcrError('设备端 OCR 未识别到文本');
  } catch (error) {
    if (error instanceof LocalOcrError) {
      throw error;
    }
    throw new LocalOcrError('设备端 OCR 识别失败');
  } finally {
    if (preparedImage.isTemporary) {
      try {
        await FileSystem.deleteAsync(preparedImage.uri, { idempotent: true });
      } catch {
        // 缓存文件由系统后续回收，清理失败不影响已完成的 OCR 结果。
      }
    }
  }
}
