import {
  hasOwn,
  mapStoredCustomFields,
  parseCustomFields,
  parseCustomFieldsForUpdate,
  parseMoneyPatch,
  TicketFieldValidationError,
  type MoneyPatch,
  type TicketCustomFieldValues,
} from '../services/ticket-fields.js';
import type { UnknownRecord } from './types.js';

export { TicketFieldValidationError };

export interface TicketInput {
  title: string;
  summary: string | null;
  ocrText: string | null;
  collectionId: string | null;
  location: string | null;
  ticketDate: string | null;
  expiryDate: string | null;
  notes: string | null;
  isPrivate: boolean;
  deviceId: string | null;
  tagIds: string[];
  tagNames: string[];
  imageKeys: string[];
  money: MoneyPatch;
  customFields: TicketCustomFieldValues;
  collectionWasUpdated: boolean;
  tagsWereUpdated: boolean;
}

export interface TicketUpdateInput {
  title?: string;
  summary?: string | null;
  ocrText?: string | null;
  collectionId?: string | null;
  location?: string | null;
  ticketDate?: string | null;
  expiryDate?: string | null;
  notes?: string | null;
  isPrivate?: boolean;
  tagIds: string[];
  tagNames: string[];
  money: MoneyPatch;
  customFields?: TicketCustomFieldValues;
  collectionWasUpdated: boolean;
  tagsWereUpdated: boolean;
}

export class RequestValidationError extends Error {}

function optionalText(
  body: UnknownRecord,
  key: string,
  maxLength: number,
  options: { required?: boolean } = {},
): string | null | undefined {
  if (body[key] === undefined) {
    if (options.required) throw new RequestValidationError('缺少必要参数');
    return undefined;
  }
  const value = body[key];
  if (value === null && !options.required) return null;
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new RequestValidationError('票据文本内容超出允许长度');
  }
  return value;
}

