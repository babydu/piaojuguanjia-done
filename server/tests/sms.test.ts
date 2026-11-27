import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';

const envKeys = [
  'ALIYUN_ACCESS_KEY_ID', 'ALIYUN_ACCESS_KEY_SECRET', 'ALIYUN_FUSION_SIGN_NAME',
  'ALIYUN_FUSION_TEMPLATE_CODE', 'ALIYUN_LOGIN_SMS_SCHEME_NAME',
  'ALIYUN_PRIVACY_RESET_SMS_SCHEME_NAME', 'NODE_ENV', 'ENABLE_DEVELOPMENT_SMS_CODES',
] as const;
const previous = new Map<string, string | undefined>();
const originalFetch = globalThis.fetch;
let requests: Array<{ url: string; body: string }> = [];

beforeEach(() => {
  for (const key of envKeys) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  Object.assign(process.env, {
    ALIYUN_ACCESS_KEY_ID: 'test-key',
    ALIYUN_ACCESS_KEY_SECRET: 'test-secret',
    ALIYUN_FUSION_SIGN_NAME: 'test-sign',
    ALIYUN_FUSION_TEMPLATE_CODE: 'test-template',
    ALIYUN_LOGIN_SMS_SCHEME_NAME: 'login-scheme',
    ALIYUN_PRIVACY_RESET_SMS_SCHEME_NAME: 'privacy-scheme',
  });
  requests = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), body: String(init?.body) });
    return new Response(JSON.stringify({ Code: 'OK', Success: true, Model: { VerifyCode: '123456' } }), { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of envKeys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  mock.restoreAll();
});

test('development SMS codes require both development mode and an explicit opt-in', async () => {
  const { isDevelopmentSmsCodeEnabled } = await import('../src/services/sms.js');
  process.env.NODE_ENV = 'development';
  delete process.env.ENABLE_DEVELOPMENT_SMS_CODES;
  assert.equal(isDevelopmentSmsCodeEnabled(), false);
  process.env.ENABLE_DEVELOPMENT_SMS_CODES = 'true';
  assert.equal(isDevelopmentSmsCodeEnabled(), true);
  process.env.NODE_ENV = 'production';
  assert.equal(isDevelopmentSmsCodeEnabled(), false);
});

test('SMS uses provider-returned codes and purpose-specific schemes', async () => {
  const { sendSmsVerificationCode } = await import('../src/services/sms.js');
  assert.equal(await sendSmsVerificationCode('13800000000', 'login'), '123456');
  assert.equal(await sendSmsVerificationCode('13800000000', 'privacy-reset'), '123456');
  assert.match(requests[0].body, /SchemeName=login-scheme/);
  assert.match(requests[1].body, /SchemeName=privacy-scheme/);
  assert.match(requests[0].body, /ReturnVerifyCode=true/);
  assert.match(requests[0].body, /Action=SendSmsVerifyCode/);
});

test('SMS fails closed when either purpose-specific scheme is missing', async () => {
  const { isSmsConfigured, sendSmsVerificationCode } = await import('../src/services/sms.js');
  delete process.env.ALIYUN_PRIVACY_RESET_SMS_SCHEME_NAME;
  assert.equal(isSmsConfigured(), false);
  await assert.rejects(sendSmsVerificationCode('13800000000', 'login'), { name: 'SmsNotConfiguredError' });
  assert.equal(requests.length, 0);
});

test('SMS fails closed on provider rejection, missing codes, and malformed codes', async () => {
  const { sendSmsVerificationCode } = await import('../src/services/sms.js');
  for (const payload of [
    { Code: 'FAIL', Message: 'rejected' },
    { Code: 'OK', Success: false, Model: { VerifyCode: '123456' } },
    { Code: 'OK', Model: {} },
    { Code: 'OK', Model: { VerifyCode: 'abc' } },
  ]) {
    globalThis.fetch = (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch;
    await assert.rejects(sendSmsVerificationCode('13800000000', 'login'));
  }
  globalThis.fetch = (async () => new Response('{}', { status: 503 })) as typeof fetch;
  await assert.rejects(sendSmsVerificationCode('13800000000', 'login'));
});
