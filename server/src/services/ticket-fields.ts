/**
 * 票据金额、自定义字段与字段定义的服务端边界规则。
 *
 * 这里不依赖 Express、数据库或对象存储，便于 node:test 直接覆盖。金额统一
 * 使用十进制文本，NUMERIC(14,2) 最多容纳 12 位整数和 2 位小数。
 */

export const TICKET_CURRENCIES = ['CNY', 'USD', 'EUR', 'JPY', 'GBP', 'HKD', 'TWD'] as const;
export type TicketCurrency = (typeof TICKET_CURRENCIES)[number];

export const DEFAULT_TICKET_CURRENCY: TicketCurrency = 'CNY';
export const MAX_AMOUNT_INTEGER_DIGITS = 12;
export const MAX_CUSTOM_FIELDS = 50;
export const MAX_CUSTOM_VALUE_LENGTH = 500;
export const MAX_FIELD_DEFINITIONS = 50;
export const MAX_ENABLED_FIELD_DEFINITIONS = 30;
export const FIELD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

export type TicketFieldType = 'text' | 'number' | 'date';

export interface TicketFieldDefinition {
  id: string;
  name: string;
  type: TicketFieldType;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
}

export type TicketCustomFieldValues = Record<string, string>;

export class TicketFieldValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TicketFieldValidationError';
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function isTicketCurrency(value: unknown): value is TicketCurrency {
  return typeof value === 'string' && (TICKET_CURRENCIES as readonly string[]).includes(value);
}

export function parseCurrency(value: unknown): TicketCurrency {
  if (!isTicketCurrency(value)) {
    throw new TicketFieldValidationError('币种必须为 CNY、USD、EUR、JPY、GBP、HKD 或 TWD');
  }
  return value;
}

function normalizeDecimal(raw: string, decimalPlaces: number, label: string): string {
  const value = raw.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) {
    throw new TicketFieldValidationError(`${label}格式不正确，且不能为负数`);
  }

  const [rawInteger = '0', rawFraction = ''] = value.split('.');
  if (rawInteger.length > MAX_AMOUNT_INTEGER_DIGITS) {
    throw new TicketFieldValidationError(`${label}最多允许 ${MAX_AMOUNT_INTEGER_DIGITS} 位整数`);
  }
  const integer = rawInteger.replace(/^0+(?=\d)/, '') || '0';
  if (integer.length > MAX_AMOUNT_INTEGER_DIGITS) {
    throw new TicketFieldValidationError(`${label}最多允许 ${MAX_AMOUNT_INTEGER_DIGITS} 位整数`);
  }
  if (rawFraction.length > decimalPlaces) {
    throw new TicketFieldValidationError(`${label}最多允许 ${decimalPlaces} 位小数`);
  }

  const fraction = rawFraction.padEnd(decimalPlaces, '0');
  return decimalPlaces > 0 ? `${integer}.${fraction}` : integer;
}

/** 严格解析 API 金额；null、空字符串和纯空白都表示清空。 */
export function parseAmount(value: unknown, currency: TicketCurrency): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new TicketFieldValidationError('金额必须为十进制字符串或 null');
  }
  if (!value.trim()) return null;
  return normalizeDecimal(value, currency === 'JPY' ? 0 : 2, '金额');
}

export interface MoneyPatch {
  amount?: string | null;
  currency?: TicketCurrency | null;
}

function storedCurrency(value: unknown): TicketCurrency | null {
  return isTicketCurrency(value) ? value : null;
}

function currentAmount(value: unknown, currency: TicketCurrency): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  return mapStoredMoney(value, currency).amount;
}

/**
 * 解析创建/更新中的金额与币种。
 *
 * 创建时两者都未提交则写入空值；更新时未提交则不产生补丁。金额为空时两个
 * 字段一起清空。只修改币种且已有金额时，按新币种的小数位重新校验旧金额。
 */
