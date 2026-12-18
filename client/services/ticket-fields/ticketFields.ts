/**
 * 票据金额与自定义字段的纯领域逻辑。
 *
 * 这里不依赖 React Native、文件系统或加密服务，便于在录入、存储、备份和
 * 服务端契约测试中复用同一套边界规则。金额与数字值均使用规范化十进制字符串，
 * 避免二进制浮点造成 0.1 + 0.2 一类的误差。
 */

export const TICKET_CURRENCIES = ['CNY', 'USD', 'EUR', 'JPY', 'GBP', 'HKD', 'TWD'] as const;
export type TicketCurrency = (typeof TICKET_CURRENCIES)[number];

export const CREDIT_CURRENCY = TICKET_CURRENCIES[0];
export const MAX_AMOUNT_INTEGER_DIGITS = 12;
export const MAX_AMOUNT_DECIMAL_PLACES = 2;
export const MAX_CUSTOM_TEXT_LENGTH = 500;
export const MAX_FIELD_NAME_LENGTH = 30;
export const MAX_FIELD_DEFINITIONS = 50;
export const MAX_ENABLED_FIELD_DEFINITIONS = 30;
export const FIELD_ID_PATTERN = /^\w[\w-]{0,99}$/;

export const CURRENCY_META: Record<TicketCurrency, { symbol: string; minorUnits: number; label: string }> = {
  CNY: { symbol: '¥', minorUnits: 2, label: '人民币' },
  USD: { symbol: '$', minorUnits: 2, label: '美元' },
  EUR: { symbol: '€', minorUnits: 2, label: '欧元' },
  JPY: { symbol: '¥', minorUnits: 0, label: '日元' },
  GBP: { symbol: '£', minorUnits: 2, label: '英镑' },
  HKD: { symbol: 'HK$', minorUnits: 2, label: '港币' },
  TWD: { symbol: 'NT$', minorUnits: 2, label: '新台币' },
};

export type TicketFieldType = 'text' | 'number' | 'date';

export interface TicketFieldDefinition {
  id: string;
  name: string;
  type: TicketFieldType;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  /** 软删除时间；定义保留是为了继续解释历史票据值。 */
  deletedAt?: string;
}

/** key 是字段定义 ID；未知 ID 可作为缺失定义的历史值安全保留。 */
export type TicketCustomFieldValues = Record<string, string>;

export interface TicketMoney {
  amount?: string;
  currency?: TicketCurrency;
}

export class TicketFieldValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TicketFieldValidationError';
  }
}

export function isTicketCurrency(value: unknown): value is TicketCurrency {
  return typeof value === 'string' && (TICKET_CURRENCIES as readonly string[]).includes(value.toUpperCase());
}

export function normalizeCurrency(value: unknown): TicketCurrency | undefined {
  return isTicketCurrency(value) ? value.toUpperCase() as TicketCurrency : undefined;
}

function canonicalDecimal(raw: string, decimalPlaces: number, label: string): string {
  const value = raw.trim();
  if (!value) return '';
  const pattern = decimalPlaces === 0
    ? /^\d{1,12}$/
    : /^(?:\d{1,12}(?:\.\d{0,2})?|\.\d{1,2})$/;
  if (!pattern.test(value)) {
    throw new TicketFieldValidationError(`${label}格式不正确，且不能为负数`);
  }

  const [integerPart = '0', rawFraction = ''] = value.split('.');
  if (integerPart.length > MAX_AMOUNT_INTEGER_DIGITS) {
    throw new TicketFieldValidationError(`${label}超出允许范围`);
  }
  if (rawFraction.length > decimalPlaces) {
    throw new TicketFieldValidationError(`${label}最多允许 ${decimalPlaces} 位小数`);
  }
  const integer = integerPart.replace(/^0+(?=\d)/, '') || '0';
  if (integer.length > MAX_AMOUNT_INTEGER_DIGITS || (integer.length === MAX_AMOUNT_INTEGER_DIGITS && integer > '999999999999')) {
    throw new TicketFieldValidationError(`${label}超出允许范围`);
  }
  const fraction = rawFraction.padEnd(decimalPlaces, '0');
  return decimalPlaces > 0 && fraction ? `${integer}.${fraction}` : integer;
}

