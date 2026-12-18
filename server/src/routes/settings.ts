import express, { type Request, type Response } from "express";
import { z } from "zod";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { generateCode, storeCode, verifyCode } from "../services/verification-code.js";
import { isSmsConfigured, isDevelopmentSmsCodeEnabled, sendSmsVerificationCode } from "../services/sms.js";
import { mergeUserPreferences } from "../services/user-preferences.js";
import { authMiddleware, getAuthenticatedUserId } from "../middleware/auth.js";
import { passwordResetLimiter, privacyPasswordLimiter, verificationCodeLimiter } from "../middleware/rate-limit.js";
import { issuePrivacyAccessToken } from "../services/privacy-access.js";
import { parseFieldDefinitions, TicketFieldValidationError } from "../services/ticket-fields.js";
import crypto from "crypto";
import { logger, maskPhone } from "../utils/logger.js";

const router = express.Router();
const preferencesSchema = z.object({
  ocrMode: z.enum(["local", "cloud", "cloud-first"]).optional(),
  cloudBackup: z.boolean().optional(),
  cloudOcrEnabled: z.boolean().optional(),
  allowPrivateCloudStorage: z.boolean().optional(),
  aiServiceEnabled: z.boolean().optional(),
  theme: z.string().trim().max(32).optional(),
  ticketFieldDefinitions: z.unknown().optional(),
});

// 加密函数（用于隐私箱密码）- 使用 PBKDF2 算法增强安全性
// 注意：生产环境应配置 PRIVACY_SECRET 环境变量
function encryptPassword(password: string | undefined): string | null {
  if (!password) {
    return null;
  }
  
  // 环境变量中必须配置隐私密钥，否则拒绝处理
  const secret = process.env.PRIVACY_SECRET;
  if (!secret) {
    console.error("[安全] 严重：PRIVACY_SECRET 环境变量未配置，密码加密被拒绝");
    return null;
  }
  
  // 使用 PBKDF2 + SHA256，增加计算成本
  const salt = crypto.randomBytes(16).toString('hex');
  const iterations = 100000;
  const keyLength = 64;
  
  const hash = crypto.pbkdf2Sync(password, secret + salt, iterations, keyLength, 'sha256').toString('hex');
  
  // 返回格式：salt$iterations$hash（标准密码哈希格式）
  return `${salt}$${iterations}$${hash}`;
}

/**
 * 验证密码哈希（使用 PBKDF2 算法）
 */
function verifyPasswordHash(password: string, storedHash: string): boolean {
  if (!password || !storedHash) {
    return false;
  }
  
  const secret = process.env.PRIVACY_SECRET;
  if (!secret) {
    console.error("[安全] 严重：PRIVACY_SECRET 环境变量未配置，密码验证被拒绝");
    return false;
  }
  
  try {
    // 解析存储的哈希格式
    const parts = storedHash.split('$');
    if (parts.length !== 3) {
      return false;
    }
    
    const [salt, iterationsStr, hash] = parts;
    const iterations = parseInt(iterationsStr, 10);
    const keyLength = 64;
    
    // 使用相同的参数重新计算哈希
    const computedHash = crypto.pbkdf2Sync(password, secret + salt, iterations, keyLength, 'sha256').toString('hex');
    
    return crypto.timingSafeEqual(Buffer.from(computedHash), Buffer.from(hash));
  } catch {
    return false;
  }
}

/**
 * 获取用户设置
 * GET /api/v1/settings
 */
router.get("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();
    const { data: user, error } = await client
      .from("users")
      .select("preferences, member_level, member_expired_at, trial_used, privacy_password, password_hint")
      .eq("id", userId)
      .single();

    if (error || !user) {
      return res.status(404).json({ error: "用户不存在" });
    }

    // 计算是否是专业版用户（包括正式版和试用版，且未过期）
    const now = new Date();
    const isPro = (user.memberLevel === 'pro' || user.memberLevel === 'trial') && 
                  (!user.memberExpiredAt || new Date(user.memberExpiredAt) > now);

    // 兼容前端期望的格式：{ success: true, settings: { preferences: {...}, memberLevel: ..., privacy: {...} } }
    res.json({
      success: true,
      settings: {
        preferences: user.preferences || {},
        memberLevel: user.memberLevel,
        memberExpiredAt: user.memberExpiredAt,
        trialUsed: user.trialUsed,
        isPro, // 返回计算后的专业版状态
        privacy: {
          hasPassword: !!user.privacyPassword,
          passwordHint: user.passwordHint || null,
          e2ee: false,
          cloudStorage: "server-managed",
          notice: "当前云私密票据不是端到端加密，服务端可读取内容",
        },
      },
      // 同时保留扁平结构以兼容旧代码
      preferences: user.preferences || {},
      memberLevel: user.memberLevel,
      memberExpiredAt: user.memberExpiredAt,
      trialUsed: user.trialUsed,
      isPro,
    });
  } catch (error) {
    console.error("获取设置失败:", error);
    res.status(500).json({ error: "获取设置失败" });
  }
});

