import type { UserLlmConfig } from '@/services/local-storage/types';
import { getEndpointCredential } from '@/services/security/SecureCredentialStore';

const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_LLM_RESPONSE_LENGTH = 64 * 1024;
const MAX_API_KEY_LENGTH = 4_096;
const MAX_LLM_TITLE_LENGTH = 500;
const MAX_LLM_SUMMARY_LENGTH = 2_000;
const MAX_LLM_LOCATION_LENGTH = 500;
const MAX_LLM_NOTES_LENGTH = 4_000;
const MAX_LLM_OCR_TEXT_LENGTH = 6_000;
const MAX_LLM_TAGS = 20;
const MAX_LLM_COLLECTIONS = 50;
const MAX_LLM_OUTPUT_TOKENS = 2_048;

export interface LlmTicketOrganization {
  title?: string;
  summary?: string;
  location?: string;
  notes?: string;
  tags?: string[];
  collection?: string;
}

export interface LlmTicketInput extends Pick<LlmTicketOrganization, 'title' | 'summary' | 'location' | 'notes'> {
  ocrText?: string;
  tags?: string[];
  collectionCandidates?: string[];
  isPrivate?: boolean;
}

export type LlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'original' | 'auto' } };

export type LlmMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | LlmContentPart[];
};

export class LlmServiceError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'LlmServiceError';
  }
}

function validateHttpsUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label}地址格式无效`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error(`${label}需要使用不含凭据的 HTTPS 地址`);
  }
  return url;
}

function validateTimeout(timeoutMs: number): void {
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error('服务超时需为 1000 至 120000 毫秒');
  }
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some(character => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

function buildLlmCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const normalizedPath = url.pathname.replace(/\/+$/, '');
  if (!normalizedPath.endsWith('/chat/completions')) {
    url.pathname = `${normalizedPath}/chat/completions`;
  } else {
    url.pathname = normalizedPath;
  }
  return url.toString();
}

function createServiceRequestError(serviceName: string, status: number): LlmServiceError {
  const messages: Record<number, string> = {
    400: `${serviceName} 请求参数无效，请检查模型名称和接口兼容性`,
    401: `${serviceName} API Key 无效或已过期`,
    403: `${serviceName} API Key 没有访问权限`,
    404: `${serviceName} 地址或接口路径错误，请填写 OpenAI 兼容 API 根地址`,
    408: `${serviceName} 服务请求超时`,
    413: `${serviceName} 请求内容过大`,
    422: `${serviceName} 请求参数不被服务支持`,
    429: `${serviceName} 额度不足或请求频率受限`,
  };
  return new LlmServiceError(messages[status] ?? (status >= 500
    ? `${serviceName} 服务暂时不可用，请稍后重试`
    : `${serviceName} 请求失败（HTTP ${status}）`), status);
}

export function validateUserApiKey(value: string, label: string): string {
  const apiKey = value.trim();
  if (!apiKey || apiKey.length > MAX_API_KEY_LENGTH || hasControlCharacters(apiKey)) {
    throw new Error(`${label} API Key 格式无效`);
  }
  return apiKey;
}

function truncateText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : undefined;
}

export function validateUserLlmConfig(config: UserLlmConfig): UserLlmConfig {
  const baseUrl = validateHttpsUrl(config.baseUrl, 'LLM').toString().replace(/\/$/, '');
  if (!config.model.trim() || config.model.length > 128) {
    throw new Error('模型名称长度无效');
  }
  validateTimeout(config.timeoutMs);
  return {
    ...config,
    baseUrl,
    model: config.model.trim(),
    vision: { enabled: config.vision?.enabled === true },
  };
}

/** 发起带凭据的请求，并把网络失败与超时归一为可展示文案。 */
async function requestWithAbort(serviceName: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new Error(`${serviceName} 连接失败，请检查网络与 API 根地址`);
  }
}

async function postJson(
  serviceName: string,
  url: string,
  body: unknown,
  apiKey: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const abortRequest = () => controller.abort();
  signal?.addEventListener('abort', abortRequest, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await requestWithAbort(serviceName, url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      // 携带 API Key 的请求禁止自动跳转，防止密钥被转发到其他主机。
      redirect: 'error',
    });
    if (!response.ok) {
      throw createServiceRequestError(serviceName, response.status);
    }
    const contentLength = response.headers.get('content-length');
    if (contentLength && Number.isFinite(Number(contentLength)) && Number(contentLength) > MAX_LLM_RESPONSE_LENGTH) {
      throw new Error('LLM 响应过大');
    }
    const contentType = response.headers.get('content-type');
    if (contentType && !contentType.toLowerCase().includes('json')) {
      throw new Error('LLM 响应格式无效');
    }
    const raw = await response.text();
    if (raw.length > MAX_LLM_RESPONSE_LENGTH) {
      throw new Error('LLM 响应过大');
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('LLM 响应格式无效');
    }
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortRequest);
  }
}

export async function requestLlmCompletion(
  config: UserLlmConfig,
  messages: LlmMessage[],
  signal?: AbortSignal,
  maxOutputTokens: number = MAX_LLM_OUTPUT_TOKENS,
): Promise<string> {
  const validated = validateUserLlmConfig(config);
  if (!validated.enabled) {
    throw new Error('LLM 服务未启用');
  }
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8_192) {
    throw new Error('LLM 输出长度无效');
  }
  const savedApiKey = await getEndpointCredential('llm-api-key', validated.baseUrl);
  if (!savedApiKey) throw new Error('请先保存 LLM API Key');
  const apiKey = validateUserApiKey(savedApiKey, 'LLM');
  const result = await postJson(
    'LLM',
    buildLlmCompletionsUrl(validated.baseUrl),
     { model: validated.model, messages, stream: false, max_tokens: maxOutputTokens },
    apiKey,
    validated.timeoutMs,
    signal,
  ) as { choices?: Array<{ message?: { content?: unknown } }> };
  const rawContent = result.choices?.[0]?.message?.content;
  const content = typeof rawContent === 'string'
    ? rawContent
    : Array.isArray(rawContent)
      ? rawContent
        .map((part: unknown) => {
          if (typeof part !== 'object' || part === null || !('text' in part)) return '';
          const text = part.text;
          return typeof text === 'string' ? text : '';
        })
        .join('')
      : '';
  if (!content) {
    throw new Error('LLM 服务未返回可用内容');
  }
  return content;
}

function sanitizeLlmText(value: string, maxLength: number): string | undefined {
  let sanitized = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return undefined;
      sanitized += value[index] + value[index + 1];
      index += 1;
      continue;
    }
    if ((code >= 0xdc00 && code <= 0xdfff) || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f)) {
      return undefined;
    }
    sanitized += value[index];
  }
  const trimmed = sanitized.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : undefined;
}

export function parseLlmTicketOrganization(content: string): LlmTicketOrganization {
  const json = content.trim().replace(/^```json\s*|\s*```$/g, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error('LLM 整理结果格式无效');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('LLM 整理结果格式无效');
  }

  const value = parsed as Record<string, unknown>;
  const text = (key: string, maxLength: number): string | undefined => {
    const item = value[key];
    return typeof item === 'string' ? sanitizeLlmText(item, maxLength) : undefined;
  };
  const tags = Array.isArray(value.tags)
    ? [...new Set(value.tags
      .filter((tag): tag is string => typeof tag === 'string')
      .map(tag => sanitizeLlmText(tag, 80))
      .filter((tag): tag is string => Boolean(tag)))].slice(0, 20)
    : undefined;
  const organization: LlmTicketOrganization = {};
  const title = text('title', 500);
  const summary = text('summary', 2_000);
  const location = text('location', 500);
  const notes = text('notes', 4_000);
  const collection = text('collection', 200);
  if (title) organization.title = title;
  if (summary) organization.summary = summary;
  if (location) organization.location = location;
  if (notes) organization.notes = notes;
  if (collection) organization.collection = collection;
  if (tags?.length) organization.tags = tags;
  if (Object.keys(organization).length === 0) {
    throw new Error('LLM 整理结果为空');
  }
  return organization;
}

export async function requestLlmTicketOrganization(
  config: UserLlmConfig,
  ticket: LlmTicketInput,
  signal?: AbortSignal,
): Promise<LlmTicketOrganization> {
  // 隐私政策承诺私密票据不发送给文字 LLM，任何历史遗留的授权字段都不能绕过该边界。
  if (ticket.isPrivate) {
    throw new Error('私密票据禁止发送给 LLM');
  }
  const existingCollections = [...new Set((ticket.collectionCandidates ?? [])
    .filter((name): name is string => typeof name === 'string')
    .map(name => name.trim())
    .filter(name => name.length > 0 && name.length <= 200))].slice(0, MAX_LLM_COLLECTIONS);
  const ocrText = truncateText(ticket.ocrText, MAX_LLM_OCR_TEXT_LENGTH);
  const normalizedNotes = truncateText(ticket.notes, MAX_LLM_OCR_TEXT_LENGTH);
  const notes = normalizedNotes === ocrText ? undefined : truncateText(ticket.notes, MAX_LLM_NOTES_LENGTH);
  const requestTicket = {
    title: truncateText(ticket.title, MAX_LLM_TITLE_LENGTH),
    summary: truncateText(ticket.summary, MAX_LLM_SUMMARY_LENGTH),
    location: truncateText(ticket.location, MAX_LLM_LOCATION_LENGTH),
    notes: notes === ocrText ? undefined : notes,
    ocrText,
    tags: [...new Set((ticket.tags ?? [])
      .filter((tag): tag is string => typeof tag === 'string')
      .map(tag => tag.trim())
      .filter(tag => tag.length > 0 && tag.length <= 80))].slice(0, MAX_LLM_TAGS),
    collectionCandidates: existingCollections,
  };
  const content = await requestLlmCompletion(config, [
    {
      role: 'system',
      content: '你是票据整理助手。请分析 OCR 全文和已有表单信息，自动生成可直接保存的完整整理结果。仅返回 JSON 对象，必须尽量提供 title、summary、notes、tags 字段，可提供 location、collection 字段；notes 必须是基于整张票据内容的自然语言整理，包含主体、时间、地点、金额、用途或行程等可识别信息，不能只复制 OCR 原文。tags 为简短字符串数组。collection 只能从 collectionCandidates 中选择一个完全相同的已有合集名称，无法匹配时省略该字段。不得包含 Markdown。',
    },
    { role: 'user', content: JSON.stringify(requestTicket) },
  ], signal);
  if (content.length > MAX_LLM_RESPONSE_LENGTH) {
    throw new Error('LLM 整理结果超出长度限制');
  }
  const organization = parseLlmTicketOrganization(content);
  if (organization.collection && !existingCollections.includes(organization.collection)) {
    delete organization.collection;
  }
  if (Object.keys(organization).length === 0) {
    throw new Error('LLM 整理结果为空');
  }
  return organization;
}