/** 校验金额输入；空值返回 undefined，不把空字符串静默转换为 0。 */
export function normalizeAmountInput(input: unknown, currency: unknown = CREDIT_CURRENCY): string | undefined {
  if (input === null || input === undefined) return undefined;
  if (typeof input !== 'string' && typeof input !== 'number') {
    throw new TicketFieldValidationError('金额格式不正确');
  }
  if (typeof input === 'number' && !Number.isFinite(input)) {
    throw new TicketFieldValidationError('金额必须是有限数字');
  }
  const raw = String(input).trim();
  if (!raw) return undefined;
  const normalizedCurrency = normalizeCurrency(currency) ?? CREDIT_CURRENCY;
  const minorUnits = CURRENCY_META[normalizedCurrency].minorUnits;
  const amount = canonicalDecimal(raw, minorUnits, '金额');
  return amount || undefined;
}

export function normalizeMoneyInput(amountInput: unknown, currencyInput: unknown): TicketMoney {
  const amount = normalizeAmountInput(amountInput, currencyInput);
  // 显式返回 undefined，覆盖调用方 ...data 中可能存在的 null/旧值，确保“清空”生效。
  if (!amount) return { amount: undefined, currency: undefined };
  return { amount, currency: normalizeCurrency(currencyInput) ?? CREDIT_CURRENCY };
}

/** 旧元数据/备份中的非法金额应被安全丢弃；新写入仍使用严格校验。 */
export function sanitizeAmount(value: unknown, currencyValue: unknown): TicketMoney {
  try {
    const currency = normalizeCurrency(currencyValue);
    if (typeof value !== 'string' && typeof value !== 'number') return {};
    const amount = normalizeAmountInput(value, currency ?? CREDIT_CURRENCY);
    return amount ? { amount, currency: currency ?? CREDIT_CURRENCY } : {};
  } catch {
    return {};
  }
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

export function validateFieldName(value: unknown): string {
  if (typeof value !== 'string') throw new TicketFieldValidationError('字段名称必须是文本');
  const name = value.trim();
  if (!name || name.length > MAX_FIELD_NAME_LENGTH) {
    throw new TicketFieldValidationError(`字段名称需为 1 至 ${MAX_FIELD_NAME_LENGTH} 个字符`);
  }
  return name;
}

export function validateFieldType(value: unknown): TicketFieldType {
  if (value !== 'text' && value !== 'number' && value !== 'date') {
    throw new TicketFieldValidationError('不支持的自定义字段类型');
  }
  return value;
}

export function assertFieldId(value: unknown): string {
  if (typeof value !== 'string' || !FIELD_ID_PATTERN.test(value)) {
    throw new TicketFieldValidationError('自定义字段 ID 无效');
  }
  return value;
}

function validTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString();
}

export interface FieldDefinitionInput {
  name: string;
  type: TicketFieldType;
}

/** 新增/编辑定义时检查数量和同类型重名（含停用、排除正在编辑的 ID）。 */
export function validateFieldDefinitionInput(
  input: FieldDefinitionInput,
  definitions: readonly TicketFieldDefinition[],
  editingId?: string,
): { name: string; type: TicketFieldType } {
  const name = validateFieldName(input.name);
  const type = validateFieldType(input.type);
  if (definitions.length >= MAX_FIELD_DEFINITIONS && !editingId) {
    throw new TicketFieldValidationError(`最多创建 ${MAX_FIELD_DEFINITIONS} 个字段`);
  }
  const duplicate = definitions.some(field => (
    field.id !== editingId
    && field.type === type
    && field.name.toLocaleLowerCase() === name.toLocaleLowerCase()
  ));
  if (duplicate) throw new TicketFieldValidationError('同类型字段中已存在相同名称');
  return { name, type };
}

