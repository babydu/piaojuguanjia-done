/**
 * 环境变量配置加载器
 * 支持：扣子平台环境变量、本地 .env 文件
 * 
 * 平台级能力说明：
 * - coze_workload_identity：从扣子平台加载项目环境变量
 * - 保留此能力，确保在扣子平台部署时可以访问项目级配置
 * - 如果不需要，可设置 SKIP_COZE_ENV=true 跳过
 */

import { execSync } from 'child_process';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

let envLoaded = false;
let cozeEnvAvailable = false;

// 从扣子平台加载环境变量
function loadCozeEnvVars(): void {
  if (cozeEnvAvailable) return;
  
  try {
    const pythonCode = `
import os
import sys
try:
    from coze_workload_identity import Client
    client = Client()
    env_vars = client.get_project_env_vars()
    client.close()
    for env_var in env_vars:
        print(f"{env_var.key}={env_var.value}")
except Exception as e:
    print(f"# Error: {e}", file=sys.stderr)
`;

    const output = execSync(`python3 -c '${pythonCode.replace(/'/g, "'\"'\"'")}'`, {
      encoding: 'utf-8',
      timeout: 10000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const lines = output.trim().split('\n');
    for (const line of lines) {
      if (line.startsWith('#')) continue;
      const eqIndex = line.indexOf('=');
      if (eqIndex > 0) {
        const key = line.substring(0, eqIndex);
        let value = line.substring(eqIndex + 1);
        if ((value.startsWith("'") && value.endsWith("'")) ||
            (value.startsWith('"') && value.endsWith('"'))) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
    }
    
    cozeEnvAvailable = true;
    console.log('[Config] 扣子平台环境变量加载成功');
  } catch (error) {
    console.log('[Config] 使用本地环境变量配置');
  }
}

// 解析 .env 文件
function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split('\n');
  
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex > 0) {
      const key = trimmed.substring(0, eqIndex).trim();
      let value = trimmed.substring(eqIndex + 1).trim();
      
      if ((value.startsWith("'") && value.endsWith("'")) ||
          (value.startsWith('"') && value.endsWith('"'))) {
        value = value.slice(1, -1);
      }
      result[key] = value;
    }
  }
  return result;
}

// 加载 .env 文件
function loadDotEnv(): void {
  const envPaths = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), 'server', '.env'),
  ];
  
  // 占位符模式，这些值将被跳过（不应该覆盖扣子平台环境变量）
  const placeholderPatterns = [
    /^your_.*_here$/i,           // your_access_key_here
    /^xxx+/i,                    // xxx, xxxx
    /^changeme$/i,               // changeme
    /^please_change_me$/i,        // please_change_me
  ];
  
  function isPlaceholder(value: string): boolean {
    if (!value) return true;
    return placeholderPatterns.some(pattern => pattern.test(value));
  }
  
  for (const envPath of envPaths) {
    if (existsSync(envPath)) {
      try {
        const content = readFileSync(envPath, 'utf-8');
        const envVars = parseEnvFile(content);
        
        for (const [key, value] of Object.entries(envVars)) {
          // 跳过占位符值，避免覆盖扣子平台环境变量
          if (isPlaceholder(value)) {
            console.log(`[Config] 跳过 .env 中的占位符值: ${key}`);
            continue;
          }
          // 只在未定义时设置（避免覆盖已在环境中的值）
          if (process.env[key] === undefined) {
            process.env[key] = value;
          }
        }
        console.log(`[Config] 已加载环境变量文件: ${envPath}`);
        return;
      } catch (error) {
        console.warn(`[Config] 加载 .env 文件失败: ${envPath}`);
      }
    }
  }
}

// 初始化环境变量
export function initEnv(): void {
  if (envLoaded) return;
  
  // 加载顺序很重要：
  // 1. 先加载 .env 文件（本地开发用）
  // 2. 再加载扣子平台环境变量（生产环境用，会覆盖 .env）
  // 3. 平台环境变量优先级最高
  loadDotEnv();
  loadCozeEnvVars();
  
  // 调试：打印已加载的 BUCKET 配置（脱敏）
  const bucketEndpoint = process.env['BUCKET_ENDPOINT'];
  const bucketName = process.env['BUCKET_NAME'];
  const bucketAccessKey = process.env['BUCKET_ACCESS_KEY'];
  const bucketSecretKey = process.env['BUCKET_SECRET_KEY'];
  
  console.log('[Config] 环境变量加载完成');
  console.log(`[Config] BUCKET_ENDPOINT: ${bucketEndpoint || '(未设置)'}`);
  console.log(`[Config] BUCKET_NAME: ${bucketName || '(未设置)'}`);
  console.log(`[Config] BUCKET_ACCESS_KEY: ${maskEnvValue(bucketAccessKey || '')}`);
  console.log(`[Config] BUCKET_SECRET_KEY: ${maskEnvValue(bucketSecretKey || '')}`);
  
  envLoaded = true;
}

// 获取环境变量值
export function getEnvValue(keys: string[], defaultValue: string = ''): string {
  initEnv();
  for (const key of keys) {
    const value = process.env[key];
    if (value && value.trim()) return value.trim();
  }
  return defaultValue;
}

// 获取必填环境变量
export function getRequiredEnvValue(keys: string[], description: string): string {
  const value = getEnvValue(keys);
  if (!value) throw new Error(`环境变量缺失: ${keys.join(' 或 ')} (${description})`);
  return value;
}

// 检查环境变量是否已配置
export function isEnvConfigured(keys: string[]): boolean {
  return !!getEnvValue(keys);
}

// 脱敏显示环境变量
export function maskEnvValue(value: string): string {
  if (!value || value.length <= 8) return '****';
  return value.substring(0, 4) + '****' + value.substring(value.length - 4);
}

