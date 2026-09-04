import { calculatePerspectiveOutputSize, createInsetCropQuad, isValidPerspectiveQuad, moveCropCorner } from './crop-utils';

describe('像素裁剪区域', () => {
  it('初始化为原图的大范围像素矩形', () => {
    expect(createInsetCropQuad(4000, 3000)).toEqual({
      tl: { x: 200, y: 150 },
      tr: { x: 3800, y: 150 },
      br: { x: 3800, y: 2850 },
      bl: { x: 200, y: 2850 },
    });
  });

  it('拖动单个角点时保留其余三个角点的位置', () => {
    expect(moveCropCorner(
      createInsetCropQuad(4000, 3000),
      'tl',
      500,
      600,
      4000,
      3000,
    )).toEqual({
      tl: { x: 500, y: 600 },
      tr: { x: 3800, y: 150 },
      br: { x: 3800, y: 2850 },
      bl: { x: 200, y: 2850 },
    });
  });

  it('按四边形相对边的平均长度计算透视输出尺寸', () => {
    const result = calculatePerspectiveOutputSize({
      tl: { x: 500, y: 600 },
      tr: { x: 3600, y: 300 },
      br: { x: 3900, y: 2600 },
      bl: { x: 300, y: 2800 },
    });
    expect(result).toEqual({ width: 3360, height: 2264 });
  });

  it('拒绝交叉四边形和退化边框', () => {
    expect(isValidPerspectiveQuad({
      tl: { x: 100, y: 100 }, tr: { x: 900, y: 900 }, br: { x: 900, y: 100 }, bl: { x: 100, y: 900 },
    }, 1000, 1000)).toBe(false);
    expect(isValidPerspectiveQuad({
      tl: { x: 100, y: 100 }, tr: { x: 100, y: 100 }, br: { x: 900, y: 900 }, bl: { x: 100, y: 900 },
    }, 1000, 1000)).toBe(false);
  });

  it('接受顺时针和逆时针的有效四边形', () => {
    const quad = {
      tl: { x: 100, y: 100 }, tr: { x: 900, y: 140 }, br: { x: 860, y: 900 }, bl: { x: 140, y: 860 },
    };
    expect(isValidPerspectiveQuad(quad, 1000, 1000)).toBe(true);
    expect(isValidPerspectiveQuad({ tl: quad.tl, tr: quad.bl, br: quad.br, bl: quad.tr }, 1000, 1000)).toBe(true);
  });
});
