/**
 * 验证码服务。
 *
 * 当前实现为进程内存储，验证码按 phone + purpose 隔离，避免登录验证码与
 * 隐私箱重置验证码互相覆盖。部署时必须保持单实例；多实例/无状态部署需将
 * 此服务替换为数据库或 Redis 存储，并使用原子验证消费，不能依赖本地 Map。
 */

import crypto from 'crypto';

export type VerificationPurpose = 'login' | 'privacy-reset';

type VerificationEntry = { code: string; expiresAt: number; attempts: number };
const verificationCodes = new Map<string, VerificationEntry>();
const CODE_EXPIRE_TIME = 5 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

function cacheKey(phone: string, purpose: VerificationPurpose): string {
  return `${purpose}:${phone}`;
}

export function isVerificationPurpose(value: unknown): value is VerificationPurpose {
  return value === 'login' || value === 'privacy-reset';
}

export function generateCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export function storeCode(phone: string, code: string, purpose: VerificationPurpose = 'login'): void {
  if (!isVerificationPurpose(purpose) || !/^1[3-9]\d{9}$/.test(phone) || !/^\d{6}$/.test(code)) {
    throw new Error('Invalid verification code entry');
  }
  verificationCodes.set(cacheKey(phone, purpose), {
    code,
    expiresAt: Date.now() + CODE_EXPIRE_TIME,
    attempts: 0,
  });
}

export function verifyCode(
  phone: string,
  inputCode: string,
  purpose: VerificationPurpose = 'login',
): { valid: boolean; error?: string } {
  if (!isVerificationPurpose(purpose)) return { valid: false, error: '验证码用途无效' };
  const key = cacheKey(phone, purpose);
  const cachedData = verificationCodes.get(key);
  if (!cachedData) return { valid: false, error: '验证码不存在，请重新获取' };
  if (Date.now() > cachedData.expiresAt) {
    verificationCodes.delete(key);
    return { valid: false, error: '验证码已过期，请重新获取' };
  }
  const expected = Buffer.from(cachedData.code);
  const actual = Buffer.from(typeof inputCode === 'string' ? inputCode : '');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    cachedData.attempts += 1;
    if (cachedData.attempts >= MAX_VERIFY_ATTEMPTS) {
      verificationCodes.delete(key);
      return { valid: false, error: '验证码错误次数过多，请重新获取' };
    }
    return { valid: false, error: '验证码错误' };
  }
  verificationCodes.delete(key);
  return { valid: true };
}

/** 仅用于开发调试；生产代码不应读取验证码明文。 */
export function getCode(phone: string, purpose: VerificationPurpose = 'login'): VerificationEntry | undefined {
  if (!isVerificationPurpose(purpose)) return undefined;
  return verificationCodes.get(cacheKey(phone, purpose));
}

export function cleanupExpiredCodes(): void {
  const now = Date.now();
  for (const [key, data] of verificationCodes.entries()) {
    if (now > data.expiresAt) verificationCodes.delete(key);
  }
}

let cleanupTimer: NodeJS.Timeout | null = null;

export function startCleanupTimer(): () => void {
  if (cleanupTimer) return stopCleanupTimer;
  cleanupTimer = setInterval(cleanupExpiredCodes, 10 * 60 * 1000);
  cleanupTimer.unref();
  console.log('[VerificationCode] 清理定时器已启动');
  return stopCleanupTimer;
}

export function stopCleanupTimer(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
    console.log('[VerificationCode] 清理定时器已停止');
  }
}