/**
 * 更新用户偏好设置（兼容路由）
 * PUT /api/v1/settings/preferences
 * Body: { ocrMode?, cloudBackup?, cloudOcrEnabled?, allowPrivateCloudStorage?, aiServiceEnabled?, theme? }
 */
router.put("/preferences", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "偏好设置参数无效" });
    const { ocrMode, cloudBackup, cloudOcrEnabled, allowPrivateCloudStorage, aiServiceEnabled, theme, ticketFieldDefinitions } = parsed.data;
    let normalizedFieldDefinitions;
    try {
      normalizedFieldDefinitions = ticketFieldDefinitions !== undefined
        ? parseFieldDefinitions(ticketFieldDefinitions)
        : undefined;
    } catch (error) {
      if (error instanceof TicketFieldValidationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }

    const newPreferences = await mergeUserPreferences(userId, {
      ...(ocrMode && { ocrMode }),
      ...(cloudBackup !== undefined && { cloudBackup }),
      ...(cloudOcrEnabled !== undefined && { cloudOcrEnabled }),
      ...(allowPrivateCloudStorage !== undefined && { allowPrivateCloudStorage }),
      ...(aiServiceEnabled !== undefined && { aiServiceEnabled }),
      ...(theme && { theme }),
      ...(normalizedFieldDefinitions !== undefined && { ticketFieldDefinitions: normalizedFieldDefinitions }),
    });

    res.json({ success: true, preferences: newPreferences });
  } catch (error) {
    console.error("更新设置失败:", error);
    res.status(500).json({ error: "更新设置失败" });
  }
});

/**
 * 更新用户偏好设置
 * PUT /api/v1/settings
 * Body: { ocrMode?, cloudBackup?, cloudOcrEnabled?, allowPrivateCloudStorage?, aiServiceEnabled?, theme? }
 */
router.put("/", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "偏好设置参数无效" });
    const { ocrMode, cloudBackup, cloudOcrEnabled, allowPrivateCloudStorage, aiServiceEnabled, theme, ticketFieldDefinitions } = parsed.data;
    let normalizedFieldDefinitions;
    try {
      normalizedFieldDefinitions = ticketFieldDefinitions !== undefined
        ? parseFieldDefinitions(ticketFieldDefinitions)
        : undefined;
    } catch (error) {
      if (error instanceof TicketFieldValidationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }

    const newPreferences = await mergeUserPreferences(userId, {
      ...(ocrMode && { ocrMode }),
      ...(cloudBackup !== undefined && { cloudBackup }),
      ...(cloudOcrEnabled !== undefined && { cloudOcrEnabled }),
      ...(allowPrivateCloudStorage !== undefined && { allowPrivateCloudStorage }),
      ...(aiServiceEnabled !== undefined && { aiServiceEnabled }),
      ...(theme && { theme }),
      ...(normalizedFieldDefinitions !== undefined && { ticketFieldDefinitions: normalizedFieldDefinitions }),
    });

    res.json({ success: true, preferences: newPreferences });
  } catch (error) {
    console.error("更新设置失败:", error);
    res.status(500).json({ error: "更新设置失败" });
  }
});

/**
 * 更新存储用量
 * PUT /api/v1/settings/storage
 * Body: { storageUsed: number }
 * 
 * 安全说明：此接口允许客户端更新存储用量，但设置了上限保护：
 * 1. 最大值限制为 1TB (1099511627776 bytes)
 * 2. 不允许设置为负数
 * 3. 如果客户端传的值超过限制，使用最大值
 * 4. 仅记录变更日志，不记录敏感数据
 */
router.put("/storage", authMiddleware, async (req: Request, res: Response) => {
  res.status(403).json({ error: "存储用量由服务端上传记录统一计算" });
});

/**
 * 设置/修改隐私箱密码（兼容路由）
 * POST /api/v1/settings/privacy-password
 * Body: { password: string, oldPassword?: string, passwordHint?: string }
 * - 设置新密码：password, passwordHint?
 * - 修改密码：password, oldPassword, passwordHint?
 */
