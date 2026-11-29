import jwt from 'jsonwebtoken';
import type { Request, Response } from 'express';
import { getJwtSecrets, isValidUserId } from '../middleware/auth.js';

const PRIVACY_TOKEN_PURPOSE = 'ticketkeeper-privacy-access';
const PRIVACY_TOKEN_TTL_SECONDS = 5 * 60;

export function issuePrivacyAccessToken(userId: string): string {
  if (!isValidUserId(userId)) throw new Error('Invalid user ID');
  return jwt.sign(
    { userId, purpose: PRIVACY_TOKEN_PURPOSE },
    getJwtSecrets().primary,
    { expiresIn: PRIVACY_TOKEN_TTL_SECONDS },
  );
}

export function hasValidPrivacyAccess(req: Request): boolean {
  const userId = req.userId;
  const token = req.header('x-privacy-token');
  if (!isValidUserId(userId) || !token) return false;
  for (const secret of getJwtSecrets().all) {
    try {
      const decoded = jwt.verify(token, secret) as { userId?: unknown; purpose?: unknown };
      if (decoded.userId === userId && decoded.purpose === PRIVACY_TOKEN_PURPOSE) return true;
    } catch {
      // 继续尝试其他已配置密钥。
    }
  }
  return false;
}

export function requirePrivacyAccess(req: Request, res: Response, next: () => void): void {
  if (!hasValidPrivacyAccess(req)) {
    res.status(403).json({ error: '请先验证隐私箱密码', code: 'PRIVACY_ACCESS_REQUIRED' });
    return;
  }
  next();
}
