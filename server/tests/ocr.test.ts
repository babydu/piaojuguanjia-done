import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import * as childProcess from 'node:child_process';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, mock, test } from 'node:test';
import { generateToken } from '../src/middleware/auth.js';

const state = {
  preferences: {} as Record<string, unknown>,
  preferenceError: false,
  aiEnabled: true,
  llmAvailable: true,
  quotaAvailable: true,
  ocrCalls: 0,
  analysisCalls: 0,
  analysisThrows: false,
  rawQueries: [] as string[],
};

function resetState() {
  state.preferences = { cloudOcrEnabled: true, ocrMode: 'cloud', aiServiceEnabled: true };
  state.preferenceError = false;
  state.aiEnabled = true;
  state.llmAvailable = true;
  state.quotaAvailable = true;
  state.ocrCalls = 0;
  state.analysisCalls = 0;
  state.analysisThrows = false;
  state.rawQueries.length = 0;
}

const client = {
  from(table: string) {
    assert.equal(table, 'users');
    const builder = {
      select() { return builder; },
      eq() { return builder; },
      single() {
        return Promise.resolve({
          data: state.preferenceError ? null : { preferences: state.preferences },
          error: state.preferenceError ? new Error('database unavailable') : null,
        });
      },
    };
    return builder;
  },
  async raw(sql: string) {
    state.rawQueries.push(sql);
    if (sql.includes('GREATEST(ocr_count - 1, 0)')) return { rows: [], rowCount: 0 };
    if (sql.includes('RETURNING ocr_count, ocr_reset_at')) {
      return { rows: state.quotaAvailable ? [{ ocr_count: 1 }] : [], rowCount: state.quotaAvailable ? 1 : 0 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  },
};

mock.module('../src/storage/database/supabase-client.js', { namedExports: { getSupabaseClient: () => client } });
mock.module('../src/middleware/rate-limit.js', { namedExports: {
  ocrLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  suggestTagsLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
} });
mock.module('../src/services/xunfei-ocr.js', { namedExports: {
  recognizeImage: async () => {
    state.ocrCalls += 1;
    return { success: true, text: 'private ticket text' };
  },
  isOCRServiceAvailable: () => true,
  getOCRServiceStatus: () => ({ configured: true }),
} });
mock.module('../src/services/xunfei-llm.js', { namedExports: {
  analyzeOCRText: async () => {
    state.analysisCalls += 1;
    if (state.analysisThrows) throw new Error('analysis failed');
    return { ticketType: '门票', suggestedTitle: '票据', summary: '摘要', suggestedTags: ['门票'], keyInfo: {} };
  },
  isLLMServiceAvailable: () => state.llmAvailable,
  getLLMServiceStatus: () => ({ configured: true, message: 'configured' }),
  isAIServiceEnabledForUser: async () => state.aiEnabled,
} });
mock.module('child_process', { namedExports: {
  ...childProcess,
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => undefined;
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ text: 'local private ticket text' })));
      child.emit('close', 0);
    });
    return child;
  },
} });

const { default: ocrRouter } = await import('../src/routes/ocr.js');
let server: ReturnType<express.Express['listen']>;
let baseUrl: string;
const token = generateToken('ocr-user');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6l8AAAAASUVORK5CYII=', 'base64');

async function postImage(route: string) {
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'ticket.png');
  return fetch(`${baseUrl}/ocr${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/ocr', ocrRouter);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  mock.restoreAll();
});

beforeEach(resetState);

test('cloud OCR rejects a disabled cloud upload switch before provider or quota use', async () => {
  state.preferences.cloudOcrEnabled = false;
  const response = await postImage('/recognize');
  assert.equal(response.status, 403);
  assert.equal(state.ocrCalls, 0);
  assert.equal(state.analysisCalls, 0);
  assert.equal(state.rawQueries.length, 0);
});

test('cloud OCR rejects local mode and failed preference lookups', async () => {
  state.preferences.ocrMode = 'local';
  assert.equal((await postImage('/recognize')).status, 403);
  state.preferences.ocrMode = 'cloud';
  state.preferenceError = true;
  assert.equal((await postImage('/recognize')).status, 403);
  assert.equal(state.ocrCalls, 0);
});

test('cloud and cloud-first modes with explicit authorization can use cloud OCR and AI', async () => {
  for (const mode of ['cloud', 'cloud-first']) {
    state.preferences.ocrMode = mode;
    const response = await postImage('/recognize');
    assert.equal(response.status, 200, mode);
  }
  assert.equal(state.ocrCalls, 2);
  assert.equal(state.analysisCalls, 2);
  assert.ok(state.rawQueries.some((sql) => sql.includes('RETURNING ocr_count, ocr_reset_at')));
});

test('cloud OCR returns raw text without uploading it to LLM when AI is disabled', async () => {
  state.aiEnabled = false;
  const response = await postImage('/recognize');
  const body = await response.json() as any;
  assert.equal(response.status, 200);
  assert.equal(body.result.text, 'private ticket text');
  assert.equal(state.ocrCalls, 1);
  assert.equal(state.analysisCalls, 0);
});

test('local OCR never uploads text when AI authorization is absent or disabled', async () => {
  for (const enabled of [false, undefined]) {
    state.aiEnabled = enabled as boolean;
    const response = await postImage('/local');
    const body = await response.json() as any;
    assert.equal(response.status, 200);
    assert.equal(body.ocrMode, 'local');
    assert.equal(body.result.text, 'local private ticket text');
  }
  assert.equal(state.analysisCalls, 0);
  assert.equal(state.ocrCalls, 0);
});

test('local OCR uses LLM only after explicit AI authorization', async () => {
  const response = await postImage('/local');
  assert.equal(response.status, 200);
  assert.equal(state.analysisCalls, 1);
  assert.equal(state.ocrCalls, 0);
});

test('suggest-tags rejects oversized and non-string input before AI or quota use', async () => {
  for (const text of ['x'.repeat(20001), { private: 'text' }]) {
    const response = await fetch(`${baseUrl}/ocr/suggest-tags`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    assert.equal(response.status, 400);
  }
  assert.equal(state.analysisCalls, 0);
  assert.equal(state.rawQueries.length, 0);
});

test('suggest-tags enforces AI authorization and the shared atomic user quota', async () => {
  state.aiEnabled = false;
  let response = await fetch(`${baseUrl}/ocr/suggest-tags`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'private text' }),
  });
  assert.equal(response.status, 403);
  assert.equal(state.rawQueries.length, 0);

  state.aiEnabled = true;
  state.quotaAvailable = false;
  response = await fetch(`${baseUrl}/ocr/suggest-tags`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'private text' }),
  });
  assert.equal(response.status, 403);
  assert.equal(state.analysisCalls, 0);
  assert.ok(state.rawQueries.some((sql) => sql.includes('ocr_count < ocr_limit')));
});

test('suggest-tags succeeds within quota and refunds when analysis throws', async () => {
  let response = await fetch(`${baseUrl}/ocr/suggest-tags`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'private text' }),
  });
  assert.equal(response.status, 200);
  assert.equal(state.analysisCalls, 1);
  assert.ok(state.rawQueries.some((sql) => sql.includes('RETURNING ocr_count, ocr_reset_at')));

  state.analysisThrows = true;
  state.rawQueries.length = 0;
  response = await fetch(`${baseUrl}/ocr/suggest-tags`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'private text' }),
  });
  assert.equal(response.status, 500);
  assert.ok(state.rawQueries.some((sql) => sql.includes('GREATEST(ocr_count - 1, 0)')));
});
