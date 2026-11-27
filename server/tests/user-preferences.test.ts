import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const state = {
  preferences: { allowPrivateCloudStorage: true, cloudBackup: true, theme: 'light' } as Record<string, unknown>,
  queries: [] as Array<{ sql: string; params: unknown[] | undefined }>,
  failUpdate: false,
};

const client = {
  async query(sql: string, params?: unknown[]) {
    state.queries.push({ sql, params });
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT preferences FROM users')) {
      return { rows: [{ preferences: state.preferences }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE users SET preferences')) {
      if (state.failUpdate) throw new Error('update failed');
      state.preferences = JSON.parse(String(params?.[1]));
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  },
  release() {},
};

mock.module('../src/storage/database/postgres-client.js', {
  namedExports: {
    getPool: () => ({ connect: async () => client }),
  },
});

const { mergeUserPreferences } = await import('../src/services/user-preferences.js');

test('preference merge locks the user row and preserves unrelated fields', async () => {
  state.preferences = { allowPrivateCloudStorage: true, cloudBackup: true, theme: 'light' };
  state.queries.length = 0;
  const merged = await mergeUserPreferences('user-a', { allowPrivateCloudStorage: false });
  assert.deepEqual(merged, { allowPrivateCloudStorage: false, cloudBackup: true, theme: 'light' });
  assert.equal(state.queries[0].sql, 'BEGIN');
  assert.match(state.queries[1].sql, /FOR UPDATE/);
  assert.deepEqual(state.queries[1].params, ['user-a']);
  assert.match(state.queries[2].sql, /UPDATE users SET preferences = \$2::jsonb/);
  assert.equal(state.queries[3].sql, 'COMMIT');
});

test('preference merge rolls back when the update fails', async () => {
  state.preferences = { allowPrivateCloudStorage: true };
  state.queries.length = 0;
  state.failUpdate = true;
  await assert.rejects(mergeUserPreferences('user-a', { allowPrivateCloudStorage: false }), /update failed/);
  assert.equal(state.queries.at(-1)?.sql, 'ROLLBACK');
  state.failUpdate = false;
});
