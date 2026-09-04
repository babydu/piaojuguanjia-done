import express from "express";
import multer from "multer";
import crypto from "crypto";
import { getSupabaseClient } from "../storage/database/supabase-client.js";
import { generateToken, authMiddleware } from "../middleware/auth.js";
import { generateCode, storeCode, verifyCode } from "../services/verification-code.js";
import { logger, maskPhone, maskToken, maskUserId } from "../utils/logger.js";
import { globalStorage } from "../storage/global-storage.js";
import { getConfiguredStorageKey } from "../storage/storage-key.js";
import { loginLimiter, verificationCodeLimiter, uploadLimiter, fusionAuthLimiter } from "../middleware/rate-limit.js";
import { z } from "zod";

const router = express.Router();
const ALLOWED_AVATAR_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    callback(null, ALLOWED_AVATAR_TYPES.has(file.mimetype));
  },
});

const fusionTokenSchema = z.object({
  platform: z.enum(["Android", "iOS"]).default("Android"),
  durationSeconds: z.number().int().min(900).max(43200).default(3600),
});
const fusionVerifySchema = z.object({
  verifyToken: z.string().trim().min(1).max(4096),
});
const oneClickVerifySchema = z.object({
  token: z.string().trim().min(1).max(4096).optional(),
  verifyToken: z.string().trim().min(1).max(4096).optional(),
  operator: z.string().trim().max(64).optional(),
}).refine((value) => Boolean(value.token || value.verifyToken), {
  message: "token 不能为空",
});

// ============================================================
// 阿里云融合认证服务配置
// ============================================================

// 环境变量配置（支持扣子平台命名格式）
const ALIYUN_ACCESS_KEY_ID = (process.env.ALIYUN_ACCESS_KEY_ID || "").trim();
const ALIYUN_ACCESS_KEY_SECRET = (process.env.ALIYUN_ACCESS_KEY_SECRET || "").trim();
const ALIYUN_FUSION_SCHEME_CODE = (process.env.ALIYUN_FUSION_SCHEME_CODE || process.env.FUSION_SCHEME_CODE || "").trim();
const ALIYUN_FUSION_PACKAGE_NAME = (process.env.ALIYUN_FUSION_PACKAGE_NAME || process.env.APP_PACKAGE_NAME || "").trim();
const ALIYUN_FUSION_PACKAGE_SIGN = (process.env.ALIYUN_FUSION_PACKAGE_SIGN || process.env.APP_PACKAGE_SIGNATURE || "").trim();
const ALIYUN_FUSION_SIGN_NAME = (process.env.ALIYUN_FUSION_SIGN_NAME || process.env.FUSION_SIGN_NAME || "").trim();
const ALIYUN_FUSION_TEMPLATE_CODE = (process.env.ALIYUN_FUSION_TEMPLATE_CODE || process.env.FUSION_TEMPLATE_CODE || "").trim();

// 配置检查
const FUSION_AUTH_CONFIGURED = ALIYUN_ACCESS_KEY_ID && ALIYUN_ACCESS_KEY_SECRET && ALIYUN_FUSION_SCHEME_CODE;
const SMS_AUTH_CONFIGURED = FUSION_AUTH_CONFIGURED && ALIYUN_FUSION_SIGN_NAME && ALIYUN_FUSION_TEMPLATE_CODE;

if (FUSION_AUTH_CONFIGURED) {
  logger.info("[融合认证] 阿里云融合认证服务已配置");
  if (SMS_AUTH_CONFIGURED) {
    logger.info("[短信认证] 短信认证服务已配置（赠送签名）");
  } else {
    logger.warn("[短信认证] 提示: 未配置赠送签名/模板，请访问 https://dypns.console.aliyun.com/smsCertParamsConfig 获取");
  }
} else {
  logger.warn("[融合认证] 警告: 阿里云融合认证服务未完整配置");
}

