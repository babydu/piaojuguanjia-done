import { NativeModules, Platform } from 'react-native';

export type LocalOcrDetector = 'latin' | 'chinese';

interface LocalMlKitOcrModule {
  getAvailableLanguages(): Promise<LocalOcrDetector[]>;
  recognizeText(imageUri: string, detector: LocalOcrDetector, requestId: string): Promise<{ text: string }>;
  cancelRecognition(requestId: string): Promise<boolean>;
}

function getNativeOcrModule(): LocalMlKitOcrModule {
  if (Platform.OS !== 'android') {
    throw new Error('当前平台不支持设备端 OCR');
  }

  const module = NativeModules.LocalMlKitOcr as LocalMlKitOcrModule | undefined;
  if (!module) {
    throw new Error('设备端 OCR 模块不可用，请安装最新版应用');
  }
  return module;
}

export function getAvailableLocalOcrLanguages(): Promise<LocalOcrDetector[]> {
  return getNativeOcrModule().getAvailableLanguages();
}

export function recognizeLocalOcrImage(
  imageUri: string,
  detector: LocalOcrDetector,
  requestId: string,
): Promise<{ text: string }> {
  return getNativeOcrModule().recognizeText(imageUri, detector, requestId);
}

/** 等待原生任务确认取消或完成；false 表示调用时已没有可取消的任务。 */
export function cancelLocalOcrRecognition(requestId: string): Promise<boolean> {
  return getNativeOcrModule().cancelRecognition(requestId);
}
