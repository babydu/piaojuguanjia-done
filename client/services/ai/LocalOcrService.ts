import { Image, Platform } from 'react-native';
import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import {
  getAvailableLocalOcrLanguages,
  recognizeLocalOcrImage,
  cancelLocalOcrRecognition,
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
    return normalized.slice(0, MAX_OCR_TEXT_LENGTH);
  }
  return normalized;
}

async function recognizeTextOrNull(
  imageUri: string,
  detector: LocalOcrDetector,
  requestId: string,
  abortSignal?: AbortSignal,
): Promise<string | null> {
  try {
    if (abortSignal?.aborted) throw new LocalOcrError('OCR 识别已取消');
    return normalizeText((await recognizeLocalOcrImage(imageUri, detector, requestId)).text);
  } catch (error) {
    if (abortSignal?.aborted) throw new LocalOcrError('OCR 识别已取消');
    const code = error && typeof error === 'object' && 'code' in error
      ? (error as { code?: unknown }).code
      : undefined;
    // 图片解码与内存错误不是“未识别到文本”，不能再用另一模型放大资源占用。
    if (code === 'ERR_OCR_MEMORY') throw new LocalOcrError('OCR 图片占用内存过大');
    if (code === 'ERR_OCR_IMAGE') throw new LocalOcrError('OCR 图片无法读取');
    return null;
  }
}

function throwIfAborted(abortSignal?: AbortSignal): void {
  if (abortSignal?.aborted) throw new LocalOcrError('OCR 识别已取消');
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

export async function recognizeLocalOcrText(imageUri: string, abortSignal?: AbortSignal): Promise<string> {
  throwIfAborted(abortSignal);
  if (Platform.OS === 'web') {
    throw new LocalOcrError('当前平台不支持设备端 OCR');
  }
  if (!imageUri.trim()) {
    throw new LocalOcrError('OCR 图片路径无效');
  }

  const requestId = randomUUID();
  let cancellation: Promise<unknown> | null = null;
  const cancelNativeRecognition = () => {
    if (!cancellation) {
      cancellation = Promise.resolve()
        .then(() => cancelLocalOcrRecognition(requestId))
        .catch(() => false);
    }
  };
  abortSignal?.addEventListener('abort', cancelNativeRecognition, { once: true });

  const preparedImage = await prepareImageForOcr(imageUri);
  try {
    throwIfAborted(abortSignal);
    const languages = await getAvailableLocalOcrLanguages();
    throwIfAborted(abortSignal);
    const hasChinese = languages.includes('chinese');
    const hasLatin = languages.includes('latin');
    if (hasChinese) {
      // 中文模型同时覆盖票据中常见的数字和拉丁字符，优先单次调用以控制原生位图内存。
      const chineseText = await recognizeTextOrNull(preparedImage.uri, 'chinese', requestId, abortSignal);
      throwIfAborted(abortSignal);
      if (chineseText) {
        return chineseText;
      }
    }
    if (hasLatin) {
      const latinText = await recognizeTextOrNull(preparedImage.uri, 'latin', requestId, abortSignal);
      throwIfAborted(abortSignal);
      if (latinText) {
        return latinText;
      }
    }
    throw new LocalOcrError('设备端 OCR 未识别到文本');
  } catch (error) {
    if (abortSignal?.aborted) throw new LocalOcrError('OCR 识别已取消');
    if (error instanceof LocalOcrError) {
      throw error;
    }
    throw new LocalOcrError('设备端 OCR 识别失败');
  } finally {
    abortSignal?.removeEventListener('abort', cancelNativeRecognition);
    // 原生取消确认前不能删除正在识别的临时图，也不能向调用方宣称任务已停止。
    if (cancellation) await cancellation;
    if (preparedImage.isTemporary) {
      try {
        await FileSystem.deleteAsync(preparedImage.uri, { idempotent: true });
      } catch {
        // 缓存文件由系统后续回收，清理失败不影响已完成的 OCR 结果。
      }
    }
  }
}
