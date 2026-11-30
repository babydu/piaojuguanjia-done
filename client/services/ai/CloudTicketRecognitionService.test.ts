jest.mock('@/services/security/SecureCredentialStore', () => ({
  getEndpointCredential: jest.fn(async () => 'secret'),
}), { virtual: true });
jest.mock('./VisionImagePayload', () => ({
  prepareVisionImagePayloads: jest.fn(),
}));

import { getLlmEndpointHost, recognizeTicketWithCloudVision } from './CloudTicketRecognitionService';
import { prepareVisionImagePayloads } from './VisionImagePayload';
import type { UserLlmConfig } from '@/services/local-storage/types';

const preparePayloads = prepareVisionImagePayloads as jest.Mock;
const config: UserLlmConfig = {
  enabled: true,
  baseUrl: 'https://api.example.test/v1',
  model: 'vision-model',
  timeoutMs: 5_000,
  vision: { enabled: true },
};
const jsonResponse = (content: string) => ({
  ok: true,
  status: 200,
  headers: { get: (name: string) => name === 'content-type' ? 'application/json' : null },
  text: async () => JSON.stringify({ choices: [{ message: { content } }] }),
});

describe('CloudTicketRecognitionService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    preparePayloads.mockResolvedValue([
      { dataUrl: 'data:image/jpeg;base64,Zmlyc3Q=', byteLength: 100 },
      { dataUrl: 'data:image/jpeg;base64,c2Vjb25k', byteLength: 200 },
    ]);
  });

  it('一次发送多张有序图片并校验结构化结果', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(JSON.stringify({
      transcription: '票据内容',
      documentType: '门票',
      ticketDate: '2026-02-29',
      expiryDate: '2026-12-31',
      amount: '¥88.00',
      organization: { title: '展览门票', summary: '展览凭证', tags: ['展览'], collection: '周末活动' },
      uncertainFields: ['amount', 'amount'],
      warnings: ['金额可能模糊'],
    })));

    const result = await recognizeTicketWithCloudVision(config, ['file:///first.jpg', 'file:///second.jpg'], {
      title: '草稿',
      collectionCandidates: ['周末活动'],
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.max_tokens).toBe(4_096);
    expect(body.messages[1].content).toHaveLength(3);
    expect(body.messages[1].content.slice(1).map((part: { image_url: { url: string } }) => part.image_url.url)).toEqual([
      'data:image/jpeg;base64,Zmlyc3Q=', 'data:image/jpeg;base64,c2Vjb25k',
    ]);
    expect(result.ticketDate).toBeUndefined();
    expect(result.expiryDate).toBe('2026-12-31');
    expect(result.uncertainFields).toEqual(['amount']);
    expect(result.organization.collection).toBe('周末活动');
  });

  it('不允许模型创建不存在的合集', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse(JSON.stringify({
      transcription: '内容',
      organization: { title: '票据', collection: '模型新建' },
    })));

    const result = await recognizeTicketWithCloudVision(config, ['file:///image.jpg'], { collectionCandidates: ['已有合集'] });
    expect(result.organization.collection).toBeUndefined();
  });

  it('多模态默认关闭时不读取图片或发送请求', async () => {
    await expect(recognizeTicketWithCloudVision({ ...config, vision: { enabled: false } }, ['file:///image.jpg'])).rejects.toThrow('请先在设置中启用多模态识别');
    expect(preparePayloads).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('私密票据在任何图片处理前阻断', async () => {
    await expect(recognizeTicketWithCloudVision(config, ['file:///image.jpg'], { isPrivate: true })).rejects.toThrow('私密票据禁止上传图片');
    expect(preparePayloads).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('接口拒绝图片时给出模型兼容性诊断', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 422, headers: { get: () => null } });
    await expect(recognizeTicketWithCloudVision(config, ['file:///image.jpg'])).rejects.toThrow('模型或接口未接受图片请求');
  });

  it('确认弹窗只展示接口主机，不包含路径或凭据', () => {
    expect(getLlmEndpointHost(config)).toBe('api.example.test');
  });
});
