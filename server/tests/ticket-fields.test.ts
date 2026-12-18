import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  mapStoredCustomFields,
  mapStoredMoney,
  parseAmount,
  parseCustomFields,
  parseCustomFieldsForUpdate,
  parseFieldDefinitions,
  parseMoneyPatch,
  TicketFieldValidationError,
} from '../src/services/ticket-fields.js';
import { mapTicketBase } from '../src/tickets/serialization.js';
import {
  validateCreateTicketInput,
  validateUpdateTicketInput,
} from '../src/tickets/validation.js';

function rejectsFieldError(fn: () => unknown, pattern?: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof TicketFieldValidationError);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

const validCreateBody = {
  title: '测试票据',
  imageKeys: ['tickets/user-a/photo.jpg'],
};

test('amount accepts nonnegative decimal strings and canonicalizes scale', () => {
  assert.equal(parseAmount('0', 'CNY'), '0.00');
  assert.equal(parseAmount('12.5', 'USD'), '12.50');
  assert.equal(parseAmount('0001.20', 'EUR'), '1.20');
  assert.equal(parseAmount('.5', 'HKD'), '0.50');
  assert.equal(parseAmount('999999999999.99', 'TWD'), '999999999999.99');
  assert.equal(parseAmount('12', 'JPY'), '12');
  assert.equal(parseAmount('   ', 'CNY'), null);
  assert.equal(parseAmount(null, 'CNY'), null);
});

test('amount rejects signs, exponents, non-strings, overflow and currency precision', () => {
  for (const value of [-1, 0, 12.5, true, {}, [], '1e3', '-1', '+1', 'NaN', 'Infinity', '1,000', '12.345', '9999999999999']) {
    rejectsFieldError(() => parseAmount(value, 'CNY'));
  }
  rejectsFieldError(() => parseAmount('12.34', 'JPY'), /小数/);
  rejectsFieldError(() => parseAmount('1.234', 'USD'), /小数/);
  rejectsFieldError(() => parseAmount('999999999999.99', 'JPY'), /格式|整数|小数/);
  rejectsFieldError(() => parseAmount('9999999999999', 'JPY'), /整数/);
});

test('money patch clears both columns and handles currency-only updates safely', () => {
  assert.deepEqual(parseMoneyPatch({}, { partial: false }), { amount: null, currency: null });
  assert.deepEqual(parseMoneyPatch({ amount: '12.3' }, { partial: false }), {
    amount: '12.30', currency: 'CNY',
  });
  assert.deepEqual(parseMoneyPatch({ amount: null, currency: 'USD' }, { partial: true }), {
    amount: null, currency: null,
  });
  assert.deepEqual(parseMoneyPatch({ amount: '' }, { partial: true }), {
    amount: null, currency: null,
  });
  assert.deepEqual(parseMoneyPatch({}, { partial: true }), {});
  assert.deepEqual(parseMoneyPatch(
    { currency: 'JPY' },
    { partial: true, currentAmount: '12.00', currentCurrency: 'CNY' },
  ), { amount: '12', currency: 'JPY' });
  rejectsFieldError(() => parseMoneyPatch(
    { currency: 'JPY' },
    { partial: true, currentAmount: '12.34', currentCurrency: 'CNY' },
  ));
  rejectsFieldError(() => parseMoneyPatch({ amount: '1', currency: 'XXX' }, { partial: true }), /币种/);
  rejectsFieldError(() => parseMoneyPatch(
    { currency: null },
    { partial: true, currentAmount: '12.00', currentCurrency: 'CNY' },
  ), /金额/);
});

test('customFields accepts bounded flat string records and definition-aware number/date values', () => {
  assert.deepEqual(parseCustomFields({}), {});
  assert.deepEqual(parseCustomFields({ field_1: '发票', 'A-b': '2' }), {
    field_1: '发票', 'A-b': '2',
  });
  const fiftyKeys = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`f${index}`, 'v']));
  assert.equal(Object.keys(parseCustomFields(fiftyKeys)).length, 50);

  const preferences = {
    ticketFieldDefinitions: [
      { id: 'amount_field', name: '金额', type: 'number', enabled: true, sortOrder: 0 },
      { id: 'date_field', name: '日期', type: 'date', enabled: true, sortOrder: 1 },
    ],
  };
  assert.deepEqual(parseCustomFields({ amount_field: '12.30', date_field: '2026-02-28' }, preferences), {
    amount_field: '12.30', date_field: '2026-02-28',
  });
  rejectsFieldError(() => parseCustomFields({ amount_field: 'abc' }, preferences));
  rejectsFieldError(() => parseCustomFields({ date_field: '2026-02-30' }, preferences));
});

