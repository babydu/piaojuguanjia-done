jest.mock('react-native', () => ({
  Image: { getSize: jest.fn() },
  Platform: { OS: 'ios' },
}));
jest.mock('expo-file-system/legacy', () => ({ deleteAsync: jest.fn() }));
jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  manipulateAsync: jest.fn(),
}));
jest.mock('./NativeLocalOcr', () => ({
  getAvailableLocalOcrLanguages: jest.fn(),
  recognizeLocalOcrImage: jest.fn(),
}));

import { getAvailableLocalOcrLanguages, recognizeLocalOcrImage } from './NativeLocalOcr';
import { Image } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { LocalOcrError, recognizeLocalOcrText } from './LocalOcrService';

const availableLanguages = getAvailableLocalOcrLanguages as jest.Mock;
const recognize = recognizeLocalOcrImage as jest.Mock;
const getImageSize = Image.getSize as jest.Mock;
const manipulateImage = ImageManipulator.manipulateAsync as jest.Mock;
const deleteImage = FileSystem.deleteAsync as jest.Mock;

describe('recognizeLocalOcrText', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getImageSize.mockImplementation((_uri, success) => success(1_200, 800));
  });

  it('uses the bundled Chinese model for Chinese text', async () => {
    availableLanguages.mockResolvedValue(['latin', 'chinese']);
    recognize.mockResolvedValue({ text: '上海博物馆\n门票' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).resolves.toBe('上海博物馆\n门票');
    expect(recognize).toHaveBeenCalledWith('file:///ticket.jpg', 'chinese');
  });

  it('returns Chinese model output without a second native recognition pass', async () => {
    availableLanguages.mockResolvedValue(['latin', 'chinese']);
    recognize.mockResolvedValue({ text: 'ABC 123' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).resolves.toBe('ABC 123');
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(recognize).toHaveBeenCalledWith('file:///ticket.jpg', 'chinese');
  });

  it('retries with the Latin model when Chinese recognition returns no text', async () => {
    availableLanguages.mockResolvedValue(['latin', 'chinese']);
    recognize.mockResolvedValueOnce({ text: '  ' }).mockResolvedValueOnce({ text: 'Invoice 123' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).resolves.toBe('Invoice 123');
    expect(recognize).toHaveBeenLastCalledWith('file:///ticket.jpg', 'latin');
  });

  it('retries with the Latin model when Chinese recognition fails', async () => {
    availableLanguages.mockResolvedValue(['latin', 'chinese']);
    recognize.mockRejectedValueOnce(new Error('ERR_OCR')).mockResolvedValueOnce({ text: 'Invoice 123' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).resolves.toBe('Invoice 123');
    expect(recognize).toHaveBeenLastCalledWith('file:///ticket.jpg', 'latin');
  });

  it('truncates OCR results that exceed the length limit', async () => {
    availableLanguages.mockResolvedValue(['latin']);
    recognize.mockResolvedValue({ text: 'A'.repeat(100_001) });

    const result = await recognizeLocalOcrText('file:///ticket.jpg');
    expect(result).toHaveLength(100_000);
  });

  it('rejects blank OCR results', async () => {
    availableLanguages.mockResolvedValue(['latin']);
    recognize.mockResolvedValue({ text: '  ' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).rejects.toBeInstanceOf(LocalOcrError);
  });

  it('downsamples large images before native recognition and clears the temporary file', async () => {
    getImageSize.mockImplementation((_uri, success) => success(4_000, 3_000));
    manipulateImage.mockResolvedValue({ uri: 'file:///ocr-resized.jpg' });
    availableLanguages.mockResolvedValue(['chinese']);
    recognize.mockResolvedValue({ text: '票据内容' });

    await expect(recognizeLocalOcrText('file:///ticket.jpg')).resolves.toBe('票据内容');
    expect(manipulateImage).toHaveBeenCalledWith(
      'file:///ticket.jpg',
      [{ resize: { width: 1_600 } }],
      { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG },
    );
    expect(recognize).toHaveBeenCalledWith('file:///ocr-resized.jpg', 'chinese');
    expect(deleteImage).toHaveBeenCalledWith('file:///ocr-resized.jpg', { idempotent: true });
  });

  it('rejects preprocessing failures before entering native recognition', async () => {
    getImageSize.mockImplementation((_uri, _success, failure) => failure(new Error('bad image')));

    await expect(recognizeLocalOcrText('file:///broken.jpg')).rejects.toBeInstanceOf(LocalOcrError);
    expect(availableLanguages).not.toHaveBeenCalled();
    expect(recognize).not.toHaveBeenCalled();
  });
});
