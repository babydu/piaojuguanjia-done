/**
 * 云端搜索中“按字段定义名称匹配 JSONB 键”的纯条件构造。
 *
 * 独立成模块便于 node:test 直接覆盖占位符偏移，避免多命中字段时参数错位。
 */

export interface CustomFieldMatch {
  /** 可直接拼入 WHERE 的条件片段；无命中时为空字符串。 */
  sql: string;
  /** 与 sql 中占位符一一对应的字段 ID。 */
  params: string[];
}

export function buildCustomFieldMatch(
  keyword: string,
  preferences: Record<string, unknown>,
  paramIndex: number,
): CustomFieldMatch {
  const raw = preferences.ticketFieldDefinitions;
  if (!Array.isArray(raw)) return { sql: '', params: [] };

  const lowered = keyword.toLocaleLowerCase();
  const keys: string[] = [];
  for (const item of raw.slice(0, 50)) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.name !== 'string') continue;
    if (!record.name.toLocaleLowerCase().includes(lowered)) continue;
    if (!keys.includes(record.id)) keys.push(record.id);
  }

  return {
    sql: keys.map((_, index) => `t.custom_fields ? $${paramIndex + index}`).join(' OR '),
    params: keys,
  };
}

export interface SqlCondition {
  sql: string;
  params: string[];
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[%_]/g, '\\$&');
}

/**
 * 关键词搜索的完整条件片段。
 *
 * 关键词占用 `paramIndex`，命中字段的 JSONB 键从 `paramIndex + 1` 开始，
 * 保证 SQL 占位符与返回的 params 一一对应。
 */
export function buildKeywordCondition(
  keyword: string,
  preferences: Record<string, unknown>,
  paramIndex: number,
): SqlCondition {
  const fieldMatch = buildCustomFieldMatch(keyword, preferences, paramIndex + 1);
  const fieldCondition = fieldMatch.sql ? ` OR ${fieldMatch.sql}` : '';
  return {
    sql: `(
        t.title ILIKE $${paramIndex}
        OR t.ocr_text ILIKE $${paramIndex}
        OR t.location ILIKE $${paramIndex}
        OR t.notes ILIKE $${paramIndex}
        OR t.amount::text ILIKE $${paramIndex}
        OR t.currency ILIKE $${paramIndex}
        OR t.custom_fields::text ILIKE $${paramIndex}${fieldCondition}
      )`,
    params: [`%${escapeLikePattern(keyword)}%`, ...fieldMatch.params],
  };
}