// 短信服务配置：优先使用短信认证服务，否则本地模式
const SMS_PROVIDER = SMS_AUTH_CONFIGURED ? "fusion" : (process.env.SMS_PROVIDER || "local");
logger.info(`[短信] 当前短信服务提供商: ${SMS_PROVIDER}${SMS_AUTH_CONFIGURED ? "（短信认证-赠送签名）" : ""}`);

// 使用全局 S3 存储实例（已在 index.ts 启动时验证配置）
const storage = globalStorage;

// ============================================================
// 阿里云 OpenAPI 签名算法
// ============================================================

function generateAliyunSignature(
  accessKeyId: string,
  accessKeySecret: string,
  action: string,
  params: Record<string, any>
): { url: string; body: string; headers: Record<string, string> } {
  const endpoint = "dypnsapi.aliyuncs.com";
  const version = "2017-05-25";
  const timestamp = new Date().toISOString().replace(/\.\d{3}/, '');
  const nonce = crypto.randomUUID();

  const allParams: Record<string, any> = {
    Action: action,
    Version: version,
    Format: "JSON",
    AccessKeyId: accessKeyId,
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: nonce,
    Timestamp: timestamp,
    ...params
  };

  const canonicalizedQueryString = Object.keys(allParams)
    .sort()
    .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(allParams[key])}`)
    .join('&');

  const stringToSign = `POST&${encodeURIComponent('/')}&${encodeURIComponent(canonicalizedQueryString)}`;
  const signature = crypto.createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64');
  const body = `Signature=${encodeURIComponent(signature)}&${canonicalizedQueryString}`;

  return {
    url: `https://${endpoint}/`,
    body,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json'
    }
  };
}

// ============================================================
// 融合认证 - 获取鉴权Token
// ============================================================

router.post("/fusion/token", fusionAuthLimiter, async (req, res) => {
  try {
    const parsed = fusionTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "认证参数无效" });
    }
    const { platform, durationSeconds } = parsed.data;

    if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET || !ALIYUN_FUSION_SCHEME_CODE) {
      return res.status(500).json({ 
        error: "融合认证服务未配置",
        message: "请检查 ALIYUN_ACCESS_KEY_ID、ALIYUN_ACCESS_KEY_SECRET、ALIYUN_FUSION_SCHEME_CODE 环境变量"
      });
    }

    const params: Record<string, any> = {
      SchemeCode: ALIYUN_FUSION_SCHEME_CODE,
      Platform: platform,
      DurationSeconds: Math.min(Math.max(durationSeconds, 900), 43200)
    };

    if (platform === "Android") {
      if (!ALIYUN_FUSION_PACKAGE_NAME || !ALIYUN_FUSION_PACKAGE_SIGN) {
        return res.status(400).json({ 
          error: "Android 平台需要配置包名和签名",
          message: "请检查 ALIYUN_FUSION_PACKAGE_NAME 和 ALIYUN_FUSION_PACKAGE_SIGN 环境变量"
        });
      }
      params.PackageName = ALIYUN_FUSION_PACKAGE_NAME;
      params.PackageSign = ALIYUN_FUSION_PACKAGE_SIGN;
    }

    if (platform === "iOS") {
      const bundleId = process.env.ALIYUN_FUSION_BUNDLE_ID || ALIYUN_FUSION_PACKAGE_NAME;
      if (!bundleId) {
        return res.status(400).json({ 
          error: "iOS 平台需要配置 BundleId",
          message: "请检查 ALIYUN_FUSION_BUNDLE_ID 环境变量"
        });
      }
      params.BundleId = bundleId;
    }

    const { url, body, headers } = generateAliyunSignature(
      ALIYUN_ACCESS_KEY_ID,
      ALIYUN_ACCESS_KEY_SECRET,
      "GetFusionAuthToken",
      params
    );

    logger.info(`[融合认证] 获取鉴权Token: platform=${platform}`);

    const response = await fetch(url, { method: 'POST', headers, body });
    const result = await response.json() as any;

    if (result.Code === "OK" && result.Model) {
      return res.json({ success: true, authToken: result.Model, requestId: result.RequestId });
    } else {
      logger.error("[融合认证] 获取Token失败:", result);
      return res.status(400).json({ error: result.Message || "获取鉴权Token失败", code: result.Code });
    }
  } catch (error: any) {
    logger.error("[融合认证] 获取Token异常:", error.message);
    return res.status(500).json({ error: "获取鉴权Token失败" });
  }
});

