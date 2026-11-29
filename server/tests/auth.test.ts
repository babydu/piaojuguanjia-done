import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { authMiddleware, generateToken, getJwtSecrets, isValidUserId, verifyToken } from '../src/middleware/auth.js';

test('authenticated user IDs are narrowed at runtime', () => {
  for (const valid of ['user-a', '123e4567-e89b-12d3-a456-426614174000', 'a'.repeat(128)]) {
    assert.equal(isValidUserId(valid), true);
    assert.equal(verifyToken(generateToken(valid)), valid);
  }
  for (const invalid of ['', ' ', '../user', 'a/b', 'a b', 'a'.repeat(129), null, undefined, 42, {}, ['user']]) {
    assert.equal(isValidUserId(invalid), false);
    assert.throws(() => generateToken(invalid as never), /Invalid user ID/);
  }
});

test('production JWT configuration fails closed for missing, public, and short secrets', () => {
  const previousEnv = process.env.NODE_ENV;
  const previousSecret = process.env.JWT_SECRET;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    assert.throws(() => getJwtSecrets(), /必须配置 JWT_SECRET/);
    process.env.JWT_SECRET = 'ticketkeeper-jwt-secret-key-change-in-production';
    assert.throws(() => getJwtSecrets(), /不得使用公开的默认 JWT 密钥/);
    process.env.JWT_SECRET = 'too-short';
    assert.throws(() => getJwtSecrets(), /长度必须至少 32/);
    process.env.JWT_SECRET = 'a'.repeat(32);
    assert.deepEqual(getJwtSecrets(), { primary: 'a'.repeat(32), all: ['a'.repeat(32)] });
  } finally {
    if (previousEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousEnv;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('JWT middleware rejects malformed userId payloads and missing tokens', async () => {
  const app = express();
  app.get('/protected', authMiddleware, (req, res) => res.json({ userId: req.userId }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.equal((await fetch(`${baseUrl}/protected`)).status, 401);
    for (const userId of ['', '../user', 42, { nested: true }, ['user'], 'a'.repeat(129)]) {
      const token = jwt.sign({ userId }, 'ticketkeeper-jwt-secret-key-change-in-production');
      const response = await fetch(`${baseUrl}/protected`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 401, `payload ${JSON.stringify(userId)} should be rejected`);
    }
    const legacyToken = jwt.sign({ userId: 'user-a' }, 'ticketkeeper-jwt-secret-key-change-in-production');
    const legacyResponse = await fetch(`${baseUrl}/protected`, { headers: { Authorization: `Bearer ${legacyToken}` } });
    assert.equal(legacyResponse.status, 401);
    const response = await fetch(`${baseUrl}/protected`, { headers: { Authorization: `Bearer ${generateToken('user-a')}` } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { userId: 'user-a' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
