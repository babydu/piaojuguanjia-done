import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { after, before, mock, test } from 'node:test';

const previous = process.env.ENABLE_ANONYMOUS_FUSION_AUTH;
delete process.env.ENABLE_ANONYMOUS_FUSION_AUTH;
let thirdPartyCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => { thirdPartyCalls += 1; throw new Error('unexpected third-party call'); }) as typeof fetch;

mock.module('../src/storage/database/supabase-client.js', { namedExports: {
  getSupabaseClient: () => { throw new Error('unexpected database access'); },
} });
mock.module('../src/storage/global-storage.js', { namedExports: {
  globalStorage: { generatePresignedUrl: async () => 'https://example.test/avatar' },
} });
mock.module('../src/middleware/rate-limit.js', { namedExports: {
  loginLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  verificationCodeLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  uploadLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  fusionAuthLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
} });

const { default: authRouter } = await import('../src/routes/auth.js');
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/auth', authRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  globalThis.fetch = originalFetch;
  if (previous === undefined) delete process.env.ENABLE_ANONYMOUS_FUSION_AUTH;
  else process.env.ENABLE_ANONYMOUS_FUSION_AUTH = previous;
  mock.restoreAll();
});

test('anonymous fusion authentication is disabled by default', async () => {
  for (const [path, body] of [
    ['/auth/fusion/token', { platform: 'Android' }],
    ['/auth/fusion/verify', { verifyToken: 'token' }],
    ['/auth/verify-one-click', { token: 'token' }],
  ] as const) {
    const response = await originalFetch(`${baseUrl}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 404);
  }
  const status = await originalFetch(`${baseUrl}/auth/fusion/status`);
  assert.equal((await status.json() as any).enabled, false);
  assert.equal(thirdPartyCalls, 0);
});