export function canEnableField(definitions: readonly TicketFieldDefinition[], fieldId: string): boolean {
  const field = definitions.find(item => item.id === fieldId);
  if (!field || field.enabled || field.deletedAt) return false;
  return definitions.filter(item => item.enabled && !item.deletedAt).length < MAX_ENABLED_FIELD_DEFINITIONS;
}

/** 仅供设置读取/备份恢复使用：丢弃畸形项，并按 ID、同类型名称去重。 */
export function sanitizeFieldDefinitions(value: unknown): TicketFieldDefinition[] {
  if (!Array.isArray(value)) return [];
  const byId = new Set<string>();
  const byTypeAndName = new Set<string>();
  const result: TicketFieldDefinition[] = [];

  for (const raw of value.slice(0, MAX_FIELD_DEFINITIONS * 2)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    let id: string;
    let name: string;
    let type: TicketFieldType;
    try {
      id = assertFieldId(item.id);
      name = validateFieldName(item.name);
      type = validateFieldType(item.type);
    } catch {
      continue;
    }
    const identity = `${type}:${name.toLocaleLowerCase()}`;
    if (byId.has(id) || byTypeAndName.has(identity)) continue;
    const createdAt = validTimestamp(item.createdAt) ?? new Date(0).toISOString();
    const updatedAt = validTimestamp(item.updatedAt) ?? createdAt;
    const deletedAt = validTimestamp(item.deletedAt);
    result.push({
      id,
      name,
      type,
      enabled: item.enabled === true && !deletedAt,
      sortOrder: Number.isFinite(item.sortOrder) ? Math.max(0, Math.min(MAX_FIELD_DEFINITIONS * 1000, Number(item.sortOrder))) : result.length,
      createdAt,
      updatedAt,
      ...(deletedAt ? { deletedAt } : {}),
    });
    byId.add(id);
    byTypeAndName.add(identity);
    if (result.length >= MAX_FIELD_DEFINITIONS) break;
  }

  return result.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function getActiveFieldDefinitions(definitions: readonly TicketFieldDefinition[]): TicketFieldDefinition[] {
  return definitions
    .filter(field => field.enabled && !field.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function getHistoricalFieldDefinitions(definitions: readonly TicketFieldDefinition[]): TicketFieldDefinition[] {
  return definitions.filter(field => !field.enabled || Boolean(field.deletedAt));
}

function normalizeValueForDefinition(raw: unknown, type: TicketFieldType): string | undefined {
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const value = String(raw).trim();
  if (!value) return undefined;
  if (type === 'text') {
    if (value.length > MAX_CUSTOM_TEXT_LENGTH) throw new TicketFieldValidationError(`文本字段最多 ${MAX_CUSTOM_TEXT_LENGTH} 个字符`);
    return value;
  }
  if (type === 'number') return canonicalDecimal(value, MAX_AMOUNT_DECIMAL_PLACES, '数字字段');
  if (!isValidIsoDate(value)) throw new TicketFieldValidationError('日期字段需为有效日期（YYYY-MM-DD）');
  return value;
}

/** 严格校验新写入；未知 ID 拒绝，停用/删除定义的新输入忽略。 */
export function validateCustomFieldValues(
  input: unknown,
  definitions: readonly TicketFieldDefinition[],
  existingValues: TicketCustomFieldValues = {},
): TicketCustomFieldValues {
  if (input === undefined || input === null || input === '') return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TicketFieldValidationError('自定义字段值格式不正确');
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_FIELD_DEFINITIONS) {
    throw new TicketFieldValidationError('自定义字段数量超出限制');
  }
  const definitionById = new Map(definitions.map(field => [field.id, field]));
  const result: TicketCustomFieldValues = {};
  for (const [rawId, rawValue] of entries) {
    const id = assertFieldId(rawId);
    const definition = definitionById.get(id);
    if (!definition) {
      // 编辑旧票据时，定义可能尚未从备份恢复；允许原样提交已有历史值，
      // 但拒绝借更新接口新增未知字段。
      if (existingValues[id] === rawValue && typeof rawValue === 'string' && rawValue.length <= MAX_CUSTOM_TEXT_LENGTH) {
        result[id] = rawValue;
        continue;
      }
      throw new TicketFieldValidationError('自定义字段不存在，请刷新后重试');
    }
    if (!definition.enabled || definition.deletedAt) {
      // 停用/删除字段的新输入忽略；已有历史值由 merge 逻辑保留。
      continue;
    }
    const value = normalizeValueForDefinition(rawValue, definition.type);
    if (value !== undefined) result[id] = value;
  }
  return result;
}

/**
 * 恢复/读取旧元数据时使用：单个非法值不会拖垮整张票据。
 * 未知 ID 只要结构合法且值有界就保留为历史文本，避免定义暂时缺失时丢数据。
 */
export function sanitizeCustomFieldValues(
  input: unknown,
  definitions: readonly TicketFieldDefinition[] = [],
): TicketCustomFieldValues | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const result: TicketCustomFieldValues = {};
  for (const [id, rawValue] of Object.entries(input as Record<string, unknown>).slice(0, MAX_FIELD_DEFINITIONS)) {
    try {
      assertFieldId(id);
      const definition = definitions.find(field => field.id === id);
      const value = normalizeValueForDefinition(rawValue, definition?.type ?? 'text');
      if (value !== undefined) result[id] = value;
    } catch {
      // 仅丢弃当前坏值，其他字段和票据主体仍可恢复。
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 更新时保留停用/删除定义以及定义缺失（未知 ID）的历史值。
 * 只有仍在启用的字段以本次提交为准，允许清空。
 */
export function mergeCustomValuesForUpdate(
  nextInput: unknown,
  definitions: readonly TicketFieldDefinition[],
  existingValues: TicketCustomFieldValues | undefined,
): TicketCustomFieldValues {
  const next = validateCustomFieldValues(nextInput, definitions, existingValues);
  const merged: TicketCustomFieldValues = { ...next };
  for (const [id, value] of Object.entries(existingValues ?? {})) {
    const definition = definitions.find(field => field.id === id);
    if (!definition || !definition.enabled || Boolean(definition.deletedAt)) {
      merged[id] = value;
    }
  }
  return merged;
}

export function formatTicketAmount(amount: unknown, currencyValue: unknown): string {
  try {
    const money = sanitizeAmount(amount, currencyValue);
    if (!money.amount || !money.currency) return '';
    const meta = CURRENCY_META[money.currency];
    return `${meta.symbol}${money.amount} ${money.currency}`;
  } catch {
    return '';
  }
}

export interface DisplayTicketField {
  id: string;
  name: string;
  value: string;
  historical: boolean;
}

/** 详情/PDF 共用：有定义时显示名称，缺失定义时不向用户暴露原始 ID。 */
export function getDisplayTicketFields(
  values: TicketCustomFieldValues | undefined,
  definitions: readonly TicketFieldDefinition[] = [],
): DisplayTicketField[] {
  if (!values) return [];
  return Object.entries(values).flatMap(([id, rawValue]) => {
    const definition = definitions.find(field => field.id === id);
    if (!rawValue) return [];
    return [{
      id,
      name: definition?.name ?? '历史字段',
      value: rawValue,
      historical: !definition?.enabled || Boolean(definition?.deletedAt),
    }];
  });
}

/** 搜索文本只由票据正文和当前字段定义组成；调用方不得对锁定私密票据执行。 */
export function buildStructuredSearchText(
  ticket: { amount?: string; currency?: string; customFields?: TicketCustomFieldValues },
  definitions: readonly TicketFieldDefinition[] = [],
): string {
  const parts: string[] = [];
  if (ticket.amount) {
    parts.push(ticket.amount);
    const formatted = formatTicketAmount(ticket.amount, ticket.currency);
    if (formatted) parts.push(formatted);
    if (ticket.currency) parts.push(ticket.currency);
  }
  for (const field of getDisplayTicketFields(ticket.customFields, definitions)) {
    parts.push(field.name, field.value);
  }
  return parts.join('\n');
}