router.post("/privacy-password", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { password, oldPassword, passwordHint } = req.body;

    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      return res.status(400).json({ error: "密码长度需为12-128位" });
    }

    // 提示语长度限制
    if (passwordHint && passwordHint.length > 100) {
      return res.status(400).json({ error: "密码提示语最长100个字符" });
    }

    const client = getSupabaseClient();

    // 获取用户信息
    const { data: user } = await client
      .from("users")
      .select("privacy_password")
      .eq("id", userId)
      .single();

    if (!user) {
      return res.status(401).json({ error: "用户不存在" });
    }

    // 如果数据库中已有密码，需要验证旧密码
    if (user.privacyPassword) {
      if (!oldPassword) {
        return res.status(400).json({ error: "请输入当前密码" });
      }

      // 使用安全的密码验证函数
      const isValid = verifyPasswordHash(oldPassword, user.privacyPassword);
      if (!isValid) {
        return res.status(400).json({ error: "当前密码错误" });
      }
    }

    const hashedPassword = encryptPassword(password);
    
    // 确保新密码哈希不为 null
    if (!hashedPassword) {
      return res.status(500).json({ error: "密码加密失败" });
    }

    const { error } = await client
      .from("users")
      .update({ 
        privacy_password: hashedPassword,
        password_hint: passwordHint || null,
      })
      .eq("id", userId);

    if (error) {
      console.error("设置隐私箱密码失败:", error);
      return res.status(500).json({ error: "设置隐私箱密码失败" });
    }

    res.json({ success: true, message: user.privacyPassword ? "密码修改成功" : "密码设置成功" });
  } catch (error) {
    console.error("设置隐私箱密码失败:", error);
    res.status(500).json({ error: "设置隐私箱密码失败" });
  }
});

/**
 * 验证隐私箱密码
 * POST /api/v1/settings/privacy-password/verify
 * Body: { password: string }
 */
router.post("/privacy-password/verify", authMiddleware, privacyPasswordLimiter, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { password } = req.body;

    if (typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ error: "请输入密码" });
    }

    const client = getSupabaseClient();

    const { data: user } = await client
      .from("users")
      .select("privacy_password, password_hint")
      .eq("id", userId)
      .single();

    if (!user?.privacyPassword) {
      return res.status(400).json({ 
        error: "您还未设置隐私箱密码",
        needSetup: true  // 标识需要设置密码
      });
    }

    // 使用安全的密码验证函数
    const isValid = verifyPasswordHash(password, user.privacyPassword);

    res.json({ 
      success: true, 
      valid: isValid,
      message: isValid ? "验证成功" : "密码错误",
      privacyToken: isValid ? issuePrivacyAccessToken(userId) : undefined,
      passwordHint: !isValid ? user.passwordHint : undefined, // 验证失败时返回提示语
    });
  } catch (error) {
    console.error("验证隐私箱密码失败:", error);
    res.status(500).json({ error: "验证隐私箱密码失败" });
  }
});

/**
 * 发送隐私箱密码重置验证码
 * POST /api/v1/settings/privacy-password/send-reset-code
 * Body: {}
 * 注意：此接口需要用户已登录，验证码发送到用户绑定的手机号
 */
router.post("/privacy-password/send-reset-code", authMiddleware, verificationCodeLimiter, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();

    // 获取用户信息
    const { data: user } = await client
      .from("users")
      .select("phone")
      .eq("id", userId)
      .single();

    if (!user) {
      return res.status(401).json({ error: "用户不存在" });
    }

    if (!user.phone) {
      return res.status(400).json({ error: "您还未绑定手机号，请先绑定手机号" });
    }

    const smsConfigured = isSmsConfigured();
    if (!smsConfigured && !isDevelopmentSmsCodeEnabled()) {
      return res.status(503).json({ error: "短信服务未配置，无法发送隐私箱重置验证码" });
    }

    const code = smsConfigured ? await sendSmsVerificationCode(user.phone, "privacy-reset") : generateCode();
    storeCode(user.phone, code, "privacy-reset");

    if (!smsConfigured) {
      logger.debug(`[隐私箱] 开发模式重置验证码已生成，短信未发送`, { phone: maskPhone(user.phone) });
      return res.json({
        success: true,
        message: "开发模式：短信未发送，验证码仅保存在本地",
        provider: "local-development",
        smsSent: false,
        _devCode: code,
      });
    }
    res.json({ success: true, message: "验证码已发送，请查收短信", smsSent: true });
  } catch (error) {
    console.error("发送重置验证码失败:", error);
    res.status(500).json({ error: "发送验证码失败" });
  }
});

/**
 * 重置隐私箱密码（通过手机验证码验证身份）
 * POST /api/v1/settings/privacy-password/reset
 * Body: { newPassword, passwordHint?, verifyCode }
 * 注意：此接口需要用户已登录，需要短信验证码验证身份
 */
