import assert from 'node:assert/strict';
import { after, beforeEach, mock, test } from 'node:test';

const state = {
  preferences: undefined as Record<string, unknown> | undefined,
  error: false,
  throws: false,
};

const client = {
  from() {
    const builder = {
      select() { return builder; },
      eq() { return builder; },
      async single() {
        if (state.throws) throw new Error('database unavailable');
        return {
          data: state.preferences === undefined ? null : { preferences: state.preferences },
          error: state.error ? new Error('query failed') : null,
        };
      },
    };
    return builder;
  },
};

mock.module('../src/storage/database/supabase-client.js', { namedExports: { getSupabaseClient: () => client } });
mock.module('../src/config/env.js', { namedExports: {
  getLLMConfig: () => { throw new Error('LLM must not be reached without explicit authorization'); },
} });
const { analyzeOCRText, chatCompletion, isAIServiceEnabledForUser } = await import('../src/services/xunfei-llm.js');

beforeEach(() => {
  state.preferences = { aiServiceEnabled: true };
  state.error = false;
  state.throws = false;
});

after(() => mock.restoreAll());

test('AI service requires an explicit true preference', async () => {
  assert.equal(await isAIServiceEnabledForUser('user-a'), true);
  for (const preferences of [{ aiServiceEnabled: false }, {}, undefined]) {
    state.preferences = preferences;
    assert.equal(await isAIServiceEnabledForUser('user-a'), false);
  }
});

test('AI service fails closed on database errors and exceptions', async () => {
  state.error = true;
  assert.equal(await isAIServiceEnabledForUser('user-a'), false);
  state.error = false;
  state.throws = true;
  assert.equal(await isAIServiceEnabledForUser('user-a'), false);
});

test('disabled or unavailable user settings prevent LLM completion and OCR text upload', async () => {
  state.preferences = { aiServiceEnabled: false };
  const completion = await chatCompletion([{ role: 'user', content: 'private text' }], { userId: 'user-a' });
  assert.equal(completion.success, false);
  assert.equal(completion.aiDisabled, true);
  const analysis = await analyzeOCRText('private text', { userId: 'user-a' });
  assert.equal(analysis.aiDisabled, true);
  assert.deepEqual(analysis.suggestedTags, []);

  state.error = true;
  const failedLookup = await chatCompletion([{ role: 'user', content: 'private text' }], { userId: 'user-a' });
  assert.equal(failedLookup.success, false);
  assert.equal(failedLookup.aiDisabled, true);
});

test('legacy internal calls without userId retain documented compatibility', async () => {
  assert.equal(await isAIServiceEnabledForUser(), true);
});