export function parseMoneyPatch(
  input: Record<string, unknown>,
  options: {
    partial: boolean;
    currentAmount?: unknown;
    currentCurrency?: unknown;
  },
): MoneyPatch {
  const amountProvided = hasOwn(input, 'amount') && input.amount !== undefined;
  const currencyProvided = hasOwn(input, 'currency') && input.currency !== undefined;

  if (!amountProvided && !currencyProvided) {
    return options.partial ? {} : { amount: null, currency: null };
  }

  let requestedCurrency: TicketCurrency | null = null;
  if (currencyProvided) {
    requestedCurrency = input.currency === null || input.currency === ''
      ? null
      : parseCurrency(input.currency);
  }

  if (amountProvided) {
    if (input.amount === null || (typeof input.amount === 'string' && !input.amount.trim())) {
      // 即使同时提交了有效币种，空金额也不允许留下孤立币种。
      return { amount: null, currency: null };
    }
    if (currencyProvided && requestedCurrency === null) {
      throw new TicketFieldValidationError('填写金额时必须选择有效币种');
    }
    const fallbackCurrency = storedCurrency(options.currentCurrency) ?? DEFAULT_TICKET_CURRENCY;
    const currency = requestedCurrency ?? fallbackCurrency;
    const amount = parseAmount(input.amount, currency);
    if (amount === null) return { amount: null, currency: null };
    return { amount, currency };
  }

  // 仅更新币种：不允许存在没有金额的币种，也不允许单独清空币种而留下孤立金额。
  if (requestedCurrency === null) {
    throw new TicketFieldValidationError('清空币种时请同时提交金额为 null');
  }

  const previousCurrency = storedCurrency(options.currentCurrency) ?? requestedCurrency;
  const previousAmount = currentAmount(options.currentAmount, previousCurrency);
  if (previousAmount === null) return { amount: null, currency: null };

  // NUMERIC(14,2) 会把 JPY 整数读成 12.00；仅在“只改币种”的数据库当前值
  // 重校验中去掉无意义的小数零。直接提交的 amount 仍按 JPY 零位小数严格检查。
  const amount = parseAmount(previousAmount.replace(/\.0+$/, ''), requestedCurrency);
  return { amount, currency: requestedCurrency };
}

export function isValidIsoDate(value: string): boolean {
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

function validDefinitionTimestamp(value: unknown, fallback: string): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : fallback;
}

/**
 * preferences.ticketFieldDefinitions 的写入边界。最多 50 个定义、30 个启用，
 * 同类型名称去重（含停用），软删除定义保留用于解释历史值。
 */
export function parseFieldDefinitions(value: unknown): TicketFieldDefinition[] {
  if (!Array.isArray(value)) {
    throw new TicketFieldValidationError('ticketFieldDefinitions 必须是数组');
  }
  if (value.length > MAX_FIELD_DEFINITIONS) {
    throw new TicketFieldValidationError(`最多保存 ${MAX_FIELD_DEFINITIONS} 个字段定义`);
  }

  const byId = new Set<string>();
  const namesByType = new Map<TicketFieldType, Set<string>>();
  const result: TicketFieldDefinition[] = [];
  let enabledCount = 0;
  const epoch = new Date(0).toISOString();

  for (const raw of value) {
    if (!isRecord(raw)) throw new TicketFieldValidationError('字段定义必须是对象');
    const { id, name, type } = raw;
    if (typeof id !== 'string' || !FIELD_ID_PATTERN.test(id) || byId.has(id)) {
      throw new TicketFieldValidationError('字段定义 ID 无效或重复');
    }
    if (typeof name !== 'string') {
      throw new TicketFieldValidationError('字段名称必须是文本');
    }
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 30) {
      throw new TicketFieldValidationError('字段名称需为 1 至 30 个字符');
    }
    if (type !== 'text' && type !== 'number' && type !== 'date') {
      throw new TicketFieldValidationError('不支持的自定义字段类型');
    }

    const normalizedName = trimmedName.toLocaleLowerCase();
    const names = namesByType.get(type) || new Set<string>();
    if (names.has(normalizedName)) {
      throw new TicketFieldValidationError('同类型字段中已存在相同名称');
    }

    const deletedAt = validDefinitionTimestamp(raw.deletedAt, '');
    const enabled = raw.enabled === true && !deletedAt;
    if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
      throw new TicketFieldValidationError('字段启用状态无效');
    }
    if (enabled) {
      enabledCount += 1;
      if (enabledCount > MAX_ENABLED_FIELD_DEFINITIONS) {
        throw new TicketFieldValidationError(`最多启用 ${MAX_ENABLED_FIELD_DEFINITIONS} 个字段`);
      }
    }

    const sortOrder = raw.sortOrder === undefined ? result.length : raw.sortOrder;
    if (typeof sortOrder !== 'number' || !Number.isFinite(sortOrder) ||
      sortOrder < 0 || sortOrder > MAX_FIELD_DEFINITIONS * 1000) {
      throw new TicketFieldValidationError('字段排序值无效');
    }

    const createdAt = validDefinitionTimestamp(raw.createdAt, epoch);
    const updatedAt = validDefinitionTimestamp(raw.updatedAt, createdAt);
    result.push({
      id,
      name: trimmedName,
      type,
      enabled,
      sortOrder,
      createdAt,
      updatedAt,
      ...(deletedAt ? { deletedAt } : {}),
    });
    byId.add(id);
    names.add(normalizedName);
    namesByType.set(type, names);
  }

  return result;
}

