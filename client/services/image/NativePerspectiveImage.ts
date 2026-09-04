import { NativeModules, Platform } from 'react-native';

import type { PixelQuad } from '@/components/ImageEditor/crop-utils';

export interface PerspectiveImageResult {
  uri: string;
  width: number;
  height: number;
}

interface PerspectiveImageModule {
  rectifyImage(
    imageUri: string,
    points: PixelQuad & { imageWidth: number; imageHeight: number },
  ): Promise<PerspectiveImageResult>;
  enhanceImage(imageUri: string, enhancementStrength: number): Promise<PerspectiveImageResult>;
}

export function canRectifyPerspectiveImage(): boolean {
  return Platform.OS === 'android' && Boolean(NativeModules.PerspectiveImage);
}

export function rectifyPerspectiveImage(
  imageUri: string,
  quad: PixelQuad,
  imageWidth: number,
  imageHeight: number,
): Promise<PerspectiveImageResult> {
  const module = NativeModules.PerspectiveImage as PerspectiveImageModule | undefined;
  if (!module) throw new Error('透视矫正模块不可用，请安装最新版应用');
  return module.rectifyImage(imageUri, { ...quad, imageWidth, imageHeight });
}

export function enhancePerspectiveImage(
  imageUri: string,
  enhancementStrength: number,
): Promise<PerspectiveImageResult> {
  const module = NativeModules.PerspectiveImage as PerspectiveImageModule | undefined;
  if (!module) throw new Error('票据增强模块不可用，请安装最新版应用');
  return module.enhanceImage(imageUri, enhancementStrength);
}
