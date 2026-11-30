import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { suggestTagsLimiter } from '../src/middleware/rate-limit.js';

let server: ReturnType<express.Express['listen']>;
let baseUrl: string;

before(async () => {
  const app = express();
  app.get('/', (req, _res, next) => {
    req.userId = 'rate-limit-user';
    next();
  }, suggestTagsLimiter, (_req, res) => res.json({ success: true }));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('suggest-tags dedicated limiter allows five requests per user per minute', async () => {
  for (let request = 1; request <= 6; request += 1) {
    const response = await fetch(baseUrl);
    assert.equal(response.status, request <= 5 ? 200 : 429);
  }
});
