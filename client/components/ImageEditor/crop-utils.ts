export interface CropRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

export type CropCorner = 'tl' | 'tr' | 'br' | 'bl';

export interface PixelQuad {
  tl: { x: number; y: number };
  tr: { x: number; y: number };
  br: { x: number; y: number };
  bl: { x: number; y: number };
}

export interface PerspectiveOutputSize {
  width: number;
  height: number;
}

function cross(
  first: { x: number; y: number },
  second: { x: number; y: number },
  third: { x: number; y: number },
): number {
  return (second.x - first.x) * (third.y - second.y) - (second.y - first.y) * (third.x - second.x);
}

function normalizeDimension(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1;
}

function clampCoordinate(value: number, maximum: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.round(value))) : 0;
}

export function createInsetCropRect(imageWidth: number, imageHeight: number): CropRect {
  imageWidth = normalizeDimension(imageWidth);
  imageHeight = normalizeDimension(imageHeight);
  const horizontalInset = Math.round(imageWidth * 0.05);
  const verticalInset = Math.round(imageHeight * 0.05);
  return {
    originX: horizontalInset,
    originY: verticalInset,
    width: Math.max(1, imageWidth - horizontalInset * 2),
    height: Math.max(1, imageHeight - verticalInset * 2),
  };
}

export function createInsetCropQuad(imageWidth: number, imageHeight: number): PixelQuad {
  const rect = createInsetCropRect(imageWidth, imageHeight);
  return {
    tl: { x: rect.originX, y: rect.originY },
    tr: { x: rect.originX + rect.width, y: rect.originY },
    br: { x: rect.originX + rect.width, y: rect.originY + rect.height },
    bl: { x: rect.originX, y: rect.originY + rect.height },
  };
}

export function moveCropCorner(
  quad: PixelQuad,
  corner: CropCorner,
  targetX: number,
  targetY: number,
  imageWidth: number,
  imageHeight: number,
): PixelQuad {
  imageWidth = normalizeDimension(imageWidth);
  imageHeight = normalizeDimension(imageHeight);
  const x = clampCoordinate(targetX, imageWidth);
  const y = clampCoordinate(targetY, imageHeight);
  return { ...quad, [corner]: { x, y } };
}

export function calculateCropBounds(quad: PixelQuad, imageWidth: number, imageHeight: number): CropRect {
  imageWidth = normalizeDimension(imageWidth);
  imageHeight = normalizeDimension(imageHeight);
  const xs = [quad.tl.x, quad.tr.x, quad.br.x, quad.bl.x].map(value => clampCoordinate(value, imageWidth));
  const ys = [quad.tl.y, quad.tr.y, quad.br.y, quad.bl.y].map(value => clampCoordinate(value, imageHeight));
  const originX = Math.max(0, Math.min(imageWidth - 1, Math.floor(Math.min(...xs))));
  const originY = Math.max(0, Math.min(imageHeight - 1, Math.floor(Math.min(...ys))));
  const right = Math.max(originX + 1, Math.min(imageWidth, Math.ceil(Math.max(...xs))));
  const bottom = Math.max(originY + 1, Math.min(imageHeight, Math.ceil(Math.max(...ys))));
  return { originX, originY, width: right - originX, height: bottom - originY };
}

function distance(first: { x: number; y: number }, second: { x: number; y: number }): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

export function calculatePerspectiveOutputSize(quad: PixelQuad): PerspectiveOutputSize {
  const width = Math.max(2, Math.round((distance(quad.tl, quad.tr) + distance(quad.bl, quad.br)) / 2));
  const height = Math.max(2, Math.round((distance(quad.tl, quad.bl) + distance(quad.tr, quad.br)) / 2));
  return { width, height };
}

export function isValidPerspectiveQuad(quad: PixelQuad, imageWidth: number, imageHeight: number): boolean {
  if (!Number.isFinite(imageWidth) || !Number.isFinite(imageHeight) || imageWidth < 2 || imageHeight < 2) {
    return false;
  }

  const points = [quad.tl, quad.tr, quad.br, quad.bl];
  if (points.some(point => (
    !Number.isFinite(point.x) || !Number.isFinite(point.y)
      || point.x < 0 || point.x > imageWidth || point.y < 0 || point.y > imageHeight
  ))) {
    return false;
  }

  const edgeLengths = points.map((point, index) => distance(point, points[(index + 1) % points.length]));
  if (edgeLengths.some(length => length < 2)) return false;

  const turns = points.map((point, index) => cross(
    point,
    points[(index + 1) % points.length],
    points[(index + 2) % points.length],
  ));
  const orientation = Math.sign(turns[0]);
  if (orientation === 0 || turns.some(turn => Math.sign(turn) !== orientation || Math.abs(turn) < 1)) {
    return false;
  }

  const area = Math.abs(points.reduce((total, point, index) => {
    const next = points[(index + 1) % points.length];
    return total + point.x * next.y - next.x * point.y;
  }, 0) / 2);
  return area >= 2;
}
