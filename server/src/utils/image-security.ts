import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp, { type Metadata } from 'sharp';

export const IMAGE_TEMP_ROOT = path.join(os.tmpdir(), 'image_processor');
export const MAX_INPUT_IMAGE_DIMENSION = 6000;
export const MAX_INPUT_IMAGE_PIXELS = 20_000_000;
export const MAX_OUTPUT_IMAGE_DIMENSION = 4000;
export const MAX_OUTPUT_IMAGE_PIXELS = 12_000_000;
export const MAX_PROCESSED_IMAGE_BYTES = 16 * 1024 * 1024;

export type ImageDimensions = { width: number; height: number };
export type CornerPoint = [number, number];

export class ImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImageValidationError';
  }
}

const ALLOWED_INPUT_FORMATS = new Map<string, string>([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
  ['image/heic', 'heif'],
  ['image/heif', 'heif'],
]);

/** 验证真实文件内容，而不是信任 multipart 声明的 MIME。 */
export async function inspectImageBuffer(
  buffer: Buffer,
  mimetype: string,
): Promise<ImageDimensions> {
  const format = ALLOWED_INPUT_FORMATS.get(mimetype);
  if (!format) throw new ImageValidationError('Unsupported image format');
  let metadata: Metadata;
  try {
    metadata = await sharp(buffer, { limitInputPixels: MAX_INPUT_IMAGE_PIXELS }).metadata();
  } catch {
    throw new ImageValidationError('Invalid or oversized image');
  }
  if (metadata.format !== format || !metadata.width || !metadata.height) {
    throw new ImageValidationError('Image content does not match the declared format');
  }
  return validateImageDimensions(metadata.width, metadata.height);
}

export function validateImageDimensions(width: number, height: number): ImageDimensions {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new ImageValidationError('Invalid image dimensions');
  }
  if (width > MAX_INPUT_IMAGE_DIMENSION || height > MAX_INPUT_IMAGE_DIMENSION || width * height > MAX_INPUT_IMAGE_PIXELS) {
    throw new ImageValidationError('Image dimensions exceed the allowed limit');
  }
  return { width, height };
}

export function validateCornerPoints(
  value: unknown,
  bounds: ImageDimensions,
  relative = false,
): CornerPoint[] {
  if (!Array.isArray(value) || value.length !== 4) {
    throw new ImageValidationError('Points must be an array of 4 corners');
  }

  const maxX = relative ? 1 : bounds.width;
  const maxY = relative ? 1 : bounds.height;
  return value.map((point) => {
    if (!Array.isArray(point) || point.length !== 2) {
      throw new ImageValidationError('Each corner must contain exactly two coordinates');
    }
    const [x, y] = point;
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new ImageValidationError('Corner coordinates must be finite numbers');
    }
    if (x < 0 || y < 0 || x > maxX || y > maxY) {
      throw new ImageValidationError(relative
        ? 'Relative corner coordinates must be between 0 and 1'
        : 'Corner coordinates must be within the image pixel bounds');
    }
    return [x, y];
  });
}

export function calculateTransformOutputSize(points: CornerPoint[]): ImageDimensions {
  const distance = (a: CornerPoint, b: CornerPoint) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const width = Math.max(100, Math.ceil(Math.max(distance(points[0], points[1]), distance(points[3], points[2]))));
  const height = Math.max(100, Math.ceil(Math.max(distance(points[0], points[3]), distance(points[1], points[2]))));

  if (
    width > MAX_OUTPUT_IMAGE_DIMENSION ||
    height > MAX_OUTPUT_IMAGE_DIMENSION ||
    width * height > MAX_OUTPUT_IMAGE_PIXELS
  ) {
    throw new ImageValidationError('Transform output dimensions exceed the allowed limit');
  }
  return { width, height };
}

export function validateOutputDimensions(value: unknown): ImageDimensions {
  if (!value || typeof value !== 'object') {
    throw new ImageValidationError('Processed image dimensions are missing');
  }
  const { width, height } = value as Record<string, unknown>;
  if (
    typeof width !== 'number' || typeof height !== 'number' ||
    !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width <= 0 || height <= 0 ||
    width > MAX_OUTPUT_IMAGE_DIMENSION || height > MAX_OUTPUT_IMAGE_DIMENSION ||
    width * height > MAX_OUTPUT_IMAGE_PIXELS
  ) {
    throw new ImageValidationError('Processed image dimensions exceed the allowed limit');
  }
  return { width, height };
}

function safeTenantSegment(userId: string): string {
  if (!userId || !/^[a-zA-Z0-9._-]+$/.test(userId)) {
    throw new ImageValidationError('Invalid user ID for image storage');
  }
  return userId.slice(0, 128);
}

export function buildProcessedObjectKey(userId: string, category: 'processed' | 'transformed'): string {
  return `${category}/${safeTenantSegment(userId)}/${randomUUID()}.jpg`;
}

export function createImageTempDirectory(userId: string): string {
  fs.mkdirSync(IMAGE_TEMP_ROOT, { recursive: true, mode: 0o700 });
  return fs.mkdtempSync(path.join(IMAGE_TEMP_ROOT, `${safeTenantSegment(userId)}-`));
}

export function isManagedImageTempDirectory(directory: string): boolean {
  const resolved = path.resolve(directory);
  return path.dirname(resolved) === path.resolve(IMAGE_TEMP_ROOT) && path.basename(resolved).includes('-');
}

export function cleanupImageTempDirectory(directory: string | undefined): void {
  if (!directory || !isManagedImageTempDirectory(directory)) return;
  fs.rmSync(directory, { recursive: true, force: true });
}