// ============================================================
// 融合认证 - 验证Token获取手机号
// ============================================================

router.post("/fusion/verify", fusionAuthLimiter, async (req, res) => {
  try {
    const parsed = fusionVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "verifyToken 参数无效" });
    }
    const { verifyToken } = parsed.data;

    if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET) {
      return res.status(500).json({ error: "融合认证服务未配置" });
    }

    const { url, body, headers } = generateAliyunSignature(
      ALIYUN_ACCESS_KEY_ID,
      ALIYUN_ACCESS_KEY_SECRET,
      "VerifyWithFusionAuthToken",
      { VerifyToken: verifyToken }
    );

    logger.info(`[融合认证] 验证Token: ${maskToken(verifyToken)}`);

    const response = await fetch(url, { method: 'POST', headers, body });
    const result = await response.json() as any;

    if (result.Code === "OK" && result.Model?.VerifyResult === "PASS") {
      const phone = result.Model.PhoneNumber;
      
      const client = getSupabaseClient();
      const { data: existingUser, error: queryError } = await client
        .from("users")
        .select("*")
        .eq("phone", phone)
        .single();

      let user = existingUser;

      if (queryError) {
        logger.error("查询用户失败:", queryError);
        return res.status(500).json({ error: "登录失败" });
      }

      if (!existingUser) {
        const { data: newUser, error: createError } = await client
          .from("users")
          .insert({
            phone,
            member_level: "free",
            storage_used: 0,
            storage_limit: 1073741824,
            preferences: { ocrMode: "local", cloudBackup: false, allowPrivateCloudStorage: false }
          })
          .select()
          .single();

        if (createError) {
          logger.error("创建用户失败:", createError);
          return res.status(500).json({ error: "注册失败" });
        }
        user = newUser;
        console.log(`[融合认证] 新用户注册成功: ${user.id}`);
      }

      await client.from("users").update({ updated_at: new Date().toISOString() }).eq("id", user.id);

      // 生成 JWT token
      const token = generateToken(user.id);

      return res.json({
        success: true,
        token, // 返回 JWT token
        user: {
          id: user.id,
          phone: user.phone,
          memberLevel: user.memberLevel,
          storageUsed: user.storageUsed,
          storageLimit: user.storageLimit,
          preferences: user.preferences,
          avatar: user.avatarUrl || null
        },
        loginMethod: "fusion",
        phoneScore: result.Model.PhoneScore
      });
    } else {
      logger.error("[融合认证] Token验证失败:", result);
      return res.status(400).json({
        error: result.Message || "Token验证失败",
        code: result.Code,
        verifyResult: result.Model?.VerifyResult
      });
    }
  } catch (error: any) {
    logger.error("[融合认证] Token验证异常:", error.message);
    return res.status(500).json({ error: "Token验证失败" });
  }
});

// ============================================================
// 一键登录验证接口（前端兼容接口）
// 复用融合认证逻辑，但接受 token 参数名
// ============================================================

