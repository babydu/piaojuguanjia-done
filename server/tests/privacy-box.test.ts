import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { after, before, mock, test } from 'node:test';
import { generateToken } from '../src/middleware/auth.js';
import { issuePrivacyAccessToken } from '../src/services/privacy-access.js';

const state = {
  allowPrivateCloudStorage: true,
  cloudBackup: true,
  recycledIds: new Set<string>(),
  detailRecycled: false,
  rawQueries: [] as string[],
};

const visibleTicket = {
  id: 'visible-private', title: 'visible', summary: null, ocr_text: null,
  collection_id: null, location: null, ticket_date: null, expiry_date: null,
  notes: null, is_private: true, device_id: 'device-a', is_cloud_synced: true,
  created_at: new Date().toISOString(),
};
const recycledTicket = { ...visibleTicket, id: 'recycled-private', title: 'recycled' };

function queryBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  const builder = {
    select() { return builder; },
    eq(column: string, value: unknown) { filters[column] = value; return builder; },
    order() { return builder; },
    single() {
      if (table === 'users') {
        return Promise.resolve({ data: { preferences: { allowPrivateCloudStorage: state.allowPrivateCloudStorage, cloudBackup: state.cloudBackup } }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
      const value = table === 'tickets'
        ? { data: [visibleTicket, recycledTicket], error: null }
        : { data: [], error: null };
      return Promise.resolve(value).then(resolve, reject);
    },
  };
  return builder;
}

const client = {
  from(table: string) { return queryBuilder(table); },
  async raw(sql: string, params: unknown[] = []) {
    state.rawQueries.push(sql);
    if (sql.includes('FROM tickets t')) {
      const excludesRecycleBin = sql.includes('NOT EXISTS') && sql.includes('recycle_bin');
      return { rows: excludesRecycleBin && state.detailRecycled ? [] : [visibleTicket], rowCount: 1 };
    }
    if (sql.includes('FROM recycle_bin rb')) {
      const rows = params[2] === true ? [{ id: 'rb-private', ticket_id: 'visible-private', deleted_at: new Date(), ticket_title: 'private', is_private: true }] : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.includes('FROM recycle_bin')) {
      return { rows: [...state.recycledIds].map((ticket_id) => ({ ticket_id })), rowCount: state.recycledIds.size };
    }
    return { rows: [], rowCount: 0 };
  },
};

mock.module('../src/storage/database/supabase-client.js', { namedExports: { getSupabaseClient: () => client } });
mock.module('../src/storage/database/postgres-client.js', { namedExports: { getPool: () => { throw new Error('Unexpected database pool access'); } } });
mock.module('../src/storage/global-storage.js', { namedExports: { globalStorage: { generatePresignedUrl: async ({ key }: { key: string }) => `https://example.test/${key}` } } });
mock.module('../src/storage/storage-key.js', { namedExports: { getConfiguredStorageKey: (value: unknown) => typeof value === 'string' ? value : null } });
mock.module('../src/storage/object-lifecycle.js', { namedExports: {
  recordUploadedObject: async () => undefined,
  refreshUserStorageUsage: async () => undefined,
  linkTicketStorageObjects: async () => undefined,
  StorageQuotaExceededError: class StorageQuotaExceededError extends Error {},
} });
mock.module('../src/middleware/rate-limit.js', { namedExports: { uploadLimiter: (_req: unknown, _res: unknown, next: () => void) => next() } });

const { default: ticketsRouter } = await import('../src/routes/tickets.js');
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;
const token = generateToken('user-a');
const privacyToken = issuePrivacyAccessToken('user-a');

before(async () => {
  const app = express();
  app.use('/tickets', ticketsRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  mock.restoreAll();
});

test('ticket list never trusts a client-supplied deviceId for private tickets', async () => {
  state.allowPrivateCloudStorage = false;
  state.rawQueries.length = 0;
  const response = await fetch(`${baseUrl}/tickets?deviceId=device-a`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.ok(state.rawQueries.some((sql) => sql.includes('t.is_private = false')));
  assert.ok(state.rawQueries.every((sql) => !sql.includes('device_id =')));
});

test('list and search hide private tickets without a privacy access token', async () => {
  state.allowPrivateCloudStorage = true;
  for (const route of ['/tickets', '/tickets/search?keyword=private']) {
    state.rawQueries.length = 0;
    const response = await fetch(`${baseUrl}${route}`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    assert.ok(state.rawQueries.some((sql) => sql.includes('t.is_private = false')), route);

    state.rawQueries.length = 0;
    const invalidTokenResponse = await fetch(`${baseUrl}${route}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Privacy-Token': token },
    });
    assert.equal(invalidTokenResponse.status, 200);
    assert.ok(state.rawQueries.some((sql) => sql.includes('t.is_private = false')), `${route} invalid token`);
  }
});

test('list and search include private tickets after a valid privacy unlock', async () => {
  state.allowPrivateCloudStorage = true;
  for (const route of ['/tickets', '/tickets/search?keyword=private']) {
    state.rawQueries.length = 0;
    const response = await fetch(`${baseUrl}${route}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-Privacy-Token': privacyToken },
    });
    assert.equal(response.status, 200);
    assert.ok(state.rawQueries.every((sql) => !sql.includes('t.is_private = false')), route);
  }
});

test('trash hides private tickets without explicit authorization', async () => {
  state.allowPrivateCloudStorage = false;
  state.rawQueries.length = 0;
  const response = await fetch(`${baseUrl}/tickets/deleted`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as any).tickets, []);
  assert.ok(state.rawQueries.some((sql) => sql.includes('t.is_private = false OR $3::boolean = true')));
});

test('trash requires privacy unlock even when private cloud storage is authorized', async () => {
  state.allowPrivateCloudStorage = true;
  state.rawQueries.length = 0;
  const lockedResponse = await fetch(`${baseUrl}/tickets/deleted`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(lockedResponse.status, 200);
  assert.deepEqual((await lockedResponse.json() as any).tickets, []);
  assert.ok(state.rawQueries.some((sql) => sql.includes('t.is_private = false OR $3::boolean = true')));

  const unlockedResponse = await fetch(`${baseUrl}/tickets/deleted`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Privacy-Token': privacyToken },
  });
  assert.equal(unlockedResponse.status, 200);
  assert.equal((await unlockedResponse.json() as any).tickets.length, 1);
});

test('privacy-box rejects a valid login token without privacy unlock', async () => {
  state.allowPrivateCloudStorage = true;
  const response = await fetch(`${baseUrl}/tickets/privacy-box`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json() as any;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'PRIVACY_ACCESS_REQUIRED');
});

test('privacy-box excludes recycled tickets and states that cloud storage is not E2EE', async () => {
  state.allowPrivateCloudStorage = true;
  state.recycledIds = new Set(['recycled-private']);
  const response = await fetch(`${baseUrl}/tickets/privacy-box`, { headers: { Authorization: `Bearer ${token}`, 'X-Privacy-Token': privacyToken } });
  const body = await response.json() as any;
  assert.equal(response.status, 200);
  assert.deepEqual(body.tickets.map((ticket: { id: string }) => ticket.id), ['visible-private']);
  assert.equal(body.privacy.e2ee, false);
  assert.equal(body.privacy.storage, 'server-managed');
});

test('privacy-box requires explicit private cloud storage authorization', async () => {
  state.allowPrivateCloudStorage = false;
  const response = await fetch(`${baseUrl}/tickets/privacy-box`, { headers: { Authorization: `Bearer ${token}`, 'X-Privacy-Token': privacyToken } });
  const body = await response.json() as any;
  assert.equal(response.status, 403);
  assert.equal(body.code, 'PRIVATE_CLOUD_STORAGE_DISABLED');
  assert.equal(body.e2ee, false);
});

test('GET /:id excludes recycled tickets', async () => {
  state.allowPrivateCloudStorage = true;
  state.detailRecycled = true;
  const response = await fetch(`${baseUrl}/tickets/recycled-private`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 404);
  assert.ok(state.rawQueries.some((sql) => sql.includes('NOT EXISTS') && sql.includes('recycle_bin')));
});