test('customFields rejects non-plain objects, nesting, bad keys and value limits', () => {
  rejectsFieldError(() => parseCustomFields(null));
  rejectsFieldError(() => parseCustomFields([]));
  rejectsFieldError(() => parseCustomFields('value'));
  rejectsFieldError(() => parseCustomFields({ nested: { value: 'x' } }));
  rejectsFieldError(() => parseCustomFields({ number: 1 }));
  rejectsFieldError(() => parseCustomFields({ empty: '' }));
  rejectsFieldError(() => parseCustomFields({ long: 'x'.repeat(501) }));
  rejectsFieldError(() => parseCustomFields({ '_bad': 'x' }));
  rejectsFieldError(() => parseCustomFields({ 'bad.key': 'x' }));
  rejectsFieldError(() => parseCustomFields({ [`${'a'.repeat(101)}`]: 'x' }));
  const fiftyOne = Object.fromEntries(Array.from({ length: 51 }, (_, index) => [`f${index}`, 'v']));
  rejectsFieldError(() => parseCustomFields(fiftyOne), /50/);
});

test('create/update validation integrates new fields and rejects explicit null customFields', () => {
  const create = validateCreateTicketInput({
    ...validCreateBody,
    amount: '0',
    currency: 'CNY',
    customFields: { invoice: 'INV-1' },
  });
  assert.equal(create.money.amount, '0.00');
  assert.equal(create.customFields.invoice, 'INV-1');
  assert.equal(validateCreateTicketInput(validCreateBody).money.amount, null);
  rejectsFieldError(() => validateCreateTicketInput({ ...validCreateBody, amount: '-1' }));
  rejectsFieldError(() => validateCreateTicketInput({ ...validCreateBody, customFields: null }));

  const update = validateUpdateTicketInput({ amount: '10', currency: 'USD' });
  assert.equal(update.money.amount, '10.00');
  assert.equal(update.customFields, undefined);
  const cleared = validateUpdateTicketInput({ amount: null });
  assert.deepEqual(cleared.money, { amount: null, currency: null });
  rejectsFieldError(() => validateUpdateTicketInput({ currency: 'XXX' }));
});

test('update customFields merges history and rejects new values for inactive definitions', () => {
  const preferences = {
    ticketFieldDefinitions: [
      { id: 'active_field', name: '启用', type: 'text', enabled: true, sortOrder: 0 },
      { id: 'off_field', name: '停用', type: 'text', enabled: false, sortOrder: 1 },
      { id: 'gone_field', name: '删除', type: 'text', enabled: true, deletedAt: '2026-01-01T00:00:00.000Z', sortOrder: 2 },
    ],
  };
  const existing = { active_field: '旧值', off_field: '停用值', gone_field: '删除值', missing_field: '未知值' };

  assert.deepEqual(parseCustomFieldsForUpdate({ active_field: '新值' }, preferences, existing), {
    active_field: '新值', off_field: '停用值', gone_field: '删除值', missing_field: '未知值',
  });
  // 历史值原样回传不视为修改；未提交的启用字段仍按清空处理。
  assert.deepEqual(
    parseCustomFieldsForUpdate({ active_field: '旧值', off_field: '停用值', gone_field: '删除值', missing_field: '未知值' }, preferences, existing),
    existing,
  );
  // 省略启用字段即清空，但历史字段不会被连带丢弃。
  assert.deepEqual(parseCustomFieldsForUpdate({}, preferences, existing), {
    off_field: '停用值', gone_field: '删除值', missing_field: '未知值',
  });

  rejectsFieldError(() => parseCustomFieldsForUpdate({ off_field: '试图修改' }, preferences, existing), /停用|删除/);
  rejectsFieldError(() => parseCustomFieldsForUpdate({ gone_field: '试图修改' }, preferences, existing), /停用|删除/);
  rejectsFieldError(() => parseCustomFieldsForUpdate({ missing_field: '试图修改' }, preferences, existing), /不存在/);
  // 空字符串清空启用字段，与客户端本地语义一致。
  assert.deepEqual(parseCustomFieldsForUpdate({ active_field: '' }, preferences, existing), {
    off_field: '停用值', gone_field: '删除值', missing_field: '未知值',
  });

  const update = validateUpdateTicketInput(
    { customFields: { active_field: '云端新值' } },
    { preferences, currentCustomFields: existing },
  );
  assert.deepEqual(update.customFields, {
    active_field: '云端新值', off_field: '停用值', gone_field: '删除值', missing_field: '未知值',
  });
  rejectsFieldError(() => validateUpdateTicketInput(
    { customFields: { off_field: '新值' } },
    { preferences, currentCustomFields: existing },
  ), /停用|删除/);
});