router.post("/verify-one-click", fusionAuthLimiter, async (req, res) => {
  try {
    const parsed = oneClickVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "token 不能为空" });
    }
    const { token, verifyToken, operator } = parsed.data;
    const actualToken = token || verifyToken;

    if (!actualToken) {
      return res.status(400).json({ error: "token 不能为空" });
    }

    if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET) {
      return res.status(500).json({ error: "融合认证服务未配置" });
    }

    const { url, body, headers } = generateAliyunSignature(
      ALIYUN_ACCESS_KEY_ID,
      ALIYUN_ACCESS_KEY_SECRET,
      "VerifyWithFusionAuthToken",
      { VerifyToken: actualToken }
    );

    logger.info(`[一键登录] 验证Token: ${maskToken(actualToken)} operator=${operator || 'unknown'}`);

    const response = await fetch(url, { method: 'POST', headers, body });
    const result = await response.json() as any;

    if (result.Code === "OK" && result.Model?.VerifyResult === "PASS") {
      const phone = result.Model.PhoneNumber;
      
      const client = getSupabaseClient();
      const { data: existingUser, error: queryError } = await client
        .from("users")
        .select("*")
        .eq("phone", phone)
        .single();

      let user = existingUser;

      if (queryError) {
        console.error("查询用户失败:", queryError);
        return res.status(500).json({ error: "登录失败" });
      }

      if (!existingUser) {
        const { data: newUser, error: createError } = await client
          .from("users")
          .insert({
            phone,
            member_level: "free",
            storage_used: 0,
            storage_limit: 1073741824,
            preferences: { ocrMode: "local", cloudBackup: false, allowPrivateCloudStorage: false }
          })
          .select()
          .single();

        if (createError) {
          logger.error("创建用户失败:", createError);
          return res.status(500).json({ error: "注册失败" });
        }
        user = newUser;
        logger.info(`[一键登录] 新用户注册成功: ${maskUserId(user.id)}`);
      }

      await client.from("users").update({ updated_at: new Date().toISOString() }).eq("id", user.id);

      // 生成 JWT token
      const jwtToken = generateToken(user.id);

      return res.json({
        success: true,
        token: jwtToken,
        user: {
          id: user.id,
          phone: user.phone,
          memberLevel: user.memberLevel,
          storageUsed: user.storageUsed,
          storageLimit: user.storageLimit,
          preferences: user.preferences,
          avatar: user.avatarUrl || null
        },
        loginMethod: "one-click",
        phoneScore: result.Model.PhoneScore
      });
    } else {
      logger.error("[一键登录] Token验证失败:", result);
      return res.status(400).json({
        error: result.Message || "Token验证失败",
        code: result.Code,
        verifyResult: result.Model?.VerifyResult
      });
    }
  } catch (error: any) {
    logger.error("[一键登录] Token验证异常:", error.message);
    return res.status(500).json({ error: "Token验证失败" });
  }
});

// ============================================================
// 融合认证 - 检查服务状态
// ============================================================

router.get("/fusion/status", async (req, res) => {
  const configured = !!(ALIYUN_ACCESS_KEY_ID && ALIYUN_ACCESS_KEY_SECRET && ALIYUN_FUSION_SCHEME_CODE);
  res.json({
    success: true,
    configured,
    platform: "Android"
  });
});

// ============================================================
// 发送验证码
// ============================================================

router.post("/send-code", verificationCodeLimiter, async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone) {
      return res.status(400).json({ error: "手机号不能为空" });
    }

    const phoneRegex = /^1[3-9]\d{9}$/;
    if (!phoneRegex.test(phone)) {
      return res.status(400).json({ error: "手机号格式不正确" });
    }

    const code = generateCode();
    storeCode(phone, code);

    // 根据短信服务提供商选择发送方式
    if (SMS_PROVIDER === "fusion") {
      return await sendSmsViaFusionAuth(phone, code, res);
    }
    
    // 本地模式（仅开发环境返回明文验证码）
    return sendLocalCode(phone, code, res);
  } catch (error) {
    logger.error("发送验证码失败:", error);
    // 验证码发送失败时，不返回明文验证码，仅返回错误信息
    res.status(500).json({ error: "发送验证码失败" });
  }
});

