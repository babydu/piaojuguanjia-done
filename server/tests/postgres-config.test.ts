import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getPostgresConfig } from '../src/storage/database/postgres-client.js';

test('PostgreSQL production TLS verifies certificates and fails closed without TLS or CA', () => {
  const keys = [
    'NODE_ENV', 'POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_DATABASE',
    'POSTGRES_USER', 'POSTGRES_PASSWORD', 'POSTGRES_SSL',
    'POSTGRES_SSL_REJECT_UNAUTHORIZED', 'POSTGRES_SSL_CA_FILE',
  ] as const;
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const directory = mkdtempSync(join(tmpdir(), 'ticketkeeper-pg-config-'));
  const caFile = join(directory, 'ca.crt');
  try {
    Object.assign(process.env, {
      NODE_ENV: 'production',
      POSTGRES_HOST: 'postgres',
      POSTGRES_PORT: '5432',
      POSTGRES_DATABASE: 'ticketkeeper',
      POSTGRES_USER: 'ticketkeeper',
      POSTGRES_PASSWORD: 'validation-only',
      POSTGRES_SSL: 'true',
      POSTGRES_SSL_REJECT_UNAUTHORIZED: 'false',
      POSTGRES_SSL_CA_FILE: caFile,
    });
    writeFileSync(caFile, 'test-ca-certificate');
    assert.deepEqual(getPostgresConfig().ssl, {
      rejectUnauthorized: true,
      ca: 'test-ca-certificate',
    });

    process.env.POSTGRES_SSL_CA_FILE = join(directory, 'missing.crt');
    assert.throws(() => getPostgresConfig(), /无法读取 PostgreSQL TLS CA 证书/);

    delete process.env.POSTGRES_SSL_CA_FILE;
    process.env.POSTGRES_SSL = 'false';
    assert.throws(() => getPostgresConfig(), /跨主机 PostgreSQL 必须启用 TLS/);
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});