router.post("/privacy-password/reset", authMiddleware, passwordResetLimiter, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    // 注意：变量名 smsCode 是为了避免与导入的 verifyCode 函数冲突
    const { newPassword, passwordHint, verifyCode: smsCode } = req.body;

    // 验证短信验证码
    if (!smsCode) {
      return res.status(400).json({ error: "请输入短信验证码" });
    }

    if (!newPassword || newPassword.length < 4) {
      return res.status(400).json({ error: "密码长度至少4位" });
    }

    // 提示语长度限制
    if (passwordHint && passwordHint.length > 100) {
      return res.status(400).json({ error: "密码提示语最长100个字符" });
    }

    const client = getSupabaseClient();

    // 检查会员权限并获取手机号
    const { data: user } = await client
      .from("users")
      .select("phone")
      .eq("id", userId)
      .single();

    if (!user) {
      return res.status(401).json({ error: "用户不存在" });
    }

    if (!user.phone) {
      return res.status(400).json({ error: "您还未绑定手机号" });
    }

    // 使用共享验证码服务验证
    const { valid, error: verifyError } = verifyCode(user.phone, smsCode, "privacy-reset");
    if (!valid) {
      return res.status(400).json({ error: verifyError || "验证码错误" });
    }

    const hashedPassword = encryptPassword(newPassword);
    
    // 确保新密码哈希不为 null
    if (!hashedPassword) {
      return res.status(500).json({ error: "密码加密失败" });
    }

    const { error } = await client
      .from("users")
      .update({ 
        privacy_password: hashedPassword,
        password_hint: passwordHint || null,
      })
      .eq("id", userId);

    if (error) {
      console.error("重置隐私箱密码失败:", error);
      return res.status(500).json({ error: "重置隐私箱密码失败" });
    }

    res.json({ success: true, message: "隐私箱密码重置成功" });
  } catch (error) {
    console.error("重置隐私箱密码失败:", error);
    res.status(500).json({ error: "重置隐私箱密码失败" });
  }
});

/**
 * 设置生物识别开关
 * PUT /api/v1/settings/biometric
 * Body: { enabled: boolean }
 */
router.put("/biometric", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { enabled } = req.body;

    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: "enabled 必须是布尔值" });
    }

    const client = getSupabaseClient();
    const { error } = await client
      .from("users")
      .update({ biometric_enabled: enabled })
      .eq("id", userId);

    if (error) {
      console.error("更新生物识别设置失败:", error);
      return res.status(500).json({ error: "更新生物识别设置失败" });
    }

    res.json({ success: true });
  } catch (error) {
    console.error("更新生物识别设置失败:", error);
    res.status(500).json({ error: "更新生物识别设置失败" });
  }
});

/**
 * 获取隐私政策
 * GET /api/v1/settings/privacy-policy
 */
router.get("/privacy-policy", async (req: Request, res: Response) => {
  res.json({
    success: true,
    content: "隐私政策内容...",
  });
});

/**
 * 获取用户协议
 * GET /api/v1/settings/terms-of-service
 */
router.get("/terms-of-service", async (req: Request, res: Response) => {
  res.json({
    success: true,
    content: "用户协议内容...",
  });
});

/**
 * 获取通知设置
 * GET /api/v1/settings/notifications
 */
router.get("/notifications", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);

    const client = getSupabaseClient();
    const { data: user } = await client
      .from("users")
      .select("preferences")
      .eq("id", userId)
      .single();

    const preferences = (user?.preferences as any) || {};
    
    res.json({
      success: true,
      notifications: preferences.notifications || {
        expiryReminder: true,
        newFeatures: true,
        marketing: false,
      },
    });
  } catch (error) {
    console.error("获取通知设置失败:", error);
    res.status(500).json({ error: "获取通知设置失败" });
  }
});

/**
 * 更新通知设置
 * PUT /api/v1/settings/notifications
 * Body: { expiryReminder?, newFeatures?, marketing? }
 */
router.put("/notifications", authMiddleware, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { expiryReminder, newFeatures, marketing } = req.body;

    const client = getSupabaseClient();

    // 获取当前偏好设置
    const { data: user } = await client
      .from("users")
      .select("preferences")
      .eq("id", userId)
      .single();

    const currentPreferences = (user?.preferences as any) || {};
    const currentNotifications = currentPreferences.notifications || {};

    // 合并新的通知设置
    const newNotifications = {
      ...currentNotifications,
      ...(expiryReminder !== undefined && { expiryReminder }),
      ...(newFeatures !== undefined && { newFeatures }),
      ...(marketing !== undefined && { marketing }),
    };

    const newPreferences = {
      ...currentPreferences,
      notifications: newNotifications,
    };

    const { error } = await client
      .from("users")
      .update({ preferences: newPreferences })
      .eq("id", userId);

    if (error) {
      console.error("更新通知设置失败:", error);
      return res.status(500).json({ error: "更新通知设置失败" });
    }

    res.json({ success: true, notifications: newNotifications });
  } catch (error) {
    console.error("更新通知设置失败:", error);
    res.status(500).json({ error: "更新通知设置失败" });
  }
});

export default router;