export function validateAndNormalizeDate(dateStr: string, fieldName: string): { error?: string; date?: string } {
  if (!dateStr) return { date: undefined };

  const cleanStr = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(cleanStr)) {
    return { date: cleanStr.split('T')[0] };
  }

  const dashMatch = cleanStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (dashMatch) {
    const [, year, month, day] = dashMatch;
    return { date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
  }

  const slashMatch = cleanStr.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (slashMatch) {
    const [, year, month, day] = slashMatch;
    return { date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` };
  }

  const parsed = Date.parse(cleanStr);
  if (!Number.isNaN(parsed)) {
    const date = new Date(parsed);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    if (year >= 1900 && year <= 2100) {
      return { date: `${year}-${month}-${day}` };
    }
  }

  return { error: `${fieldName}格式无效，请使用 YYYY-MM-DD 格式` };
}

function normalizeDateField(value: string | null | undefined, fieldName: string): string | null | undefined {
  if (value === undefined || value === null || value === '') return value === undefined ? undefined : null;
  const result = validateAndNormalizeDate(value, fieldName);
  if (result.error) throw new RequestValidationError(result.error);
  return result.date || null;
}

function normalizeTags(body: UnknownRecord, partial: boolean): {
  tagIds: string[];
  tagNames: string[];
  tagsWereUpdated: boolean;
} {
  const tagNamesWereUpdated = hasOwn(body, 'tagNames');
  const tagsWereUpdated = tagNamesWereUpdated || hasOwn(body, 'tagIds');
  const tagIdsInput = body.tagIds;
  const tagNamesInput = body.tagNames;

  if (tagsWereUpdated && tagIdsInput !== undefined && !Array.isArray(tagIdsInput)) {
    throw new RequestValidationError('标签参数无效');
  }
  if (tagNamesWereUpdated && !Array.isArray(tagNamesInput)) {
    throw new RequestValidationError('标签参数无效');
  }

  const tagIds = Array.isArray(tagIdsInput)
    ? [...new Set(tagIdsInput.filter((tagId): tagId is string => typeof tagId === 'string'))]
    : [];
  const tagNames = Array.isArray(tagNamesInput)
    ? [...new Set(tagNamesInput
      .filter((name): name is string => typeof name === 'string')
      .map((name) => name.trim())
      .filter(Boolean))]
    : [];

  if (tagIds.length > 20) throw new RequestValidationError('每张票据最多支持 20 个标签');
  if ((!partial || tagNamesWereUpdated) && (tagNames.length > 20 || tagNames.some((name) => name.length > 100))) {
    throw new RequestValidationError('标签数量或名称长度超出限制');
  }
  return { tagIds, tagNames, tagsWereUpdated };
}

export interface ValidationContext {
  preferences?: unknown;
  currentMoney?: { amount?: unknown; currency?: unknown };
  /** 更新时数据库中的现有值，用于保留停用/删除/未知字段的历史数据。 */
  currentCustomFields?: unknown;
  /** 事务外预校验只关心隐私标志，跳过需要数据库上下文的 customFields 校验。 */
  deferCustomFields?: boolean;
}

export function validateCreateTicketInput(body: unknown, context: ValidationContext = {}): TicketInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestValidationError('请求体格式无效');
  }
  const input = body as UnknownRecord;
  if (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 200) {
    throw new RequestValidationError('票据标题需为 1 至 200 个字符');
  }
  const summary = optionalText(input, 'summary', 5000);
  const ocrText = optionalText(input, 'ocrText', 20000);
  const notes = optionalText(input, 'notes', 10000);
  const location = optionalText(input, 'location', 200);
  if (input.isPrivate !== undefined && typeof input.isPrivate !== 'boolean') {
    throw new RequestValidationError('隐私参数无效');
  }
  if (input.deviceId !== undefined && input.deviceId !== null &&
    (typeof input.deviceId !== 'string' || input.deviceId.length > 100)) {
    throw new RequestValidationError('设备 ID 参数无效');
  }
  if (input.collectionId !== undefined && input.collectionId !== null && typeof input.collectionId !== 'string') {
    throw new RequestValidationError('合集参数无效');
  }

  const requestedImageKeys = input.imageKeys;
  const requestedKeysAreValid = input.imageKeys === undefined || (
    Array.isArray(requestedImageKeys) &&
    requestedImageKeys.every((ref) => typeof ref === 'string' && ref.length > 0)
  );
  const urlsAreValid = input.imageUrls === undefined || (
    Array.isArray(input.imageUrls) &&
    input.imageUrls.every((ref) => typeof ref === 'string' && ref.length > 0)
  );
  if (!requestedKeysAreValid || !urlsAreValid) {
    throw new RequestValidationError('图片参数无效');
  }

  // 与旧实现一致：非空 imageKeys 优先；空数组时回退到 imageUrls。
  const suppliedImageRefs = Array.isArray(requestedImageKeys) && requestedImageKeys.length > 0
    ? requestedImageKeys
    : Array.isArray(input.imageUrls) ? input.imageUrls : [];
  const imageKeys = [...new Set(suppliedImageRefs as string[])];
  if (imageKeys.length === 0) throw new RequestValidationError('请至少上传一张图片');
  if (imageKeys.length > 10 || imageKeys.some((value) => value.length > 1024)) {
    throw new RequestValidationError('每张票据最多支持 10 张有效图片');
  }

  const tags = normalizeTags(input, false);
  const money = parseMoneyPatch(input, {
    partial: false,
    currentAmount: context.currentMoney?.amount,
    currentCurrency: context.currentMoney?.currency,
  });
  const customFields = parseCustomFields(
    input.customFields === undefined ? {} : input.customFields,
    context.preferences,
  );

  return {
    title: input.title.trim(),
    summary: summary || null,
    ocrText: ocrText || null,
    collectionId: typeof input.collectionId === 'string' && input.collectionId ? input.collectionId : null,
    location: location || null,
    ticketDate: normalizeDateField(optionalText(input, 'ticketDate', 20), '票据日期') ?? null,
    expiryDate: normalizeDateField(optionalText(input, 'expiryDate', 20), '到期日期') ?? null,
    notes: notes || null,
    isPrivate: input.isPrivate === true,
    deviceId: typeof input.deviceId === 'string' && input.deviceId ? input.deviceId : null,
    tagIds: tags.tagIds,
    tagNames: tags.tagNames,
    imageKeys,
    money,
    customFields,
    collectionWasUpdated: hasOwn(input, 'collectionId'),
    tagsWereUpdated: tags.tagsWereUpdated,
  };
}

export function validateUpdateTicketInput(body: unknown, context: ValidationContext = {}): TicketUpdateInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestValidationError('请求体格式无效');
  }
  const input = body as UnknownRecord;
  if (input.title !== undefined &&
    (typeof input.title !== 'string' || !input.title.trim() || input.title.trim().length > 200)) {
    throw new RequestValidationError('票据标题需为 1 至 200 个字符');
  }
  const summary = optionalText(input, 'summary', 5000);
  const ocrText = optionalText(input, 'ocrText', 20000);
  const notes = optionalText(input, 'notes', 10000);
  const location = optionalText(input, 'location', 200);
  if (input.isPrivate !== undefined && typeof input.isPrivate !== 'boolean') {
    throw new RequestValidationError('隐私参数无效');
  }

  const collectionWasUpdated = hasOwn(input, 'collectionId');
  if (collectionWasUpdated && input.collectionId !== null &&
    typeof input.collectionId !== 'string') {
    throw new RequestValidationError('合集参数无效');
  }

  const tags = normalizeTags(input, true);
  const money = parseMoneyPatch(input, {
    partial: true,
    currentAmount: context.currentMoney?.amount,
    currentCurrency: context.currentMoney?.currency,
  });
  const customFields = hasOwn(input, 'customFields') && !context.deferCustomFields
    ? parseCustomFieldsForUpdate(
      input.customFields,
      context.preferences,
      mapStoredCustomFields(context.currentCustomFields),
    )
    : undefined;

  return {
    ...(input.title !== undefined ? { title: input.title.trim() } : {}),
    ...(summary !== undefined ? { summary: summary || null } : {}),
    ...(ocrText !== undefined ? { ocrText: ocrText || null } : {}),
    ...(collectionWasUpdated ? { collectionId: typeof input.collectionId === 'string' && input.collectionId ? input.collectionId : null } : {}),
    ...(location !== undefined ? { location: location || null } : {}),
    ...(input.ticketDate !== undefined
      ? { ticketDate: normalizeDateField(optionalText(input, 'ticketDate', 20), '票据日期') ?? null }
      : {}),
    ...(input.expiryDate !== undefined
      ? { expiryDate: normalizeDateField(optionalText(input, 'expiryDate', 20), '到期日期') ?? null }
      : {}),
    ...(notes !== undefined ? { notes: notes || null } : {}),
    ...(typeof input.isPrivate === 'boolean' ? { isPrivate: input.isPrivate } : {}),
    tagIds: tags.tagIds,
    tagNames: tags.tagNames,
    money,
    customFields,
    collectionWasUpdated,
    tagsWereUpdated: tags.tagsWereUpdated,
  };
}
