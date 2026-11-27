import { generateAliyunSignature } from './aliyun-signature.js';

export type SmsPurpose = 'login' | 'privacy-reset';

export class SmsNotConfiguredError extends Error {
  constructor() {
    super('短信服务未配置');
    this.name = 'SmsNotConfiguredError';
  }
}

function smsConfig() {
  return {
    accessKeyId: process.env.ALIYUN_ACCESS_KEY_ID?.trim(),
    accessKeySecret: process.env.ALIYUN_ACCESS_KEY_SECRET?.trim(),
    signName: (process.env.ALIYUN_FUSION_SIGN_NAME || process.env.FUSION_SIGN_NAME)?.trim(),
    templateCode: (process.env.ALIYUN_FUSION_TEMPLATE_CODE || process.env.FUSION_TEMPLATE_CODE)?.trim(),
    loginSchemeName: process.env.ALIYUN_LOGIN_SMS_SCHEME_NAME?.trim(),
    privacyResetSchemeName: process.env.ALIYUN_PRIVACY_RESET_SMS_SCHEME_NAME?.trim(),
  };
}

export function isSmsConfigured(): boolean {
  const config = smsConfig();
  return Boolean(
    config.accessKeyId && config.accessKeySecret && config.signName && config.templateCode &&
    config.loginSchemeName && config.privacyResetSchemeName
  );
}

/** 开发验证码必须同时满足显式开发环境和显式开关，避免默认部署泄露登录码。 */
export function isDevelopmentSmsCodeEnabled(): boolean {
  return process.env.NODE_ENV === 'development' &&
    process.env.ENABLE_DEVELOPMENT_SMS_CODES === 'true';
}

/**
 * 发送阿里云短信验证码，并返回提供商生成的实际验证码。
 * smsSent 只表示提供商接受请求，不表示运营商已送达。
 */
export async function sendSmsVerificationCode(phone: string, purpose: SmsPurpose): Promise<string> {
  if (purpose !== 'login' && purpose !== 'privacy-reset') throw new Error('Invalid SMS purpose');
  const { accessKeyId, accessKeySecret, signName, templateCode, loginSchemeName, privacyResetSchemeName } = smsConfig();
  if (!accessKeyId || !accessKeySecret || !signName || !templateCode || !loginSchemeName || !privacyResetSchemeName) {
    throw new SmsNotConfiguredError();
  }

  // 不同用途必须使用不同 SchemeName，避免提供商侧后发送的验证码使另一用途失效。
  const schemeName = purpose === 'login' ? loginSchemeName : privacyResetSchemeName;
  const params: Record<string, string | number | boolean> = {
    PhoneNumber: phone,
    SignName: signName,
    TemplateCode: templateCode,
    TemplateParam: JSON.stringify({ code: '##code##', min: '5' }),
    CodeLength: 6,
    CodeType: 1,
    ValidTime: 300,
    ReturnVerifyCode: true,
  };
  params.SchemeName = schemeName;
  const { url, body, headers } = generateAliyunSignature(accessKeyId, accessKeySecret, 'SendSmsVerifyCode', params);
  const response = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
  const result = await response.json() as {
    Code?: string; Message?: string; Success?: boolean; Model?: { VerifyCode?: string | number };
  };
  const code = result.Model?.VerifyCode;
  if (!response.ok || result.Success === false || result.Code !== 'OK' || code === undefined || code === null || !/^\d{6}$/.test(String(code))) {
    throw new Error(result.Message || '短信验证码发送失败');
  }
  return String(code);
}
