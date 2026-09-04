import * as Crypto from 'expo-crypto';
import { getCredential, saveCredential } from './SecureCredentialStore';

const CREDENTIAL_NAME = 'privacy-password.v1';
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;
const MAX_HINT_LENGTH = 100;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 30_000;

let failedAttempts = 0;
let lockedUntil = 0;

interface PrivacyPasswordRecord {
  version: 1;
  salt: string;
  verifier: string;
  hint?: string;
}

async function createVerifier(password: string, salt: string): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `ticketkeeper-privacy-v1:${salt}:${password}`,
    { encoding: Crypto.CryptoEncoding.HEX }
  );
}

async function getRecord(): Promise<PrivacyPasswordRecord | null> {
  const value = await getCredential(CREDENTIAL_NAME);
  if (!value) {
    return null;
  }

  try {
    const record = JSON.parse(value) as PrivacyPasswordRecord;
    if (record.version !== 1 || !record.salt || !record.verifier) {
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

export async function verifyPrivacyPassword(password: string): Promise<boolean> {
  if (Date.now() < lockedUntil) {
    throw new Error('尝试次数过多，请稍后再试');
  }
  const record = await getRecord();
  if (!record) {
    return false;
  }

  const verifier = await createVerifier(password, record.salt);
  if (verifier === record.verifier) {
    failedAttempts = 0;
    return true;
  }
  failedAttempts += 1;
  if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
    failedAttempts = 0;
    lockedUntil = Date.now() + LOCKOUT_MS;
  }
  return false;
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
    version: 1,
    salt,
    verifier,
    ...(options?.hint ? { hint: options.hint } : {}),
  };
  await saveCredential(CREDENTIAL_NAME, JSON.stringify(record));
}
