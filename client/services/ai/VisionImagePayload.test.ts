import { Image } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { MAX_VISION_IMAGES, MAX_VISION_TOTAL_BYTES, prepareVisionImagePayloads } from './VisionImagePayload';

jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(),
  deleteAsync: jest.fn(async () => undefined),
  readAsStringAsync: jest.fn(async () => 'aW1hZ2U='),
  EncodingType: { Base64: 'base64' },
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(async (uri: string) => ({ uri: `${uri}.jpg`, width: 100, height: 100 })),
  SaveFormat: { JPEG: 'jpeg' },
}));

const getInfo = FileSystem.getInfoAsync as jest.Mock;
const deleteFile = FileSystem.deleteAsync as jest.Mock;
const readFile = FileSystem.readAsStringAsync as jest.Mock;
const manipulate = ImageManipulator.manipulateAsync as jest.Mock;

describe('prepareVisionImagePayloads', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, callback) => callback(4_000, 2_000));
    getInfo.mockResolvedValue({ exists: true, size: 1024 });
    deleteFile.mockResolvedValue(undefined);
    readFile.mockResolvedValue('aW1hZ2U=');
    manipulate.mockImplementation(async (uri: string) => ({ uri: `${uri}.jpg`, width: 100, height: 100 }));
  });

  afterEach(() => jest.restoreAllMocks());

  it('限制长边并始终重编码为 JPEG，读取后清理临时文件', async () => {
    const payloads = await prepareVisionImagePayloads(['file:///photo.png']);

    expect(manipulate).toHaveBeenCalledWith('file:///photo.png', [{ resize: { width: 2_568 } }], { compress: 0.9, format: 'jpeg' });
    expect(payloads).toEqual([{ dataUrl: 'data:image/jpeg;base64,aW1hZ2U=', byteLength: 1024 }]);
    expect(readFile).toHaveBeenCalledWith('file:///photo.png.jpg', { encoding: 'base64' });
    expect(deleteFile).toHaveBeenCalledWith('file:///photo.png.jpg', { idempotent: true });
  });

  it('单图过大时降低压缩质量', async () => {
    getInfo.mockResolvedValueOnce({ exists: true, size: 4 * 1024 * 1024 }).mockResolvedValueOnce({ exists: true, size: 1024 });

    await expect(prepareVisionImagePayloads(['file:///photo.png'])).resolves.toHaveLength(1);
    expect(manipulate).toHaveBeenCalledTimes(2);
    expect(deleteFile).toHaveBeenCalledWith('file:///photo.png.jpg', { idempotent: true });
  });

  it('总大小超限时拒绝并清理已处理图片', async () => {
    getInfo.mockResolvedValue({ exists: true, size: 3 * 1024 * 1024 });
    await expect(prepareVisionImagePayloads(['one.jpg', 'two.jpg', 'three.jpg'])).rejects.toThrow('总大小超出限制');
    expect(deleteFile).toHaveBeenCalledTimes(3);
    expect(MAX_VISION_TOTAL_BYTES).toBe(8 * 1024 * 1024);
  });

  it('读取后取消也会清理临时图片', async () => {
    const controller = new AbortController();
    readFile.mockImplementationOnce(async () => {
      controller.abort();
      return 'aW1hZ2U=';
    });

    await expect(prepareVisionImagePayloads(['file:///photo.png'], controller.signal)).rejects.toThrow('多模态识别已取消');
    expect(deleteFile).toHaveBeenCalledWith('file:///photo.png.jpg', { idempotent: true });
  });

  it('拒绝空列表和超过九张图片', async () => {
    await expect(prepareVisionImagePayloads([])).rejects.toThrow('1 至 9 张图片');
    await expect(prepareVisionImagePayloads(Array.from({ length: MAX_VISION_IMAGES + 1 }, (_, index) => `${index}.jpg`))).rejects.toThrow('1 至 9 张图片');
    expect(manipulate).not.toHaveBeenCalled();
  });
});
