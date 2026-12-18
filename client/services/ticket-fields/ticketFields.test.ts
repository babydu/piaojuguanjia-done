import {
  CREDIT_CURRENCY,
  MAX_FIELD_DEFINITIONS,
  canEnableField,
  formatTicketAmount,
  getActiveFieldDefinitions,
  getDisplayTicketFields,
  mergeCustomValuesForUpdate,
  normalizeAmountInput,
  normalizeMoneyInput,
  sanitizeCustomFieldValues,
  sanitizeFieldDefinitions,
  validateCustomFieldValues,
  validateFieldDefinitionInput,
  type TicketFieldDefinition,
} from './ticketFields';

const now = '2026-12-16T00:00:00.000Z';

function definition(overrides: Partial<TicketFieldDefinition> = {}): TicketFieldDefinition {
  return {
    id: 'field-1',
    name: '商户',
    type: 'text',
    enabled: true,
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('ticket amount', () => {
  it.each([
    ['0', CREDIT_CURRENCY, '0.00'],
    ['12.3', CREDIT_CURRENCY, '12.30'],
    ['.5', 'USD', '0.50'],
    [' 88.00 ', 'HKD', '88.00'],
    ['123456789012', CREDIT_CURRENCY, '123456789012.00'],
  ])('normalizes valid amount %s', (input, currency, expected) => {
    expect(normalizeAmountInput(input, currency)).toBe(expected);
  });

  it('returns undefined for empty amount instead of zero', () => {
    expect(normalizeAmountInput('', 'CNY')).toBeUndefined();
    expect(normalizeAmountInput('   ', 'CNY')).toBeUndefined();
    expect(normalizeMoneyInput(null, 'CNY')).toEqual({ amount: undefined, currency: undefined });
  });

  it.each([
    ['-1', 'CNY'],
    ['abc', 'CNY'],
    ['1.234', 'CNY'],
    ['1.5', 'JPY'],
    ['1234567890123', 'CNY'],
    ['1e3', 'CNY'],
    [Number.POSITIVE_INFINITY, 'CNY'],
  ])('rejects invalid amount %s / %s', (input, currency) => {
    expect(() => normalizeAmountInput(input, currency)).toThrow();
  });

  it('uses zero decimal places for JPY and keeps currency in display', () => {
    expect(normalizeMoneyInput('1200', 'JPY')).toEqual({ amount: '1200', currency: 'JPY' });
    expect(formatTicketAmount('12.30', 'CNY')).toContain('12.30');
    expect(formatTicketAmount('1200', 'JPY')).toContain('JPY');
    expect(formatTicketAmount('bad', 'CNY')).toBe('');
  });
});

describe('custom field definitions', () => {
  it('validates names, duplicates by type and maximum count', () => {
    const fields = [definition()];
    expect(validateFieldDefinitionInput({ name: ' 发票号 ', type: 'text' }, fields).name).toBe('发票号');
    expect(() => validateFieldDefinitionInput({ name: '商户', type: 'text' }, fields)).toThrow(/相同名称/);
    expect(validateFieldDefinitionInput({ name: '商户', type: 'number' }, fields).name).toBe('商户');
    expect(() => validateFieldDefinitionInput({ name: ' ', type: 'text' }, [])).toThrow();
    expect(() => validateFieldDefinitionInput({ name: 'a'.repeat(31), type: 'text' }, [])).toThrow();
    const many = Array.from({ length: MAX_FIELD_DEFINITIONS }, (_, index) => definition({ id: `f${index}`, name: `字段${index}` }));
    expect(() => validateFieldDefinitionInput({ name: '额外', type: 'text' }, many)).toThrow(/最多/);
  });

  it('sorts active fields and enforces enabled limit', () => {
    const fields = [
      definition({ id: 'b', name: 'B', sortOrder: 2 }),
      definition({ id: 'a', name: 'A', sortOrder: 1 }),
      definition({ id: 'off', name: 'Off', enabled: false }),
    ];
    expect(getActiveFieldDefinitions(fields).map(field => field.id)).toEqual(['a', 'b']);
    const thirty = Array.from({ length: 30 }, (_, index) => definition({ id: `f${index}`, name: `F${index}` }));
    expect(canEnableField([...thirty, definition({ id: 'last', enabled: false })], 'last')).toBe(false);
  });

  it('sanitizes malformed, duplicate and deleted definitions', () => {
    const result = sanitizeFieldDefinitions([
      definition(),
      definition({ name: '商户' }),
      definition({ id: 'bad id', name: 'Bad' }),
      { ...definition({ id: 'deleted', name: 'Deleted' }), deletedAt: now, enabled: true },
      null,
    ]);
    expect(result).toHaveLength(2);
    expect(result.find(field => field.id === 'deleted')?.enabled).toBe(false);
    expect(sanitizeFieldDefinitions(undefined)).toEqual([]);
  });
});

describe('custom field values', () => {
  const fields = [
    definition(),
    definition({ id: 'amount-field', name: '数量', type: 'number' }),
    definition({ id: 'date-field', name: '开票日', type: 'date' }),
  ];

  it('validates text, number and date values', () => {
    expect(validateCustomFieldValues({
      'field-1': ' 发票 ',
      'amount-field': '2.5',
      'date-field': '2026-02-28',
    }, fields)).toEqual({
      'field-1': '发票',
      'amount-field': '2.50',
      'date-field': '2026-02-28',
    });
    expect(() => validateCustomFieldValues({ 'date-field': '2026-02-30' }, fields)).toThrow(/日期/);
    expect(() => validateCustomFieldValues({ 'amount-field': '-1' }, fields)).toThrow();
    expect(() => validateCustomFieldValues({ 'field-1': 'a'.repeat(501) }, fields)).toThrow();
    expect(() => validateCustomFieldValues({ 'bad id': 'x' }, fields)).toThrow();
    expect(() => validateCustomFieldValues({ 'unknown-field': 'x' }, fields)).toThrow(/不存在/);
    expect(() => validateCustomFieldValues([], fields)).toThrow();
  });

  it('ignores new input for disabled fields while update merge keeps history', () => {
    const disabled = definition({ id: 'off', name: '停用', enabled: false });
    expect(validateCustomFieldValues({ off: '新值' }, [disabled])).toEqual({});
    expect(mergeCustomValuesForUpdate(
      { off: '试图覆盖' },
      [disabled],
      { off: '历史值', other: '保留' },
    )).toEqual({ off: '历史值', other: '保留' });
  });

  it('keeps values whose definition is missing instead of dropping them', () => {
    const active = definition({ id: 'field-1', name: '编号' });
    expect(mergeCustomValuesForUpdate(
      { 'field-1': 'A-2' },
      [active],
      { 'field-1': 'A-1', 'deleted-definition': '旧值' },
    )).toEqual({ 'field-1': 'A-2', 'deleted-definition': '旧值' });
    // 省略字段即清空启用字段，但未知 ID 的历史值仍保留。
    expect(mergeCustomValuesForUpdate({}, [active], { 'field-1': 'A-1', ghost: '旧值' }))
      .toEqual({ ghost: '旧值' });
  });

  it('drops only malformed values during legacy restore and preserves unknown history', () => {
    const restored = sanitizeCustomFieldValues({
      'field-1': '保留',
      'date-field': 'not-a-date',
      'missing-field': '历史值',
      'bad id': '丢弃',
    }, fields);
    expect(restored).toEqual({ 'field-1': '保留', 'missing-field': '历史值' });
  });

  it('shows deleted definitions as generic historical fields without exposing IDs', () => {
    const display = getDisplayTicketFields({ gone: '旧值' }, []);
    expect(display).toHaveLength(1);
    expect(display[0].name).toBe('历史字段');
    expect(display[0].historical).toBe(true);
    expect(display[0].name).not.toContain('gone');
    expect(display[0].value).toBe('旧值');
  });
});
