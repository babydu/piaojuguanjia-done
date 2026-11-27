import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import pg from 'pg';

const connectionString = process.env.POSTGRES_TEST_URL;
const userA = 'task13-user-a';
const userB = 'task13-user-b';

let deleteHook: (key: string) => Promise<void> = async () => undefined;
const deletedKeys: string[] = [];

mock.module('../src/storage/global-storage.js', { namedExports: {
  globalStorage: {
    deleteFile: async ({ fileKey }: { fileKey: string }) => {
      deletedKeys.push(fileKey);
      await deleteHook(fileKey);
      return true;
    },
  },
} });

test('PostgreSQL tenant constraints, quota, cleanup, and outbox concurrency', {
  skip: !connectionString && 'POSTGRES_TEST_URL is not configured',
}, async (t) => {
  const pool = new pg.Pool({ connectionString });
  mock.module('../src/storage/database/postgres-client.js', { namedExports: { getPool: () => pool } });
  const lifecycle = await import('../src/storage/object-lifecycle.js');
  const { runDatabaseCleanup } = await import('../src/services/cleanup.js');

  try {
    await pool.query('DELETE FROM users WHERE id = ANY($1::text[])', [[userA, userB]]);
    await pool.query(
      `INSERT INTO users (id, phone, storage_limit) VALUES ($1, '13800000001', 100), ($2, '13800000002', 100)`,
      [userA, userB],
    );

    await t.test('migration 007 enforces tenant consistency', async () => {
      const migration = await pool.query(
        "SELECT 1 FROM schema_migrations WHERE version = '007_enforce_tenant_consistency'",
      );
      assert.equal(migration.rowCount, 1);
      await pool.query("INSERT INTO tickets (id, user_id, title) VALUES ('task13-ticket-a', $1, 'a')", [userA]);
      await assert.rejects(pool.query(
        "INSERT INTO images (ticket_id, user_id, url) VALUES ('task13-ticket-a', $1, 'cross-tenant')",
        [userB],
      ));
      await pool.query("INSERT INTO collections (id, user_id, name) VALUES ('task13-collection-a', $1, 'a')", [userA]);
      await assert.rejects(pool.query(
        "INSERT INTO tickets (id, user_id, collection_id, title) VALUES ('task13-cross-collection', $1, 'task13-collection-a', 'bad')",
        [userB],
      ));
    });

    await t.test('quota checks serialize concurrent uploads', async () => {
      const results = await Promise.allSettled([
        lifecycle.recordUploadedObject(pool, userA, 'task13/quota-a', 60, 'image/jpeg'),
        lifecycle.recordUploadedObject(pool, userA, 'task13/quota-b', 60, 'image/jpeg'),
      ]);
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      const rejected = results.find((result) => result.status === 'rejected');
      assert.ok(rejected && rejected.status === 'rejected');
      assert.ok(rejected.reason instanceof lifecycle.StorageQuotaExceededError);
      const { rows } = await pool.query('SELECT COALESCE(SUM(byte_size), 0)::int AS total FROM storage_objects WHERE user_id = $1', [userA]);
      assert.equal(rows[0].total, 60);
    });

    await t.test('storage links carry the tenant and reject cross-tenant objects', async () => {
      await lifecycle.recordUploadedObject(pool, userA, 'task13/linked', 10, 'image/jpeg');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await lifecycle.linkTicketStorageObjects(client, 'task13-ticket-a', userA, ['task13/linked']);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      const linked = await pool.query('SELECT user_id FROM ticket_storage_objects WHERE ticket_id = $1', ['task13-ticket-a']);
      assert.equal(linked.rows[0].user_id, userA);
      await pool.query("INSERT INTO tickets (id, user_id, title) VALUES ('task13-ticket-b', $1, 'b')", [userB]);
      const crossTenantClient = await pool.connect();
      try {
        await crossTenantClient.query('BEGIN');
        await assert.rejects(lifecycle.linkTicketStorageObjects(crossTenantClient, 'task13-ticket-b', userB, ['task13/linked']));
        await crossTenantClient.query('ROLLBACK');
      } finally {
        crossTenantClient.release();
      }
    });

    await pool.query('DELETE FROM tickets WHERE user_id = ANY($1::text[])', [[userA, userB]]);
    await pool.query('DELETE FROM storage_objects WHERE user_id = $1', [userA]);
    await pool.query('DELETE FROM storage_delete_outbox WHERE user_id = $1', [userA]);

    await t.test('concurrent outbox workers claim each object once', async () => {
      for (let index = 0; index < 25; index += 1) {
        await lifecycle.recordUploadedObject(pool, userA, `task13/outbox-${index}`, 1, 'image/jpeg');
        await pool.query("UPDATE storage_objects SET created_at = NOW() - INTERVAL '2 days' WHERE user_id = $1 AND object_key = $2", [userA, `task13/outbox-${index}`]);
      }
      assert.equal(await lifecycle.enqueueUnreferencedStorageDeletes(pool), 25);
      deleteHook = async () => new Promise((resolve) => setTimeout(resolve, 5));
      const results = await Promise.all([
        lifecycle.processStorageDeleteOutbox(pool),
        lifecycle.processStorageDeleteOutbox(pool),
        lifecycle.processStorageDeleteOutbox(pool),
      ]);
      assert.equal(results.reduce((total, result) => total + result.completed, 0), 25);
      assert.equal(results.reduce((total, result) => total + result.failed, 0), 0);
      assert.equal(new Set(deletedKeys).size, 25);
      const { rows } = await pool.query("SELECT COUNT(*)::int AS count FROM storage_delete_outbox WHERE user_id = $1 AND status = 'completed'", [userA]);
      assert.equal(rows[0].count, 25);
    });

    await t.test('expired leases are reclaimed and completed idempotently', async () => {
      await lifecycle.recordUploadedObject(pool, userA, 'task13/expired-lease', 1, 'image/jpeg');
      await pool.query(
        `INSERT INTO storage_delete_outbox (user_id, object_key, status, lease_token, lease_until)
         VALUES ($1, 'task13/expired-lease', 'processing', 'expired-token', NOW() - INTERVAL '1 minute')`,
        [userA],
      );
      const result = await lifecycle.processStorageDeleteOutbox(pool);
      assert.deepEqual(result, { completed: 1, failed: 0 });
      assert.deepEqual(await lifecycle.processStorageDeleteOutbox(pool), { completed: 0, failed: 0 });
      assert.equal(deletedKeys.filter((key) => key === 'task13/expired-lease').length, 1);
    });

    await t.test('a concurrent ticket link cannot bind an object being deleted', async () => {
      await pool.query("INSERT INTO tickets (id, user_id, title) VALUES ('task13-race-ticket', $1, 'race')", [userA]);
      await lifecycle.recordUploadedObject(pool, userA, 'task13/race-object', 1, 'image/jpeg');
      await pool.query("UPDATE storage_objects SET created_at = NOW() - INTERVAL '2 days' WHERE user_id = $1 AND object_key = 'task13/race-object'", [userA]);
      await lifecycle.enqueueUnreferencedStorageDeletes(pool);
      let releaseDelete!: () => void;
      let markDeleteStarted!: () => void;
      const deleteStarted = new Promise<void>((resolve) => { markDeleteStarted = resolve; });
      const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
      deleteHook = async () => { markDeleteStarted(); await deleteGate; };
      const deleting = lifecycle.processStorageDeleteOutbox(pool);
      await deleteStarted;
      let linkSettled = false;
      const client = await pool.connect();
      const linking = (async () => {
        try {
          await client.query('BEGIN');
          await lifecycle.linkTicketStorageObjects(client, 'task13-race-ticket', userA, ['task13/race-object']);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          linkSettled = true;
          client.release();
        }
      })();
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(linkSettled, false, 'link must wait for the object row lock');
      releaseDelete();
      assert.deepEqual(await deleting, { completed: 1, failed: 0 });
      await assert.rejects(linking);
      const { rows } = await pool.query('SELECT 1 FROM ticket_storage_objects WHERE ticket_id = $1', ['task13-race-ticket']);
      assert.equal(rows.length, 0);
      deleteHook = async () => undefined;
    });

    await t.test('cleanup enqueues an object shared by tickets in the same batch', async () => {
      await pool.query("INSERT INTO tickets (id, user_id, title) VALUES ('task13-clean-a', $1, 'a'), ('task13-clean-b', $1, 'b')", [userA]);
      await lifecycle.recordUploadedObject(pool, userA, 'task13/shared-cleanup', 1, 'image/jpeg');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await lifecycle.linkTicketStorageObjects(client, 'task13-clean-a', userA, ['task13/shared-cleanup']);
        await lifecycle.linkTicketStorageObjects(client, 'task13-clean-b', userA, ['task13/shared-cleanup']);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await pool.query(
        `INSERT INTO recycle_bin (ticket_id, user_id, deleted_at)
         SELECT id, user_id, NOW() - INTERVAL '60 days' FROM tickets WHERE id IN ('task13-clean-a', 'task13-clean-b')`,
      );
      const result = await runDatabaseCleanup({ cleanOrphanedImages: false, cleanUnusedTags: false });
      assert.deepEqual(result.errors, []);
      assert.equal(result.expiredTickets, 2);
      const outbox = await pool.query("SELECT status FROM storage_delete_outbox WHERE user_id = $1 AND object_key = 'task13/shared-cleanup'", [userA]);
      assert.equal(outbox.rows[0]?.status, 'pending');
    });
  } finally {
    await pool.query('DELETE FROM users WHERE id = ANY($1::text[])', [[userA, userB]]).catch(() => undefined);
    await pool.end();
    mock.restoreAll();
  }
});
