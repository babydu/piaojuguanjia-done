import * as Crypto from 'expo-crypto';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import { getCredential, saveCredential } from './SecureCredentialStore';

const CREDENTIAL_NAME = 'privacy-password.v1';
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;
const MAX_HINT_LENGTH = 100;

/** 界面校验与提示共用的长度上限，避免前端另写一份数字。 */
export const PRIVACY_PASSWORD_MIN_LENGTH = MIN_PASSWORD_LENGTH;
export const PRIVACY_PASSWORD_MAX_LENGTH = MAX_PASSWORD_LENGTH;
export const PRIVACY_PASSWORD_HINT_MAX_LENGTH = MAX_HINT_LENGTH;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 30_000;
const PBKDF2_ITERATIONS = 210_000;

let failedAttempts = 0;
let lockedUntil = 0;
let verificationQueue: Promise<void> = Promise.resolve();

interface PrivacyPasswordRecord {
  version: 1 | 2;
  salt: string;
  verifier: string;
  hint?: string;
}

async function createVerifier(password: string, salt: string, version: 1 | 2 = 2): Promise<string> {
  if (version === 1) {
    // 仅用于验证旧版本记录；验证成功后会自动迁移到 PBKDF2。
    return Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      `ticketkeeper-privacy-v1:${salt}:${password}`,
      { encoding: Crypto.CryptoEncoding.HEX },
    );
  }
  const derived = await pbkdf2Async(sha256, password, salt, {
    c: PBKDF2_ITERATIONS,
    dkLen: 32,
    asyncTick: 8,
  });
  return Base64.fromUint8Array(derived);
}

function constantTimeEquals(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function getRecord(): Promise<PrivacyPasswordRecord | null> {
  const value = await getCredential(CREDENTIAL_NAME);
  if (!value) {
    return null;
  }

  try {
    const record = JSON.parse(value) as PrivacyPasswordRecord;
    if (
      (record.version !== 1 && record.version !== 2) ||
      typeof record.salt !== 'string' || !record.salt || record.salt.length > 128 ||
      typeof record.verifier !== 'string' || !record.verifier || record.verifier.length > 256 ||
      (record.hint !== undefined && (typeof record.hint !== 'string' || record.hint.length > MAX_HINT_LENGTH))
    ) {
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function validatePassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`密码长度应为 ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} 位`);
  }
}

export async function getPrivacyPasswordStatus(): Promise<{ hasPassword: boolean; hint: string | null }> {
  const record = await getRecord();
  return { hasPassword: record !== null, hint: record?.hint ?? null };
}

function registerFailedAttempt(): void {
  failedAttempts += 1;
  if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
    failedAttempts = 0;
    lockedUntil = Date.now() + LOCKOUT_MS;
  }
}

async function verifyPrivacyPasswordInternal(password: string): Promise<boolean> {
  if (Date.now() < lockedUntil) {
    throw new Error('尝试次数过多，请稍后再试');
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    registerFailedAttempt();
    return false;
  }
  const record = await getRecord();
  if (!record) return false;

  const verifier = await createVerifier(password, record.salt, record.version);
  if (!constantTimeEquals(verifier, record.verifier)) {
    registerFailedAttempt();
    return false;
  }
  failedAttempts = 0;
  if (record.version === 1) {
    await saveCredential(CREDENTIAL_NAME, JSON.stringify({
      ...record,
      version: 2,
      verifier: await createVerifier(password, record.salt, 2),
    }));
  }
  return true;
}

/** 串行验证，避免并发请求绕过失败次数限制。 */
export function verifyPrivacyPassword(password: string): Promise<boolean> {
  const result = verificationQueue.then(() => verifyPrivacyPasswordInternal(password));
  verificationQueue = result.then(() => undefined, () => undefined);
  return result;
}

export async function setPrivacyPassword(
  password: string,
  options?: { currentPassword?: string; hint?: string }
): Promise<void> {
  validatePassword(password);
  const existing = await getRecord();
  const currentPassword = options?.currentPassword;

  if (existing) {
    if (!currentPassword) {
      throw new Error('请输入当前密码');
    }
    if (!(await verifyPrivacyPassword(currentPassword))) {
      throw new Error('当前密码错误');
    }
  }
  if (options?.hint && options.hint.length > MAX_HINT_LENGTH) {
    throw new Error(`密码提示语最长 ${MAX_HINT_LENGTH} 个字符`);
  }

  const salt = Crypto.randomUUID();
  const verifier = await createVerifier(password, salt);
  const record: PrivacyPasswordRecord = {
    version: 2,
    salt,
    verifier,
    ...(options?.hint ? { hint: options.hint } : {}),
  };
  await saveCredential(CREDENTIAL_NAME, JSON.stringify(record));
}
