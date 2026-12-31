import * as Crypto from 'expo-crypto';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Base64 } from 'js-base64';
import { getCredential, removeCredential, saveCredential } from './SecureCredentialStore';
import { nativePrivacyCrypto } from './NativePrivacyCrypto';

const CREDENTIAL_NAME = 'privacy-password.v1';
const BIOMETRIC_CREDENTIAL_NAME = 'privacy-biometric.v1';
const LOCKOUT_CREDENTIAL_NAME = 'privacy-password-lockout.v1';
const MIN_PASSWORD_LENGTH = 4;
const MAX_PASSWORD_LENGTH = 8;
/** 验证时放宽到旧上限，保证历史版本（最长 128 位）设置的密码仍能正常解锁。 */
const MAX_VERIFY_PASSWORD_LENGTH = 128;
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

/**
 * 优先走 Android 原生 PBKDF2（毫秒级）；非 Android、模块缺失或原生异常时回退到纯 JS 实现，
 * 保证任何环境下功能都可用。原生与纯 JS 产出的派生字节一致，已存储记录可直接验证。
 */
async function derivePbkdf2(password: string, salt: string): Promise<string> {
  const native = nativePrivacyCrypto();
  if (native) {
    try {
      return await native.pbkdf2Sha256(password, salt, PBKDF2_ITERATIONS, 32);
    } catch {
      // 回退到纯 JS 实现。
    }
  }
  const derived = await pbkdf2Async(sha256, password, salt, {
    c: PBKDF2_ITERATIONS,
    dkLen: 32,
    asyncTick: 8,
  });
  return Base64.fromUint8Array(derived);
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
  return derivePbkdf2(password, salt);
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

const HAS_LETTER = /[a-z]/i;
const HAS_DIGIT = /\d/;

/**
 * 返回密码规则错误信息（兼作 i18n key），合法时返回 null。
 * 界面内联校验与 service 提交校验共用同一份规则，避免前后端漂移。
 */
export function getPrivacyPasswordRuleError(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return `密码长度应为 ${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} 位`;
  }
  if (!HAS_LETTER.test(password) || !HAS_DIGIT.test(password)) {
    return '密码需同时包含字母和数字';
  }
  return null;
}

function validatePassword(password: string): void {
  const error = getPrivacyPasswordRuleError(password);
  if (error) throw new Error(error);
}

export async function getPrivacyPasswordStatus(): Promise<{ hasPassword: boolean; hint: string | null }> {
  const record = await getRecord();
  return { hasPassword: record !== null, hint: record?.hint ?? null };
}

async function loadLockoutState(): Promise<void> {
  try {
    const raw = await getCredential(LOCKOUT_CREDENTIAL_NAME);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { failedAttempts?: unknown; lockedUntil?: unknown };
    if (
      typeof parsed.failedAttempts === 'number' && Number.isInteger(parsed.failedAttempts) && parsed.failedAttempts >= 0 &&
      typeof parsed.lockedUntil === 'number' && Number.isFinite(parsed.lockedUntil) && parsed.lockedUntil >= 0
    ) {
      failedAttempts = parsed.failedAttempts;
      lockedUntil = parsed.lockedUntil;
    }
  } catch {
    // 持久化不可用时退回内存计数，不阻断正常验证。
  }
}

async function persistLockoutState(): Promise<void> {
  try {
    if (failedAttempts === 0 && lockedUntil === 0) {
      await removeCredential(LOCKOUT_CREDENTIAL_NAME);
    } else {
      await saveCredential(LOCKOUT_CREDENTIAL_NAME, JSON.stringify({ failedAttempts, lockedUntil }));
    }
  } catch {
    // 忽略写入失败，保留当前内存状态。
  }
}

async function registerFailedAttempt(): Promise<void> {
  failedAttempts += 1;
  if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
    failedAttempts = 0;
    lockedUntil = Date.now() + LOCKOUT_MS;
  }
  await persistLockoutState();
}

async function resetLockoutState(): Promise<void> {
  if (failedAttempts === 0 && lockedUntil === 0) return;
  failedAttempts = 0;
  lockedUntil = 0;
  await persistLockoutState();
}

async function verifyPrivacyPasswordInternal(password: string): Promise<boolean> {
  await loadLockoutState();
  if (Date.now() < lockedUntil) {
    throw new Error('尝试次数过多，请稍后再试');
  }
  if (password.length > MAX_VERIFY_PASSWORD_LENGTH) {
    await registerFailedAttempt();
    return false;
  }
  const record = await getRecord();
  if (!record) return false;

  const verifier = await createVerifier(password, record.salt, record.version);
  if (!constantTimeEquals(verifier, record.verifier)) {
    await registerFailedAttempt();
    return false;
  }
  await resetLockoutState();
  if (record.version === 1) {
    await saveCredential(CREDENTIAL_NAME, JSON.stringify({
      ...record,
      version: 2,
      verifier: await createVerifier(password, record.salt, 2),
    }));
  }
  return true;
}

/** 供生物识别开关绑定当前密码版本；仅返回不可逆校验值，不暴露明文或盐值。 */
export async function getPrivacyPasswordVerifier(): Promise<string | null> {
  const record = await getRecord();
  return record?.verifier ?? null;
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
  failedAttempts = 0;
  lockedUntil = 0;
  await persistLockoutState();
  // 设置或修改密码后使旧生物识别授权失效，需用户重新验证生物识别开启。
  // 即使清理失败，PrivacyBiometricService 的 passwordVerifier 比对也会拒绝旧开关。
  await removeCredential(BIOMETRIC_CREDENTIAL_NAME).catch(() => undefined);
}
