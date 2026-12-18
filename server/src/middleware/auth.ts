import { type Request, type Response, type NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { PostgresClient } from '../storage/database/postgres-client.js';
import type { UserPreferences } from '../services/user-preferences.js';

const defaultSecret = 'ticketkeeper-jwt-secret-key-change-in-production';

/** 拒绝可预测的示例值、重复字符和低字符熵，避免“长度足够”被误认为安全。 */
function validateJwtSecret(secret: string): void {
  if (secret !== secret.trim()) {
    throw new Error('[FATAL] JWT_SECRET 不得包含首尾空白');
  }
  if (secret.length < 32) {
    throw new Error('[FATAL] JWT_SECRET 长度必须至少 32 个字符');
  }
  if (secret === defaultSecret) {
    throw new Error('[FATAL] JWT_SECRET 不得使用公开的默认密钥');
  }
  if (/(?:your[_-]|change[_-]?(?:me|this|in)|replace[_-]?(?:me|this)|example|placeholder|sample|dummy|ticketkeeper|test[_-]?secret|development[_-]?secret|production[_-]?secret|password|passwd|qwerty|asdfgh|zxcvbn|letmein|<[^>]+>|\$\{[^}]+\})/i.test(secret)) {
    throw new Error('[FATAL] JWT_SECRET 不得使用占位符或示例值，请用 openssl rand -base64 32 生成');
  }

  const counts = new Map<string, number>();
  for (const character of secret) counts.set(character, (counts.get(character) || 0) + 1);
  const entropy = -[...counts.values()].reduce((sum, count) => {
    const probability = count / secret.length;
    return sum + probability * Math.log2(probability);
  }, 0);
  const hasSequentialRun = [...secret].some((_character, index) => {
    if (index + 7 >= secret.length) return false;
    const step = secret.charCodeAt(index + 1) - secret.charCodeAt(index);
    return step !== 0 && Array.from({ length: 8 }, (_, offset) => (
      secret.charCodeAt(index + offset) === secret.charCodeAt(index) + step * offset
    )).every(Boolean);
  });
  const isRepeatedBlock = Array.from({ length: Math.floor(secret.length / 2) }, (_, index) => index + 1)
    .some((period) => secret.length % period === 0 && secret.slice(0, period).repeat(secret.length / period) === secret);
  if (counts.size < 6 || entropy < 2.5 || hasSequentialRun || isRepeatedBlock || /(.)\1{7,}/.test(secret)) {
    throw new Error('[FATAL] JWT_SECRET 熵过低，请用 openssl rand -base64 32 生成');
  }
}

// JWT 密钥列表 - 支持多个密钥用于平滑迁移
// 主密钥用于签名新 token，所有密钥都可用于验证
export function getJwtSecrets(): { primary: string; all: string[] } {
  const secret = process.env.JWT_SECRET;

  // 显式配置的密钥在任何环境都必须通过校验，避免示例值意外进入部署。
  if (secret) {
    validateJwtSecret(secret);
    return { primary: secret, all: [secret] };
  }

  // 生产环境强制要求配置 JWT_SECRET。
  if (process.env.NODE_ENV === 'production') {
    throw new Error('[FATAL] 生产环境必须配置 JWT_SECRET 环境变量');
  }

  // 仅显式开发/测试环境允许公开默认密钥；其他未配置环境直接失败。
  if (process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') {
    console.warn('[Auth] 警告: 非生产环境使用默认 JWT 密钥');
    return { primary: defaultSecret, all: [defaultSecret] };
  }
  throw new Error('[FATAL] 必须配置 JWT_SECRET 环境变量');
}

const JWT_SECRETS = getJwtSecrets();
const JWT_EXPIRES_IN = '7d'; // Token 有效期 7 天

// 获取管理员用户ID列表（从环境变量）
function getAdminUserIds(): string[] {
  const adminIds = process.env.ADMIN_USER_IDS;
  if (!adminIds) {
    return [];
  }
  return adminIds.split(',').map(id => id.trim()).filter(Boolean);
}

const ADMIN_USER_IDS = getAdminUserIds();

// Token 载荷类型
export interface JwtPayload {
  userId: string;
  iat: number;
  exp: number;
}

// JWT 载荷来自不可信输入，不能仅依赖 TypeScript 的类型断言。
export function isValidUserId(value: unknown): value is string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[a-zA-Z0-9._-]+$/.test(value);
}

// 扩展 Request 类型
declare global {
  namespace Express {
    interface Request {
      userId?: string;
      userPreferences?: UserPreferences; // 用户偏好设置缓存，避免重复查询
    }
  }
}

