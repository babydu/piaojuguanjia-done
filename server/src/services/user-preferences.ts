import { getPool } from '../storage/database/postgres-client.js';

export type UserPreferences = Record<string, unknown>;

function isRecord(value: unknown): value is UserPreferences {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 在用户行锁内合并偏好，避免并发请求用旧快照覆盖刚撤销的授权。
 */
export async function mergeUserPreferences(
  userId: string,
  patch: UserPreferences,
): Promise<UserPreferences> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'SELECT preferences FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (result.rowCount === 0) {
      throw new Error('用户不存在');
    }

    const stored = result.rows[0]?.preferences;
    const current = isRecord(stored) ? stored : {};
    const next = { ...current, ...patch };
    await client.query(
      'UPDATE users SET preferences = $2::jsonb WHERE id = $1',
      [userId, JSON.stringify(next)],
    );
    await client.query('COMMIT');
    return next;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
