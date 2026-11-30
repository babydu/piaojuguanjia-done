import { Image, Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';

export const MAX_VISION_IMAGES = 9;
export const MAX_VISION_IMAGE_EDGE = 2_568;
export const MAX_VISION_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_VISION_TOTAL_BYTES = 8 * 1024 * 1024;

export interface VisionImagePayload {
  dataUrl: string;
  byteLength: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('多模态识别已取消');
}

function getImageSize(imageUri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    Image.getSize(imageUri, (width, height) => resolve({ width, height }), reject);
  });
}

async function prepareVisionImage(imageUri: string, temporaryUris: Set<string>, signal?: AbortSignal): Promise<{ uri: string; byteLength: number }> {
  throwIfAborted(signal);
  const { width, height } = await getImageSize(imageUri);
  throwIfAborted(signal);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('多模态图片尺寸无效');
  }
  const resize = width > MAX_VISION_IMAGE_EDGE || height > MAX_VISION_IMAGE_EDGE
    ? [width >= height ? { resize: { width: MAX_VISION_IMAGE_EDGE } } : { resize: { height: MAX_VISION_IMAGE_EDGE } }]
    : [];

  // 始终重新编码为 JPEG：统一 MIME、纠正方向并移除原图 EXIF 等元数据。
  for (const compress of [0.9, 0.78, 0.65]) {
    throwIfAborted(signal);
    const result = await ImageManipulator.manipulateAsync(imageUri, resize, {
      compress,
      format: ImageManipulator.SaveFormat.JPEG,
    });
    temporaryUris.add(result.uri);
    throwIfAborted(signal);
    const info = await FileSystem.getInfoAsync(result.uri);
    if (!info.exists) throw new Error('多模态图片预处理失败');
    const byteLength = 'size' in info && typeof info.size === 'number' ? info.size : -1;
    if (byteLength < 0) throw new Error('无法读取多模态图片大小');
    if (byteLength <= MAX_VISION_IMAGE_BYTES) return { uri: result.uri, byteLength };
    await FileSystem.deleteAsync(result.uri, { idempotent: true });
  }
  throw new Error('多模态图片过大，请裁剪或压缩后重试');
}

export async function prepareVisionImagePayloads(
  imageUris: string[],
  signal?: AbortSignal,
): Promise<VisionImagePayload[]> {
  throwIfAborted(signal);
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') {
    throw new Error('当前平台不支持多模态图片识别');
  }
  if (imageUris.length === 0 || imageUris.length > MAX_VISION_IMAGES) {
    throw new Error(`多模态识别每次支持 1 至 ${MAX_VISION_IMAGES} 张图片`);
  }
  if (imageUris.some(uri => typeof uri !== 'string' || !uri.trim())) {
    throw new Error('多模态图片路径无效');
  }

  const temporaryUris = new Set<string>();
  try {
    const payloads: VisionImagePayload[] = [];
    let totalBytes = 0;
    for (const imageUri of imageUris) {
      throwIfAborted(signal);
      const prepared = await prepareVisionImage(imageUri, temporaryUris, signal);
      totalBytes += prepared.byteLength;
      if (totalBytes > MAX_VISION_TOTAL_BYTES) {
        throw new Error('多模态图片总大小超出限制，请减少图片数量');
      }
      throwIfAborted(signal);
      const base64 = await FileSystem.readAsStringAsync(prepared.uri, { encoding: FileSystem.EncodingType.Base64 });
      throwIfAborted(signal);
      if (!base64) throw new Error('多模态图片读取失败');
      payloads.push({ dataUrl: `data:image/jpeg;base64,${base64}`, byteLength: prepared.byteLength });
    }
    return payloads;
  } finally {
    await Promise.all([...temporaryUris].map(uri =>
      FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined),
    ));
  }
}