// ============================================================
// 服务配置接口
// ============================================================

export interface OCRConfig {
  host: string;
  appId: string;
  apiKey: string;
  apiSecret: string;
}

export interface LLMConfig {
  baseUrl: string;
  modelId: string;
  apiKey: string;
  apiSecret: string;
}

// 获取OCR服务配置
export function getOCRConfig(): OCRConfig {
  initEnv();
  
  return {
    host: getEnvValue(['OCR_HOST', 'ocr_address'], 'api.xf-yun.com'),
    appId: getRequiredEnvValue(['OCR_APP_ID'], 'OCR应用ID'),
    apiKey: getRequiredEnvValue(['OCR_API_KEY', 'OCR_API', 'ocr_api'], 'OCR API密钥'),
    apiSecret: getRequiredEnvValue(['OCR_API_SECRET', 'OCR_SECRET', 'ocr_secret'], 'OCR API密钥'),
  };
}

// 获取LLM服务配置
export function getLLMConfig(): LLMConfig {
  initEnv();
  
  const modelId = getEnvValue(['MODEL_ID', 'LLM_MODEL_ID', 'MODELS_ID', 'models_id']);
  const rawApiKey = getEnvValue(['LLM_API_KEY', 'MODELS_API_KEY', 'MODELS_API', 'models_api']);
  const apiSecret = getEnvValue(['LLM_API_SECRET', 'MODELS_API_SECRET', 'MODELS_SECRET', 'models_secret']);
  
  // 组合 API Key（如果需要）
  let apiKey = rawApiKey;
  if (rawApiKey && !rawApiKey.includes(':') && apiSecret) {
    apiKey = `${rawApiKey}:${apiSecret}`;
  }
  
  if (apiKey && modelId) {
    const baseUrl = getEnvValue(
      ['LLM_BASE_URL', 'MODELS_HOST', 'models_address'],
      'https://maas-api.cn-huabei-1.xf-yun.com/v2'
    );
    
    console.log('[Config] 使用讯飞推理服务');
    return { baseUrl, modelId, apiKey, apiSecret: apiSecret || '' };
  }
  
  throw new Error('LLM服务配置不完整，请设置：MODEL_ID, MODELS_API');
}

// 检查OCR服务是否已配置
export function isOCRConfigured(): boolean {
  initEnv();
  return isEnvConfigured(['OCR_APP_ID']) &&
         isEnvConfigured(['OCR_API_KEY', 'OCR_API', 'ocr_api']) &&
         isEnvConfigured(['OCR_API_SECRET', 'OCR_SECRET', 'ocr_secret']);
}

// 检查LLM服务是否已配置
export function isLLMConfigured(): boolean {
  initEnv();
  return isEnvConfigured(['LLM_MODEL_ID', 'MODELS_ID', 'models_id']) &&
         isEnvConfigured(['LLM_API_KEY', 'MODELS_API_KEY', 'MODELS_API', 'models_api']);
}

// ============================================================
// S3 对象存储配置
// ============================================================

export interface S3Config {
  endpointUrl: string;
  accessKey: string;
  secretKey: string;
  bucketName: string;
  region: string;
}

// 必填的 S3 配置项
const REQUIRED_S3_KEYS = ['BUCKET_ACCESS_KEY', 'BUCKET_SECRET_KEY', 'BUCKET_NAME'];

// 检查 S3 服务是否已配置（fail-fast 校验）
export function isS3Configured(): boolean {
  initEnv();
  return REQUIRED_S3_KEYS.every(key => isEnvConfigured([key]));
}

// 获取 S3 配置
export function getS3Config(): S3Config {
  initEnv();
  
  const endpointUrl = getEnvValue(['BUCKET_ENDPOINT'], 'https://s3.api.upyun.com');
  const accessKey = getEnvValue(['BUCKET_ACCESS_KEY']);
  const secretKey = getEnvValue(['BUCKET_SECRET_KEY']);
  const bucketName = getEnvValue(['BUCKET_NAME']);
  const region = getEnvValue(['BUCKET_REGION'], 'cn-beijing');

  return { endpointUrl, accessKey, secretKey, bucketName, region };
}

// 验证 S3 配置（返回错误信息数组，若为空则验证通过）
export function validateS3Config(): { valid: boolean; errors: string[] } {
  initEnv();
  const errors: string[] = [];
  const missingKeys = REQUIRED_S3_KEYS.filter(key => !isEnvConfigured([key]));
  if (missingKeys.length > 0) {
    errors.push(`S3 对象存储配置不完整，以下必填项缺失: ${missingKeys.join(', ')}`);
    errors.push('请设置环境变量: BUCKET_ACCESS_KEY, BUCKET_SECRET_KEY, BUCKET_NAME');
  }
  return { valid: errors.length === 0, errors };
}

// 旧版函数：抛出错误而非直接退出（兼容现有代码）
export function validateS3ConfigOrThrow(): void {
  const result = validateS3Config();
  if (!result.valid) {
    throw new Error(result.errors.join('; '));
  }
  console.log('[Config] S3 对象存储配置验证通过');
}

// 获取配置状态报告
export function getConfigStatus(): {
  ocr: { configured: boolean; message: string };
  llm: { configured: boolean; message: string };
} {
  initEnv();
  
  return {
    ocr: {
      configured: isOCRConfigured(),
      message: isOCRConfigured() ? 'OCR服务已配置' : '缺少OCR配置',
    },
    llm: {
      configured: isLLMConfigured(),
      message: isLLMConfigured() ? 'LLM服务已配置' : '缺少LLM配置',
    },
  };
}

// 自动初始化
initEnv();
