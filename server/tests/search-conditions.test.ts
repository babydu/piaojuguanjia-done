import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCustomFieldMatch, buildKeywordCondition } from '../src/tickets/search-conditions.js';

const preferences = {
  ticketFieldDefinitions: [
    { id: 'merchant', name: '商户' },
    { id: 'merchant_phone', name: '商户电话' },
    { id: 'invoice', name: '发票' },
    { id: 42, name: '畸形' },
    null,
  ],
};

test('each matched field key gets its own parameter placeholder', () => {
  const match = buildCustomFieldMatch('商户', preferences, 4);
  assert.deepEqual(match.params, ['merchant', 'merchant_phone']);
  assert.equal(match.sql, 't.custom_fields ? $4 OR t.custom_fields ? $5');
});

test('single match starts at the requested parameter index', () => {
  assert.deepEqual(buildCustomFieldMatch('发票', preferences, 2), {
    sql: 't.custom_fields ? $2',
    params: ['invoice'],
  });
});

test('missing keyword, malformed definitions and absent preferences yield no condition', () => {
  assert.deepEqual(buildCustomFieldMatch('不存在', preferences, 3), { sql: '', params: [] });
  assert.deepEqual(buildCustomFieldMatch('商户', {}, 3), { sql: '', params: [] });
  assert.deepEqual(buildCustomFieldMatch('商户', { ticketFieldDefinitions: 'bad' }, 3), { sql: '', params: [] });
});

test('duplicate definitions are deduplicated', () => {
  const duplicated = {
    ticketFieldDefinitions: [
      { id: 'merchant', name: '商户' },
      { id: 'merchant', name: '商户（重复）' },
    ],
  };
  assert.deepEqual(buildCustomFieldMatch('商户', duplicated, 1).params, ['merchant']);
});

test('keyword condition keeps every placeholder backed by a parameter', () => {
  const condition = buildKeywordCondition('商户', preferences, 2);
  assert.equal(condition.params.length, 3);
  const placeholders = [...condition.sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  assert.equal(Math.max(...placeholders), 4);
  assert.ok(condition.sql.includes('t.custom_fields ? $3 OR t.custom_fields ? $4'));
  assert.equal(condition.params[0], '%商户%');
  assert.deepEqual(condition.params.slice(1), ['merchant', 'merchant_phone']);
});

test('keyword without a field-name hit only binds the keyword parameter', () => {
  const condition = buildKeywordCondition('abc', preferences, 2);
  assert.deepEqual(condition.params, ['%abc%']);
  const placeholders = [...condition.sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  assert.deepEqual([...new Set(placeholders)], [2]);
});

test('LIKE wildcards in keywords are escaped', () => {
  assert.deepEqual(buildKeywordCondition('50%_off', {}, 2).params, ['%50\\%\\_off%']);
});
