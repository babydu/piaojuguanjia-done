import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanupExpiredCodes, getCode, storeCode, verifyCode } from '../src/services/verification-code.js';

test('codes expire, limit failed attempts, and reject invalid runtime purposes', () => {
  const phone = '13800000003';
  storeCode(phone, '555555', 'login');
  const entry = getCode(phone, 'login')!;
  entry.expiresAt = Date.now() - 1;
  assert.match(verifyCode(phone, '555555', 'login').error || '', /过期/);
  storeCode(phone, '666666', 'login');
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal(verifyCode(phone, '000000', 'login').valid, false);
  assert.equal(verifyCode(phone, '666666', 'login').valid, false);
  assert.equal(verifyCode(phone, '666666', 'admin' as never).valid, false);
  cleanupExpiredCodes();
});

test('login and privacy-reset codes for the same phone do not overwrite each other', () => {
  const phone = '13800000000';
  storeCode(phone, '111111', 'login');
  storeCode(phone, '222222', 'privacy-reset');

  assert.equal(verifyCode(phone, '222222', 'login').valid, false);
  assert.equal(verifyCode(phone, '111111', 'privacy-reset').valid, false);
  assert.equal(verifyCode(phone, '111111', 'login').valid, true);
  assert.equal(verifyCode(phone, '222222', 'privacy-reset').valid, true);
});

test('verification codes are single-use and isolated by phone', () => {
  storeCode('13800000001', '333333', 'login');
  storeCode('13800000002', '444444', 'login');
  assert.equal(verifyCode('13800000001', '333333', 'login').valid, true);
  assert.equal(verifyCode('13800000001', '333333', 'login').valid, false);
  assert.equal(verifyCode('13800000002', '444444', 'login').valid, true);
});