function definitionMap(preferences: unknown): Map<string, TicketFieldDefinition> {
  const map = new Map<string, TicketFieldDefinition>();
  if (!isRecord(preferences) || !Array.isArray(preferences.ticketFieldDefinitions)) return map;

  for (const raw of preferences.ticketFieldDefinitions.slice(0, MAX_FIELD_DEFINITIONS)) {
    if (!isRecord(raw)) continue;
    const { id, type } = raw;
    if (typeof id !== 'string' || !FIELD_ID_PATTERN.test(id)) continue;
    if (type !== 'text' && type !== 'number' && type !== 'date') continue;
    const epoch = new Date(0).toISOString();
    map.set(id, {
      id,
      name: typeof raw.name === 'string' ? raw.name.slice(0, 30) : id,
      type,
      enabled: raw.enabled === true,
      sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : 0,
      createdAt: validDefinitionTimestamp(raw.createdAt, epoch),
      updatedAt: validDefinitionTimestamp(raw.updatedAt, epoch),
      ...(typeof raw.deletedAt === 'string' ? { deletedAt: raw.deletedAt } : {}),
    });
  }
  return map;
}

/**
 * 严格校验 customFields。服务端没有定义时，未知 ID 一律按有界文本处理；
 * preferences 中存在 number/date 定义时增加对应校验，但不要求定义必须存在。
 */
export function parseCustomFields(
  value: unknown,
  preferences?: unknown,
): TicketCustomFieldValues {
  if (!isRecord(value)) {
    throw new TicketFieldValidationError('customFields 必须是普通对象');
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TicketFieldValidationError('customFields 不接受类实例或嵌套对象');
  }

  const keys = Object.keys(value);
  if (keys.length > MAX_CUSTOM_FIELDS) {
    throw new TicketFieldValidationError(`customFields 最多包含 ${MAX_CUSTOM_FIELDS} 个字段`);
  }

  const definitions = definitionMap(preferences);
  const result: TicketCustomFieldValues = {};
  for (const key of keys) {
    validateCustomFieldEntry(key, value[key], definitions.get(key));
    result[key] = value[key] as string;
  }
  return result;
}

function validateCustomFieldEntry(
  key: string,
  fieldValue: unknown,
  definition: TicketFieldDefinition | undefined,
): void {
  if (!FIELD_ID_PATTERN.test(key)) {
    throw new TicketFieldValidationError(`自定义字段 key 无效: ${key.slice(0, 20)}`);
  }
  if (typeof fieldValue !== 'string' || fieldValue.length < 1 || fieldValue.length > MAX_CUSTOM_VALUE_LENGTH) {
    throw new TicketFieldValidationError(`自定义字段值需为 1 至 ${MAX_CUSTOM_VALUE_LENGTH} 个字符`);
  }
  if (definition?.type === 'number') {
    normalizeDecimal(fieldValue, 2, '数字字段');
  } else if (definition?.type === 'date' && !isValidIsoDate(fieldValue)) {
    throw new TicketFieldValidationError('日期字段需为有效的 YYYY-MM-DD 日期');
  }
}

function isActiveDefinition(definition: TicketFieldDefinition | undefined): boolean {
  return Boolean(definition?.enabled) && !definition?.deletedAt;
}

