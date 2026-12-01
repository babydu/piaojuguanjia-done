jest.mock('@/services/security/SecureCredentialStore', () => ({
  getCredential: jest.fn(),
  getEndpointCredential: jest.fn(),
}), { virtual: true });

import { requestLlmCompletion, requestLlmTicketOrganization } from './UserAiService';
import type { UserLlmConfig } from '@/services/local-storage/types';

const getCredential = jest.requireMock('@/services/security/SecureCredentialStore').getCredential as jest.Mock;
const getEndpointCredential = jest.requireMock('@/services/security/SecureCredentialStore').getEndpointCredential as jest.Mock;
const config: UserLlmConfig = { enabled: true, baseUrl: 'https://api.example.test/v1', model: 'test-model', timeoutMs: 1_000 };
const jsonResponse = (payload: unknown) => ({
  ok: true,
  status: 200,
  headers: { get: (name: string) => name === 'content-type' ? 'application/json' : null },
  text: async () => JSON.stringify(payload),
});

describe('requestLlmTicketOrganization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCredential.mockResolvedValue('secret');
    getEndpointCredential.mockResolvedValue('secret');
  });

  it('校验结构化整理结果并保留允许字段', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票","tags":["交通","交通","  "]}' } }] }));
    await expect(requestLlmTicketOrganization(config, { ocrText: '行程信息' })).resolves.toEqual({ title: '车票', tags: ['交通'] });
  });

  it('保留自动回填所需的文字整理字段', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"展览门票","summary":"当日入场凭证","location":"美术馆","notes":"建议提前入场","tags":["展览"],"collection":"周末活动"}' } }] }));
    await expect(requestLlmTicketOrganization(config, { ocrText: '展览入场信息', collectionCandidates: ['周末活动'] })).resolves.toEqual({
      title: '展览门票', summary: '当日入场凭证', location: '美术馆', notes: '建议提前入场', tags: ['展览'], collection: '周末活动',
    });
  });

  it('拒绝非 JSON 响应', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '建议如下' } }] }));
    await expect(requestLlmTicketOrganization(config, {})).rejects.toThrow('LLM 整理结果格式无效');
  });

  it('任何私密票据都阻止请求，无法通过历史授权字段绕过', async () => {
    await expect(requestLlmTicketOrganization(config, { isPrivate: true, ocrText: '私密内容' })).rejects.toThrow('私密票据禁止发送给');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('携带 API Key 的请求禁止跟随重定向', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票"}' } }] }));
    await requestLlmTicketOrganization(config, { ocrText: '行程信息' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.redirect).toBe('error');
  });

  it('仅向 LLM 发送文字字段和已有合集候选，不发送图片或隐私标记', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票"}' } }] }));
    await requestLlmTicketOrganization(config, {
      ocrText: '行程信息',
      title: '票据',
      collectionCandidates: ['周末活动', '交通票据', '周末活动'],
    });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.messages[1].content).toContain('行程信息');
    expect(body.messages[1].content).toContain('"collectionCandidates":["周末活动","交通票据"]');
    expect(body.messages[1].content).not.toContain('allowLlmProcessing');
    expect(body.messages[1].content).not.toContain('isPrivate');
    expect(body.messages[1].content).not.toContain('image');
  });

  it('仅接受已有合集候选中的合集名称', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票","collection":"模型自建合集"}' } }] }));

    await expect(requestLlmTicketOrganization(config, {
      ocrText: '行程信息',
      collectionCandidates: ['交通票据'],
    })).resolves.toEqual({ title: '车票' });
  });

  it('拒绝包含内部控制字符的 LLM API Key，且不会进入网络层', async () => {
    getEndpointCredential.mockResolvedValue('secret\nvalue');

    await expect(requestLlmTicketOrganization(config, { ocrText: '行程信息' })).rejects.toThrow('LLM API Key 格式无效');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('裁剪 LLM 输入并避免重复发送相同的备注和 OCR 原文', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票"}' } }] }));
    const text = '票'.repeat(8_000);

    await requestLlmTicketOrganization(config, {
      notes: text,
      ocrText: text,
      tags: Array.from({ length: 30 }, (_, index) => `标签${index}`),
      collectionCandidates: Array.from({ length: 60 }, (_, index) => `合集${index}`),
    });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    const body = JSON.parse(options.body);
    const ticket = JSON.parse(body.messages[1].content);
    expect(ticket.ocrText).toHaveLength(6_000);
    expect(ticket.notes).toBeUndefined();
    expect(ticket.tags).toHaveLength(20);
    expect(ticket.collectionCandidates).toHaveLength(50);
  });

  it('将调用方取消信号传递给 LLM 请求', async () => {
    global.fetch = jest.fn().mockImplementation((_url, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('请求已取消'), { name: 'AbortError' }));
      }, { once: true });
    }));
    const controller = new AbortController();
    const request = requestLlmTicketOrganization(config, { ocrText: '行程信息' }, controller.signal);

    await new Promise(resolve => setTimeout(resolve, 0));
    controller.abort();

    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('在读取响应体前拒绝超大 LLM 响应', async () => {
    const text = jest.fn();
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: (name: string) => name === 'content-length' ? String(70 * 1024) : 'application/json' },
      text,
    });

    await expect(requestLlmCompletion(config, [{ role: 'user', content: '整理' }])).rejects.toThrow('LLM 响应过大');
    expect(text).not.toHaveBeenCalled();
  });

  it.each([
    [400, '请求参数无效'],
    [401, 'API Key 无效'],
    [403, '没有访问权限'],
    [404, '地址或接口路径错误'],
    [429, '额度不足'],
    [500, '服务暂时不可用'],
  ])('将 HTTP %s 转换为安全的诊断提示', async (status, message) => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status,
      headers: { get: () => null },
    });

    await expect(requestLlmCompletion(config, [{ role: 'user', content: '整理' }])).rejects.toThrow(message);
  });

  it('兼容已经包含 chat/completions 的 LLM 地址', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"车票"}' } }] }));
    const fullEndpointConfig = { ...config, baseUrl: 'https://api.example.test/v1/chat/completions/' };

    await requestLlmCompletion(fullEndpointConfig, [{ role: 'user', content: '整理' }]);

    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('https://api.example.test/v1/chat/completions');
  });

  it('拒绝无法安全传入原生文本组件的模型字段', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: '{"title":"危险\\u0000标题"}' } }] }));

    await expect(requestLlmTicketOrganization(config, { ocrText: '行程信息' })).rejects.toThrow('LLM 整理结果为空');
  });

  it('兼容文本内容分片并发送输出上限', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ choices: [{ message: { content: [{ type: 'text', text: '{"title":"车票"}' }] } }] }));

    await expect(requestLlmTicketOrganization(config, { ocrText: '行程信息' })).resolves.toEqual({ title: '车票' });
    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(JSON.parse(options.body).max_tokens).toBe(2_048);
  });
});