// ============================================================
// 本地验证码模式
// ============================================================

function sendLocalCode(phone: string, code: string, res: any) {
  // 安全考虑：仅开发环境返回明文验证码
  // 生产环境应通过真实短信发送验证码
  if (process.env.NODE_ENV !== 'production') {
    logger.debug(`[短信] 本地验证码模式`, { phone, code });
    return res.json({ success: true, message: "验证码已发送", _devCode: code });
  }
  // 生产环境不返回验证码
  return res.json({ success: true, message: "验证码已发送" });
}

// ============================================================
// 阿里云短信认证服务发送验证码
// ============================================================

async function sendSmsViaFusionAuth(phone: string, code: string, res: any) {
  if (!ALIYUN_ACCESS_KEY_ID || !ALIYUN_ACCESS_KEY_SECRET) {
    logger.warn("[短信] 阿里云 AccessKey 未配置，降级到本地验证码模式");
    return sendLocalCode(phone, code, res);
  }

  if (!ALIYUN_FUSION_SIGN_NAME || !ALIYUN_FUSION_TEMPLATE_CODE) {
    logger.warn("[短信] 赠送签名或模板未配置，降级到本地验证码模式");
    return sendLocalCode(phone, code, res);
  }

  try {
    const validTime = 5;
    const params: Record<string, any> = {
      PhoneNumber: phone,
      SignName: ALIYUN_FUSION_SIGN_NAME,
      TemplateCode: ALIYUN_FUSION_TEMPLATE_CODE,
      TemplateParam: JSON.stringify({ code: "##code##", min: String(validTime) }),
      CodeLength: 6,
      CodeType: 1,
      ValidTime: validTime * 60,
      ReturnVerifyCode: true
    };

    const { url, body, headers } = generateAliyunSignature(
      ALIYUN_ACCESS_KEY_ID,
      ALIYUN_ACCESS_KEY_SECRET,
      "SendSmsVerifyCode",
      params
    );

    logger.sensitive('[短信] 短信认证发送验证码', { phone });

    const response = await fetch(url, { method: 'POST', headers, body });
    const result = await response.json() as any;

    if (result.Code === "OK" && result.Model?.VerifyCode) {
      const smsVerifyCode = String(result.Model.VerifyCode);
      storeCode(phone, smsVerifyCode);
      logger.sensitive('[短信] 验证码已通过短信认证发送', { phone });
      return res.json({ success: true, message: "验证码已发送，请查收短信" });
    } else {
      logger.error("[短信] 短信认证发送失败:", result);
      return sendLocalCode(phone, code, res);
    }
  } catch (error: any) {
    logger.error("[短信] 短信认证发送异常:", error.message);
    return sendLocalCode(phone, code, res);
  }
}

// ============================================================
// 登录/注册
// ============================================================

router.post("/login", loginLimiter, async (req, res) => {
  try {
    const { phone, code } = req.body;

    if (!phone || !code) {
      return res.status(400).json({ error: "手机号和验证码不能为空" });
    }

    // 使用共享验证码服务验证
    const { valid, error } = verifyCode(phone, code);
    if (!valid) {
      return res.status(400).json({ error: error || "验证码错误" });
    }

    const client = getSupabaseClient();
    const { data: existingUser, error: queryError } = await client
      .from("users")
      .select("*")
      .eq("phone", phone)
      .single();

    if (queryError && queryError.code !== "PGRST116") {
      logger.error("查询用户失败:", queryError);
      return res.status(500).json({ error: "登录失败" });
    }

    let user = existingUser;

    if (!existingUser) {
      // 简单的手机号验证
      if (!phone || !/^1[3-9]\d{9}$/.test(phone)) {
        return res.status(400).json({ error: "手机号格式不正确" });
      }

      const { data: newUser, error: createError } = await client
        .from("users")
        .insert({
          phone,
          member_level: "free",
          storage_used: 0,
          storage_limit: 1073741824,
          preferences: { ocrMode: "local", cloudBackup: false, allowPrivateCloudStorage: false }
        })
        .select()
        .single();

      if (createError) {
        logger.error("创建用户失败:", createError);
        return res.status(500).json({ error: "注册失败" });
      }
      user = newUser;
    }

    await client.from("users").update({ updated_at: new Date().toISOString() }).eq("id", user.id);

    // 生成 JWT token
    const token = generateToken(user.id);

    res.json({
      success: true,
      token, // 返回 JWT token
      user: {
        id: user.id,
        phone: user.phone,
        memberLevel: user.memberLevel,
        storageUsed: user.storageUsed,
        storageLimit: user.storageLimit,
        preferences: user.preferences,
        avatar: user.avatarUrl || null
      }
    });
  } catch (error) {
    logger.error("登录失败:", error);
    res.status(500).json({ error: "登录失败" });
  }
});

