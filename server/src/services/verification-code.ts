/**
 * 验证码服务
 * 提供短信验证码的生成、存储和验证功能
 */

import crypto from 'crypto';

// 验证码缓存：phone -> { code, expiresAt }
const verificationCodes = new Map<string, { code: string; expiresAt: number }>();

// 验证码有效期（毫秒）
const CODE_EXPIRE_TIME = 5 * 60 * 1000; // 5分钟

/**
 * 生成验证码（6位数字，使用加密安全的随机数）
 */
export function generateCode(): string {
  // 使用 crypto.randomInt 生成 100000-999999 之间的安全随机数
  const code = crypto.randomInt(100000, 1000000);
  return code.toString();
}

/**
 * 存储验证码
 */
export function storeCode(phone: string, code: string): void {
  verificationCodes.set(phone, {
    code,
    expiresAt: Date.now() + CODE_EXPIRE_TIME,
  });
}

/**
 * 验证验证码
 * @returns true 验证成功，false 验证失败
 */
export function verifyCode(phone: string, inputCode: string): { valid: boolean; error?: string } {
  const cachedData = verificationCodes.get(phone);
  
  if (!cachedData) {
    return { valid: false, error: "验证码不存在，请重新获取" };
  }
  
  if (Date.now() > cachedData.expiresAt) {
    verificationCodes.delete(phone);
    return { valid: false, error: "验证码已过期，请重新获取" };
  }
  
  if (cachedData.code !== inputCode) {
    return { valid: false, error: "验证码错误" };
  }
  
  // 验证成功后删除验证码（一次性使用）
  verificationCodes.delete(phone);
  
  return { valid: true };
}

/**
 * 获取缓存中的验证码（用于调试）
 */
export function getCode(phone: string): { code: string; expiresAt: number } | undefined {
  return verificationCodes.get(phone);
}

/**
 * 清理过期验证码
 */
export function cleanupExpiredCodes(): void {
  const now = Date.now();
  for (const [phone, data] of verificationCodes.entries()) {
    if (now > data.expiresAt) {
      verificationCodes.delete(phone);
    }
  }
}

// 定时器句柄（用于可控的启动和清理）
let cleanupTimer: NodeJS.Timeout | null = null;

/**
 * 启动定时清理（由 index.ts 在启动时显式调用）
 * 返回清理函数，用于停止定时器
 */
export function startCleanupTimer(): () => void {
  if (cleanupTimer) {
    return stopCleanupTimer;
  }
  cleanupTimer = setInterval(cleanupExpiredCodes, 10 * 60 * 1000);
  // 使用 unref() 避免阻止进程退出
  cleanupTimer.unref();
  console.log('[VerificationCode] 清理定时器已启动');
  return stopCleanupTimer;
}

/**
 * 停止清理定时器
 */
export function stopCleanupTimer(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
    console.log('[VerificationCode] 清理定时器已停止');
  }
}