/**
 * 生成 JWT Token（使用主密钥）
 */
export function generateToken(userId: string): string {
  if (!isValidUserId(userId)) {
    throw new Error('Invalid user ID for token');
  }
  return jwt.sign({ userId }, JWT_SECRETS.primary, { expiresIn: JWT_EXPIRES_IN });
}

/**
 * 验证 JWT Token（尝试所有密钥）
 * 返回 userId 或 null（无效时）
 */
export function verifyToken(token: string): string | null {
  // 尝试用所有密钥验证（支持平滑迁移）
  for (const secret of JWT_SECRETS.all) {
    try {
      const decoded = jwt.verify(token, secret) as Partial<JwtPayload> | string;
      if (typeof decoded === 'object' && decoded !== null && isValidUserId(decoded.userId)) {
        return decoded.userId;
      }
      return null;
    } catch (error) {
      // 继续尝试下一个密钥
    }
  }
  return null;
}

/**
 * 认证中间件 - 验证 JWT Token
 * 成功时将 userId 附加到 req 对象
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  
  const token = authHeader.replace('Bearer ', '');
  const userId = verifyToken(token);
  
  if (!userId) {
    res.status(401).json({ error: 'Token 无效或已过期' });
    return;
  }
  
  req.userId = userId;
  next();
}

/**
 * 可选认证中间件 - 尝试验证但不强制要求
 * 用于支持游客模式登录用户两种场景
 */
export function optionalAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.replace('Bearer ', '');
    const userId = verifyToken(token);
    if (userId) {
      req.userId = userId;
    }
  }
  
  next();
}

/**
 * 获取已经过 authMiddleware 认证的用户 ID。
 * 路由处理器不能用可选 req.userId 直接调用要求 string 的服务。
 */
export function getAuthenticatedUserId(req: Request): string {
  if (!isValidUserId(req.userId)) {
    throw new Error('Authentication required');
  }
  return req.userId;
}

/**
 * 获取用户偏好设置（带请求级缓存）
 * 避免在同一请求中重复查询用户偏好设置
 * @param req Express Request 对象
 * @param client 数据库客户端
 * @returns 用户偏好设置对象
 */
export async function getUserPreferences(
  req: Request,
  client: PostgresClient,
): Promise<UserPreferences> {
  // 如果已经缓存，直接返回
  if (req.userPreferences) {
    return req.userPreferences;
  }

  const userId = getAuthenticatedUserId(req);

  // 查询用户偏好设置；异常或缺失数据按未授权的安全默认值处理。
  const { data: userData } = await client
    .from<{ preferences?: unknown }>("users")
    .select("preferences")
    .eq("id", userId)
    .single();

  const stored = !Array.isArray(userData) ? userData?.preferences : undefined;
  const preferences: UserPreferences = typeof stored === 'object' && stored !== null && !Array.isArray(stored)
    ? Object.fromEntries(Object.entries(stored))
    : {};

  // 缓存到请求对象
  req.userPreferences = preferences;

  return preferences;
}
/**
 * 从请求中提取用户 ID
 * 仅支持通过 authMiddleware 验证后的 req.userId
 * @deprecated 请直接使用 authMiddleware + req.userId
 */
export function extractUserId(req: Request): string | null {
  // 仅使用中间件已验证的 userId
  return isValidUserId(req.userId) ? req.userId : null;
}

/**
 * 管理员权限中间件 - 验证用户是否为管理员
 * 必须在 authMiddleware 之后使用
 * 
 * 管理员配置：通过环境变量 ADMIN_USER_IDS 指定，多个ID用逗号分隔
 * 例如：ADMIN_USER_IDS=user1,user2,user3
 */
export function adminMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!isValidUserId(req.userId)) {
    res.status(401).json({ error: '未登录' });
    return;
  }
  const userId = req.userId;
  
  // 如果没有配置管理员列表，开发环境允许所有用户访问
  if (ADMIN_USER_IDS.length === 0) {
    if (process.env.NODE_ENV === 'production') {
      console.error('[Admin] 生产环境必须配置 ADMIN_USER_IDS 环境变量');
      res.status(503).json({ error: '管理员权限未配置' });
      return;
    }
    console.warn('[Admin] 警告: 未配置 ADMIN_USER_IDS，开发环境允许所有用户访问管理员接口');
    next();
    return;
  }
  
  if (!ADMIN_USER_IDS.includes(userId)) {
    console.warn(`[Admin] 用户 ${userId.substring(0, 8)}... 尝试访问管理员接口被拒绝`);
    res.status(403).json({ error: '无权限访问' });
    return;
  }
  
  next();
}