test('transaction-free pre-validation defers customFields to the contextual pass', () => {
  const deferred = validateUpdateTicketInput(
    { customFields: { merchant: '新值' }, isPrivate: true },
    { deferCustomFields: true },
  );
  assert.equal(deferred.customFields, undefined);
  assert.equal(deferred.isPrivate, true);
});

test('stored mapping defaults missing and null old rows without throwing', () => {
  assert.deepEqual(mapStoredMoney(undefined, undefined), { amount: null, currency: null });
  assert.deepEqual(mapStoredMoney(null, 'CNY'), { amount: null, currency: null });
  assert.deepEqual(mapStoredMoney('', 'CNY'), { amount: null, currency: null });
  assert.deepEqual(mapStoredCustomFields(undefined), {});
  assert.deepEqual(mapStoredCustomFields(null), {});
  assert.deepEqual(mapStoredCustomFields([]), {});

  const base = mapTicketBase({
    id: 'old-ticket',
    title: '旧票据',
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(base.amount, null);
  assert.equal(base.currency, null);
  assert.deepEqual(base.customFields, {});
});

test('stored mapping accepts pg strings, numbers and JPY numeric scale from NUMERIC(14,2)', () => {
  assert.deepEqual(mapStoredMoney('12.50', 'CNY'), { amount: '12.50', currency: 'CNY' });
  assert.deepEqual(mapStoredMoney(0, 'CNY'), { amount: '0.00', currency: 'CNY' });
  assert.deepEqual(mapStoredMoney('12.00', 'JPY'), { amount: '12', currency: 'JPY' });
  assert.deepEqual(mapStoredMoney('12.34', 'JPY'), { amount: null, currency: null });
  assert.deepEqual(mapStoredMoney('bad', 'CNY'), { amount: null, currency: null });
  assert.deepEqual(mapStoredMoney('12.00', 'XXX'), { amount: '12.00', currency: 'CNY' });

  const fields = mapStoredCustomFields({
    good: '保留',
    empty: '',
    long: 'x'.repeat(501),
    numeric: 3,
    nested: { value: 'x' },
    'bad.key': 'drop',
  });
  assert.deepEqual(fields, { good: '保留' });
});

test('field definition namespace is bounded and rejects duplicate names/ids and excess enabled fields', () => {
  const definition = {
    id: 'field_1', name: '发票号', type: 'text', enabled: true, sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  };
  assert.deepEqual(parseFieldDefinitions([definition]), [definition]);
  rejectsFieldError(() => parseFieldDefinitions([definition, { ...definition, id: 'field_2' }]), /相同名称/);
  rejectsFieldError(() => parseFieldDefinitions([definition, { ...definition, name: '其他' }]), /重复/);

  const thirtyOne = Array.from({ length: 31 }, (_, index) => ({
    ...definition,
    id: `field_${index}`,
    name: `字段${index}`,
    sortOrder: index,
  }));
  rejectsFieldError(() => parseFieldDefinitions(thirtyOne), /30/);
});

test('init schema and migration expose aligned structured columns without rewriting tickets', () => {
  const initSql = readFileSync(new URL('../../init-db/01-init.sql', import.meta.url), 'utf8');
  const migrationSql = readFileSync(
    new URL('../scripts/migrations/008_add_ticket_structured_fields.sql', import.meta.url),
    'utf8',
  );
  for (const sql of [initSql, migrationSql]) {
    assert.match(sql, /amount\s+NUMERIC\(14,2\)/i);
    assert.match(sql, /currency\s+VARCHAR\(3\)/i);
    assert.match(sql, /custom_fields\s+JSONB\s+NOT NULL\s+DEFAULT\s+'\{\}'/i);
  }
  for (const column of ['amount', 'currency', 'custom_fields']) {
    assert.match(migrationSql, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`, 'i'));
  }
  assert.doesNotMatch(migrationSql, /\bUPDATE\s+tickets\b/i);
});
