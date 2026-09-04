/**
 * 全局存储服务
 * 独立模块避免循环导入问题
 * 
 * 重要：仅使用系统管理员通过 BUCKET_* 配置的 S3 兼容对象存储
 * 注意：S3 配置验证在 index.ts 启动流程中执行，不要在模块顶层调用可能导致退出的函数
 */

import { S3Storage } from "coze-coding-dev-sdk";
import { getS3Config } from "../config/env.js";

// 仅使用 BUCKET_* 配置，避免平台默认对象存储参与应用数据读写
const s3Config = getS3Config();

// 打印配置调试信息
console.log('[Storage] S3 配置:');
console.log('  endpointUrl:', s3Config.endpointUrl);
console.log('  bucketName:', s3Config.bucketName);
console.log('  region:', s3Config.region);

// 创建全局 S3 存储实例
export const globalStorage = new S3Storage({
  endpointUrl: s3Config.endpointUrl,
  accessKey: s3Config.accessKey,
  secretKey: s3Config.secretKey,
  bucketName: s3Config.bucketName,
  region: s3Config.region,
});
console.log('[Storage] 已创建管理员配置的 S3 存储实例');