// ============================================================
// 获取用户信息
// ============================================================

router.get("/me", authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;

    const client = getSupabaseClient();
    const { data: user, error } = await client
      .from("users")
      .select("*")
      .eq("id", userId)
      .single();

    if (error || !user) {
      return res.status(401).json({ error: "用户不存在" });
    }

    // 如果有 avatar_key，动态生成签名 URL（避免预签名 URL 过期）
    let avatarUrl = null;
    const avatarKey = getConfiguredStorageKey(user.avatarUrl);
    if (avatarKey) {
      try {
        avatarUrl = await storage.generatePresignedUrl({
          key: avatarKey,
          expireTime: 2592000, // 30天有效期，解决后续打开 App 头像为空的问题
        });
      } catch (urlError) {
        logger.warn("生成头像签名 URL 失败:", urlError);
        // 签名失败时返回 null，不阻塞用户信息获取
      }
    }

    res.json({
      success: true,
      user: {
        id: user.id,
        phone: user.phone,
        memberLevel: user.memberLevel,
        storageUsed: user.storageUsed,
        storageLimit: user.storageLimit,
        preferences: user.preferences,
        avatar: avatarUrl
      }
    });
  } catch (error) {
    logger.error("获取用户信息失败:", error);
    res.status(500).json({ error: "获取用户信息失败" });
  }
});

// ============================================================
// 上传头像
// ============================================================

router.post("/avatar", authMiddleware, uploadLimiter, upload.single("avatar"), async (req, res) => {
  try {
    const userId = req.userId;

    if (!req.file) {
      return res.status(400).json({ error: "请选择图片" });
    }

    // 生成唯一的文件 key
    const safeOriginalName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const key = `avatars/${userId}/${Date.now()}_${safeOriginalName}`;
    
    // 上传到对象存储，获取 fileKey（不是预签名 URL）
    const uploadedFileKey = await storage.uploadFile({
      fileContent: req.file.buffer,
      fileName: key,
      contentType: req.file.mimetype,
    });
    const fileKey = getConfiguredStorageKey(uploadedFileKey);
    if (!fileKey) throw new Error("对象存储返回了无效的文件 key");

    // 只存储 avatar_key（不存储预签名 URL，避免过期）
    const client = getSupabaseClient();
    const { error: updateError } = await client
      .from("users")
      .update({ avatar_url: fileKey, updated_at: new Date().toISOString() })
      .eq("id", userId);

    if (updateError) {
      console.error("更新头像失败:", updateError);
      return res.status(500).json({ error: "更新头像失败" });
    }

    // 动态生成签名 URL 返回给客户端（短期有效）
    const avatarUrl = await storage.generatePresignedUrl({
      key: fileKey,
      expireTime: 86400, // 24小时有效期
    });

    res.json({ success: true, avatarUrl });
  } catch (error) {
    console.error("上传头像失败:", error);
    res.status(500).json({ error: "上传头像失败" });
  }
});

export default router;