/**
 * 更新时的 customFields 合并边界。
 *
 * 启用字段以本次提交为准（可清空）；停用、软删除或定义缺失的字段只允许
 * 原样回传已有值，且未提交时自动保留，避免整列覆盖丢历史数据。
 */
export function parseCustomFieldsForUpdate(
  value: unknown,
  preferences: unknown,
  existingValues: TicketCustomFieldValues,
): TicketCustomFieldValues {
  if (!isRecord(value)) {
    throw new TicketFieldValidationError('customFields 必须是普通对象');
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TicketFieldValidationError('customFields 不接受类实例或嵌套对象');
  }

  const keys = Object.keys(value);
  if (keys.length > MAX_CUSTOM_FIELDS) {
    throw new TicketFieldValidationError(`customFields 最多包含 ${MAX_CUSTOM_FIELDS} 个字段`);
  }

  const definitions = definitionMap(preferences);
  const result: TicketCustomFieldValues = {};
  for (const key of keys) {
    const fieldValue = value[key];
    const definition = definitions.get(key);
    if (!FIELD_ID_PATTERN.test(key)) {
      throw new TicketFieldValidationError(`自定义字段 key 无效: ${key.slice(0, 20)}`);
    }
    // 空字符串表示清空启用字段，与客户端本地语义一致。
    if (fieldValue === '' && isActiveDefinition(definition)) continue;
    validateCustomFieldEntry(key, fieldValue, definition);
    if (!isActiveDefinition(definition) && existingValues[key] !== fieldValue) {
      throw new TicketFieldValidationError(
        definition ? '该字段已停用或删除，不能提交新值' : '自定义字段不存在',
      );
    }
    result[key] = fieldValue as string;
  }

  // 保留未提交的历史值：定义缺失、停用或已软删除。
  for (const [key, existingValue] of Object.entries(existingValues)) {
    if (hasOwn(result, key)) continue;
    if (Object.keys(result).length >= MAX_CUSTOM_FIELDS) break;
    const definition = definitions.get(key);
    if (!isActiveDefinition(definition)) result[key] = existingValue;
  }
  return result;
}

/** 数据库旧行/损坏 JSON 的读取边界：丢弃坏值，但不让单条坏数据拖垮列表。 */
export function mapStoredCustomFields(value: unknown): TicketCustomFieldValues {
  if (!isRecord(value)) return {};
  const result: TicketCustomFieldValues = {};
  for (const key of Object.keys(value).slice(0, MAX_CUSTOM_FIELDS)) {
    const fieldValue = value[key];
    if (!FIELD_ID_PATTERN.test(key)) continue;
    if (typeof fieldValue !== 'string') continue;
    if (fieldValue.length < 1 || fieldValue.length > MAX_CUSTOM_VALUE_LENGTH) continue;
    result[key] = fieldValue;
  }
  return result;
}

export interface StoredMoney {
  amount: string | null;
  currency: TicketCurrency | null;
}

/** NUMERIC 在 pg 中通常已经是字符串；同时兼容测试/旧客户端返回的 number。 */
export function mapStoredMoney(amountValue: unknown, currencyValue: unknown): StoredMoney {
  if (amountValue === null || amountValue === undefined || amountValue === '') {
    return { amount: null, currency: null };
  }
  if (typeof amountValue !== 'string' && typeof amountValue !== 'number') {
    return { amount: null, currency: null };
  }
  if (typeof amountValue === 'number' && !Number.isFinite(amountValue)) {
    return { amount: null, currency: null };
  }

  const stored = String(amountValue).trim();
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(stored);
  if (!match) return { amount: null, currency: null };

  const rawInteger = match[1] ?? '0';
  const rawFraction = match[2] ?? '';
  const integer = rawInteger.replace(/^0+(?=\d)/, '') || '0';
  if (integer.length > MAX_AMOUNT_INTEGER_DIGITS) {
    return { amount: null, currency: null };
  }

  const currency = storedCurrency(currencyValue) ?? DEFAULT_TICKET_CURRENCY;
  if (currency === 'JPY' && Number(rawFraction || 0) !== 0) {
    return { amount: null, currency: null };
  }
  const fraction = currency === 'JPY' ? '' : `.${rawFraction.padEnd(2, '0')}`;
  return { amount: `${integer}${fraction}`, currency };
}
