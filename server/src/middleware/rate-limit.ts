/**
 * 速率限制中间件
 * 防止暴力破解、DDoS 攻击和 API 滥用
 */

import rateLimit from 'express-rate-limit';
import type { RequestHandler } from 'express';

/**
 * 通用 API 速率限制
 * 15分钟内最多100次请求
 */
export const apiLimiter: RequestHandler = rateLimit({
  windowMs: 15 * 60 * 1000, // 15分钟
  max: 100, // 每个IP最多100次请求
  message: {
    success: false,
    error: '请求过于频繁，请稍后再试',
  },
  standardHeaders: true, // 返回 RateLimit-* 头部
  legacyHeaders: false, // 禁用 X-RateLimit-* 头部
});

/**
 * 登录接口速率限制
 * 15分钟内最多5次尝试
 */
export const loginLimiter: RequestHandler = rateLimit({
  windowMs: 15 * 60 * 1000, // 15分钟
  max: 5, // 每个IP最多5次登录尝试
  message: {
    success: false,
    error: '登录尝试次数过多，请15分钟后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 注册接口速率限制
 * 1小时内最多3次注册
 */
export const registerLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 60 * 1000, // 1小时
  max: 3, // 每个IP最多3次注册
  message: {
    success: false,
    error: '注册次数过多，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 验证码发送速率限制
 * 1分钟内最多1次
 */
export const verificationCodeLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: 1, // 每分钟最多1次
  message: {
    success: false,
    error: '验证码发送过于频繁，请1分钟后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * OCR 接口速率限制
 * 1分钟内最多10次
 */
export const ocrLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: 10, // 每分钟最多10次
  message: {
    success: false,
    error: 'OCR 请求过于频繁，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 标签推荐专用限流：认证后按用户 ID 计数，每分钟最多 5 次。
 * express-rate-limit 默认是单进程内存存储，不能作为多实例强保证；
 * 跨实例配额由 OCR 路由中的数据库原子计数负责。
 */
export const suggestTagsLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  keyGenerator: (req) => req.userId || 'anonymous',
  message: {
    success: false,
    error: '标签推荐请求过于频繁，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 文件上传速率限制
 * 1分钟内最多5次
 */
export const uploadLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000, // 1分钟
  max: 5, // 每分钟最多5次
  message: {
    success: false,
    error: '上传请求过于频繁，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 隐私箱密码验证速率限制
 * 15分钟内最多5次尝试
 */
export const privacyPasswordLimiter: RequestHandler = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: {
    success: false,
    error: '隐私箱密码尝试次数过多，请15分钟后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 融合认证接口速率限制
 * 防止第三方认证服务被未授权请求消耗
 */
export const fusionAuthLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  message: {
    success: false,
    error: '认证请求过于频繁，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 密码重置速率限制
 * 1小时内最多3次
 */
export const passwordResetLimiter: RequestHandler = rateLimit({
  windowMs: 60 * 60 * 1000, // 1小时
  max: 3,
  message: {
    success: false,
    error: '密码重置请求过于频繁，请稍后再试',
  },
  standardHeaders: true,
  legacyHeaders: false,
});
