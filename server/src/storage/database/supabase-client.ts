/**
 * 数据库客户端
 * 统一使用 PostgreSQL 数据库
 * 
 * 配置方式：
 * - POSTGRES_HOST: 数据库主机
 * - POSTGRES_PORT: 端口（默认5432）
 * - POSTGRES_DATABASE: 数据库名
 * - POSTGRES_USER: 用户名
 * - POSTGRES_PASSWORD: 密码
 * - POSTGRES_SSL: 是否启用SSL（true/false）
 * - POSTGRES_SSL_CA_FILE: 私有 CA 证书路径（可选）
 */

import { getPostgresClient, loadEnv as loadPgEnv } from './postgres-client.js';

let envLoaded = false;

/**
 * 加载环境变量
 */
function loadEnv(): void {
  if (envLoaded) {
    return;
  }

  // 委托给 postgres-client 处理
  loadPgEnv();
  envLoaded = true;
}

/**
 * 获取数据库客户端
 * 返回支持 Supabase 风格 API 的 PostgreSQL 客户端
 */
function getSupabaseClient(): ReturnType<typeof getPostgresClient> {
  loadEnv();
  return getPostgresClient();
}

// 导出统一的客户端接口
export { loadEnv, getSupabaseClient };
