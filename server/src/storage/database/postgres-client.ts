/**
 * 自定义 PostgreSQL 客户端
 * 提供 Supabase 风格的 API，支持直接连接到 PostgreSQL 数据库
 */

import pg from 'pg';
import dotenv from 'dotenv';
import { readFileSync } from 'fs';
import type { Pool } from 'pg';

// pg 是 CommonJS 包：Node 20 的 ESM 加载器不会为它合成 `Pool` 具名导出，
// 因此只在类型位置使用 `Pool` 时必须走 type-only import，运行时统一取默认导出上的成员。
const { Pool: PgPool } = pg;

let envLoaded = false;

// 模拟 Supabase 的 PostgrestError 类型
export interface PostgrestError extends Error {
  code: string;
  details: string | null;
  hint: string | null;
  message: string;
}

// 创建 PostgrestError
function createPostgrestError(message: string, code: string = 'PGRST000'): PostgrestError {
  const error = new Error(message) as PostgrestError;
  error.code = code;
  error.details = null;
  error.hint = null;
  return error;
}

// 数据库配置接口
interface PostgresConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  ssl?: boolean | { rejectUnauthorized: boolean; ca?: string };
}

// 加载环境变量
function loadEnv(): void {
  if (envLoaded) {
    return;
  }

  try {
    dotenv.config();
    envLoaded = true;
  } catch {
    // dotenv not available
  }
}

// 获取 PostgreSQL 配置
function getPostgresConfig(): PostgresConfig {
  loadEnv();

  const host = process.env.POSTGRES_HOST;
  const port = process.env.POSTGRES_PORT;
  const database = process.env.POSTGRES_DATABASE;
  const user = process.env.POSTGRES_USER;
  const password = process.env.POSTGRES_PASSWORD;

  if (!host || !database || !user || !password) {
    throw new Error(
      '数据库配置不完整。请设置以下环境变量：\n' +
      '  POSTGRES_HOST: 数据库主机\n' +
      '  POSTGRES_PORT: 端口（默认5432）\n' +
      '  POSTGRES_DATABASE: 数据库名\n' +
      '  POSTGRES_USER: 用户名\n' +
      '  POSTGRES_PASSWORD: 密码\n' +
      '  POSTGRES_SSL: 是否启用SSL（可选，默认false）\n' +
      '  POSTGRES_SSL_REJECT_UNAUTHORIZED: 仅开发环境可显式设为false以关闭证书校验'
    );
  }

  const isProduction = process.env.NODE_ENV === 'production';
  const isLocalDatabase = ['127.0.0.1', 'localhost', '::1'].includes(host);
  const sslEnabled = process.env.POSTGRES_SSL !== undefined
    ? process.env.POSTGRES_SSL === 'true'
    : isProduction;
  if (isProduction && !sslEnabled && !isLocalDatabase) {
    throw new Error('[FATAL] 生产环境跨主机 PostgreSQL 必须启用 TLS');
  }
  const developmentInsecureTls = sslEnabled &&
    process.env.NODE_ENV !== 'production' &&
    process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED === 'false';
  if (developmentInsecureTls) {
    console.warn('[PostgreSQL] 警告: 开发环境显式关闭了 TLS 证书校验');
  }

  let ca: string | undefined;
  const caFile = process.env.POSTGRES_SSL_CA_FILE;
  if (sslEnabled && caFile) {
    try {
      ca = readFileSync(caFile, 'utf8');
    } catch {
      throw new Error(`[FATAL] 无法读取 PostgreSQL TLS CA 证书: ${caFile}`);
    }
  }

  console.log('[PostgreSQL] 使用自定义数据库配置');
  return {
    host,
    port: parseInt(port || '5432', 10),
    database,
    user,
    password,
    ssl: sslEnabled ? { rejectUnauthorized: !developmentInsecureTls, ...(ca ? { ca } : {}) } : false,
  };
}

// 连接池单例
let pool: Pool | null = null;

// 获取连接池
function getPool(): Pool {
  if (!pool) {
    const config = getPostgresConfig();
    pool = new PgPool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });

    // 连接成功后设置搜索路径
    pool.on('connect', (client) => {
      client.query('SET search_path TO public').catch((err) => {
        console.error('[PostgreSQL] 设置搜索路径失败:', err);
      });
    });

    pool.on('error', (err) => {
      console.error('[PostgreSQL] 连接池错误:', err);
    });

    console.log(`[PostgreSQL] 连接池已创建: ${config.host}:${config.port}/${config.database}`);
  }
  return pool;
}

// 查询构建器接口
interface QueryBuilder {
  _table: string;
  _select: string[];
  _where: string[];
  _whereParams: any[];
  _or: string[];  // OR 条件
  _orParams: any[];  // OR 条件参数
  _orderBy: string[];
  _limit?: number;
  _offset?: number;
  _operation: 'select' | 'insert' | 'update' | 'delete';
  _insertData?: Record<string, any> | Record<string, any>[];
  _updateData?: Record<string, any>;
  _returning?: string[];
  _single: boolean;
  _count: boolean;
  _head: boolean;
  _relations: string[];  // 关系查询字段
}

// 创建查询构建器
function createQueryBuilder(table: string): QueryBuilder {
  return {
    _table: table,
    _select: ['*'],
    _where: [],
    _whereParams: [],
    _or: [],
    _orParams: [],
    _orderBy: [],
    _operation: 'select',
    _single: false,
    _count: false,
    _head: false,
    _relations: [],
  };
}

// 将驼峰转换为蛇形命名
function camelToSnake(str: string): string {
  return str.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
}

// 将蛇形转换为驼峰命名
function snakeToCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

// 转换对象的键名
function transformKeys(obj: any, transformer: (key: string) => string): any {
  if (Array.isArray(obj)) {
    return obj.map(item => transformKeys(item, transformer));
  }
  if (obj && typeof obj === 'object' && !(obj instanceof Date)) {
    const result: any = {};
    for (const key of Object.keys(obj)) {
      result[transformer(key)] = transformKeys(obj[key], transformer);
    }
    return result;
  }
  return obj;
}

// 查询结果类型 - 模拟 Supabase 的返回类型
export interface PostgrestResponse<T> {
  data: T[];
  error: PostgrestError | null;
  count: number | null;
  status: number;
  statusText: string;
}

export interface PostgrestSingleResponse<T> {
  data: T | null;
  error: PostgrestError | null;
  count: number | null;
  status: number;
  statusText: string;
}

// 构建查询构建器方法

// 查询日志工具 - 生产环境自动脱敏
const isProduction = process.env.NODE_ENV === 'production';
const isDebugEnabled = process.env.DEBUG_LOGS === 'true';

function debugLog(message: string, ...args: any[]): void {
  if (!isProduction || isDebugEnabled) {
    console.log(message, ...args);
  }
}

// 脱敏参数：隐藏敏感信息
function maskParams(params: any[]): string {
  if (!params || params.length === 0) return '[]';
  const masked = params.map(p => {
    if (typeof p === 'string') {
      // 脱敏手机号
      if (/^1\d{10}$/.test(p)) {
        return `${p.substring(0, 3)}****${p.substring(7)}`;
      }
      // 脱敏密码哈希（超过20字符的十六进制字符串可能是哈希）
      if (p.length > 20 && /^[a-f0-9]+$/i.test(p)) {
        return '***HASH***';
      }
      // 截断过长的字符串
      if (p.length > 50) {
        return `${p.substring(0, 50)}...(${p.length}chars)`;
      }
    }
    return p;
  });
  return JSON.stringify(masked);
}

class PostgresQueryBuilder<T = any> {
  private qb: QueryBuilder;
  private pool: Pool;

  constructor(table: string, pool: Pool) {
    this.qb = createQueryBuilder(table);
    this.pool = pool;
  }

  // SELECT - 支持关系查询语法（降级处理）
  select(columns?: string, options?: { count?: 'exact'; head?: boolean }): this {
    if (columns) {
      // 检测关系查询语法（如 "*, ticket_tags(count)" 或 "*, images(...)"）
      const relationPattern = /\([^)]*\)/;
      if (relationPattern.test(columns)) {
        // 提取基础列（去除关系查询部分）
        const baseColumns = columns.split(',').filter(col => !relationPattern.test(col.trim())).map(col => col.trim());
        if (baseColumns.length > 0 && !baseColumns.includes('*')) {
          this.qb._select = baseColumns;
        } else {
          this.qb._select = ['*'];
        }
        // 记录关系查询（用于后续处理）
        const relations = columns.match(/(\w+)\([^)]*\)/g);
        if (relations) {
          this.qb._relations = relations.map(r => r.match(/^(\w+)/)?.[1] || '').filter(Boolean);
          console.warn(`[PostgreSQL] 关系查询 "${columns}" 将被降级为基础查询。关系: ${this.qb._relations.join(', ')}`);
        }
      } else {
        // 处理模板字符串：按逗号分隔并清理每个列名
        const cols = columns.split(',').map(col => col.trim()).filter(col => col.length > 0);
        if (cols.length > 0 && !cols.includes('*')) {
          this.qb._select = cols;
        } else {
          this.qb._select = ['*'];
        }
      }
    }
    if (options?.count === 'exact') {
      this.qb._count = true;
    }
    if (options?.head) {
      this.qb._head = true;
    }
    return this;
  }

  // WHERE 条件 - 等于
  eq(column: string, value: any): this {
    this.qb._where.push(`${column} = $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - 不等于
  neq(column: string, value: any): this {
    this.qb._where.push(`${column} != $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - 大于
  gt(column: string, value: any): this {
    this.qb._where.push(`${column} > $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - 大于等于
  gte(column: string, value: any): this {
    this.qb._where.push(`${column} >= $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - 小于
  lt(column: string, value: any): this {
    this.qb._where.push(`${column} < $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - 小于等于
  lte(column: string, value: any): this {
    this.qb._where.push(`${column} <= $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(value);
    return this;
  }

  // WHERE 条件 - IN
  in(column: string, values: any[]): this {
    const placeholders = values.map((_, i) => `$${this.qb._whereParams.length + i + 1}`).join(', ');
    this.qb._where.push(`${column} IN (${placeholders})`);
    this.qb._whereParams.push(...values);
    return this;
  }

  // WHERE 条件 - NOT IN / NOT IS
  not(column: string, operator: string, value: any): this {
    if (operator === 'in') {
      // 处理 NOT IN 的情况
      // value 可能是 "(1, 2, 3)" 格式的字符串，或者是数组
      if (typeof value === 'string') {
        // 解析字符串格式的值列表，提取其中的值
        const match = value.match(/^\((.+)\)$/);
        if (match) {
          const values = match[1].split(',').map((v: string) => v.trim());
          // 优化：单元素时使用 <> 代替 NOT IN，性能更好且避免 NULL 问题
          if (values.length === 1) {
            this.qb._where.push(`${column} <> $${this.qb._whereParams.length + 1}`);
            this.qb._whereParams.push(values[0]);
          } else {
            const placeholders = values.map((_: any, i: number) => `$${this.qb._whereParams.length + i + 1}`).join(', ');
            this.qb._where.push(`${column} NOT IN (${placeholders})`);
            this.qb._whereParams.push(...values);
          }
        } else {
          // 直接使用原始值
          this.qb._where.push(`${column} NOT IN ${value}`);
        }
      } else if (Array.isArray(value)) {
        // 优化：单元素时使用 <> 代替 NOT IN
        if (value.length === 1) {
          this.qb._where.push(`${column} <> $${this.qb._whereParams.length + 1}`);
          this.qb._whereParams.push(value[0]);
        } else {
          const placeholders = value.map((_, i) => `$${this.qb._whereParams.length + i + 1}`).join(', ');
          this.qb._where.push(`${column} NOT IN (${placeholders})`);
          this.qb._whereParams.push(...value);
        }
      } else {
        this.qb._where.push(`${column} NOT IN (${value})`);
      }
    } else if (operator === 'is') {
      this.qb._where.push(`${column} IS NOT ${value}`);
    } else {
      this.qb._where.push(`${column} NOT ${operator} $${this.qb._whereParams.length + 1}`);
      this.qb._whereParams.push(value);
    }
    return this;
  }

  // WHERE 条件 - IS NULL
  is(column: string, value: null | 'null'): this {
    if (value === null || value === 'null') {
      this.qb._where.push(`${column} IS NULL`);
    }
    return this;
  }

  // WHERE 条件 - LIKE
  like(column: string, pattern: string): this {
    this.qb._where.push(`${column} LIKE $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(pattern);
    return this;
  }

  // WHERE 条件 - ILIKE (不区分大小写)
  ilike(column: string, pattern: string): this {
    this.qb._where.push(`${column} ILIKE $${this.qb._whereParams.length + 1}`);
    this.qb._whereParams.push(pattern);
    return this;
  }

  // OR 条件 - 支持 Supabase 风格的 OR 条件
  // 例如: .or("title.ilike.%keyword%,ocr_text.ilike.%keyword%")
  or(conditions: string): this {
    // 解析 Supabase 风格的 OR 条件字符串
    // 格式: "column1.op.value1,column2.op.value2"
    const parsedConditions: string[] = [];
    
    conditions.split(',').forEach(condition => {
      // 解析每个条件，支持: ilike, like, eq, neq, gt, gte, lt, lte, is 等操作符
      const parts = condition.split('.');
      if (parts.length >= 3) {
        const column = parts[0].trim();
        const operator = parts[1].trim().toLowerCase();
        const value = parts.slice(2).join('.').trim();
        
        // 移除首尾的 % 用于 LIKE 模式匹配
        const paramIndex = this.qb._orParams.length + this.qb._whereParams.length + 1;
        
        switch (operator) {
          case 'ilike':
            parsedConditions.push(`${column} ILIKE $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'like':
            parsedConditions.push(`${column} LIKE $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'eq':
            parsedConditions.push(`${column} = $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'neq':
            parsedConditions.push(`${column} != $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'gt':
            parsedConditions.push(`${column} > $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'gte':
            parsedConditions.push(`${column} >= $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'lt':
            parsedConditions.push(`${column} < $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'lte':
            parsedConditions.push(`${column} <= $${paramIndex}`);
            this.qb._orParams.push(value);
            break;
          case 'is':
            if (value === 'null') {
              parsedConditions.push(`${column} IS NULL`);
            } else {
              parsedConditions.push(`${column} IS $${paramIndex}`);
              this.qb._orParams.push(value);
            }
            break;
          default:
            // 未知操作符，尝试作为通用条件
            console.warn(`[PostgreSQL] 未知的 OR 操作符: ${operator}`);
            parsedConditions.push(`${column} ${operator.toUpperCase()} $${paramIndex}`);
            this.qb._orParams.push(value);
        }
      }
    });
    
    if (parsedConditions.length > 0) {
      this.qb._or.push(`(${parsedConditions.join(' OR ')})`);
    }
    
    return this;
  }

  // ORDER BY
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    const direction = options?.ascending === false ? 'DESC' : 'ASC';
    let clause = `${column} ${direction}`;
    if (options?.nullsFirst) {
      clause += ' NULLS FIRST';
    }
    this.qb._orderBy.push(clause);
    return this;
  }

  // LIMIT
  limit(count: number): this {
    this.qb._limit = count;
    return this;
  }

  // OFFSET / RANGE
  range(from: number, to: number): this {
    this.qb._offset = from;
    this.qb._limit = to - from + 1;
    return this;
  }

  // 返回单条记录
  single(): this {
    this.qb._single = true;
    return this;
  }

  // INSERT
  insert(data: Record<string, any> | Record<string, any>[]): this {
    this.qb._operation = 'insert';
    this.qb._insertData = data;
    return this;
  }

  // UPDATE
  update(data: Record<string, any>): this {
    this.qb._operation = 'update';
    this.qb._updateData = data;
    return this;
  }

  // DELETE
  delete(): this {
    this.qb._operation = 'delete';
    return this;
  }

  // 执行查询 - 返回 Promise
  then(onFulfilled: (result: PostgrestResponse<T> | PostgrestSingleResponse<T>) => void, onRejected?: (error: any) => void): Promise<void> {
    return this.execute().then(onFulfilled, onRejected);
  }

  // 执行查询的核心方法
  private async execute(): Promise<PostgrestResponse<T> | PostgrestSingleResponse<T>> {
    const client = await this.pool.connect();
    
    try {
      // 确保每次连接都设置正确的 schema
      await client.query('SET search_path TO public');
      
      let sql = '';
      let params: any[] = [];
      
      // 调试日志（生产环境自动脱敏）
      debugLog('[PostgreSQL] _select:', JSON.stringify(this.qb._select));
      debugLog('[PostgreSQL] _where:', JSON.stringify(this.qb._where));
      debugLog('[PostgreSQL] _whereParams:', maskParams(this.qb._whereParams));
      
      // 转换数据键名为蛇形命名
      const transformDataKeys = (data: any): any => {
        return transformKeys(data, camelToSnake);
      };

      switch (this.qb._operation) {
        case 'select':
          sql = this.buildSelectQuery();
          debugLog('[PostgreSQL] SELECT SQL:', sql);
          params = [...this.qb._whereParams, ...this.qb._orParams];
          break;
        
        case 'insert':
          sql = this.buildInsertQuery();
          params = this.qb._whereParams;
          break;
        
        case 'update':
          sql = this.buildUpdateQuery();
          params = this.qb._whereParams;
          break;
        
        case 'delete':
          sql = this.buildDeleteQuery();
          params = this.qb._whereParams;
          break;
      }

      // 执行查询前先检查 search_path（仅调试模式）
      if (!isProduction || isDebugEnabled) {
        await client.query('SHOW search_path');
        const searchPathResult = await client.query('SELECT current_schema() as schema, current_database() as db');
        debugLog('[PostgreSQL] 当前 schema 和数据库:', searchPathResult.rows);
      }
      
      // 执行查询
      debugLog('[PostgreSQL] 执行查询，参数数量:', params.length, '类型:', params.map(p => typeof p));
      const result = await client.query(sql, params);
      debugLog('[PostgreSQL] 查询返回行数:', result.rowCount);
      
      // 处理结果
      let data: any = null;
      let count: number | null = null;

      if (this.qb._count && !this.qb._head) {
        count = result.rowCount;
        data = transformKeys(result.rows, snakeToCamel);
      } else if (this.qb._head) {
        count = result.rowCount;
        data = null;
      } else if (this.qb._single) {
        data = result.rows.length > 0 ? transformKeys(result.rows[0], snakeToCamel) : null;
      } else {
        data = transformKeys(result.rows, snakeToCamel);
      }

      if (this.qb._single) {
        return {
          data,
          error: null,
          count,
          status: 200,
          statusText: 'OK',
        } as PostgrestSingleResponse<T>;
      }

      return {
        data: data || [],
        error: null,
        count,
        status: 200,
        statusText: 'OK',
      } as PostgrestResponse<T>;
    } catch (error: any) {
      console.error('[PostgreSQL] 查询错误:', error);
      const pgError = createPostgrestError(error.message || 'Unknown error', error.code || 'PGRST000');
      
      if (this.qb._single) {
        return {
          data: null,
          error: pgError,
          count: null,
          status: 500,
          statusText: 'Internal Server Error',
        } as PostgrestSingleResponse<T>;
      }

      return {
        data: [],
        error: pgError,
        count: null,
        status: 500,
        statusText: 'Internal Server Error',
      } as PostgrestResponse<T>;
    } finally {
      client.release();
    }
  }

  // 构建 SELECT 查询
  private buildSelectQuery(): string {
    // 显式指定 schema 为 public，避免访问 auth.users
    let sql = `SELECT ${this.qb._select.join(', ')} FROM public.${this.qb._table}`;
    
    // 合并 AND 条件和 OR 条件
    const allConditions = [...this.qb._where, ...this.qb._or];
    if (allConditions.length > 0) {
      sql += ` WHERE ${allConditions.join(' AND ')}`;
    }
    
    if (this.qb._orderBy.length > 0) {
      sql += ` ORDER BY ${this.qb._orderBy.join(', ')}`;
    }
    
    if (this.qb._limit) {
      sql += ` LIMIT ${this.qb._limit}`;
    }
    
    if (this.qb._offset) {
      sql += ` OFFSET ${this.qb._offset}`;
    }
    
    return sql;
  }

  // 构建 INSERT 查询
  private buildInsertQuery(): string {
    const data = this.qb._insertData!;
    
    if (Array.isArray(data)) {
      const columns = Object.keys(data[0]);
      const values = data.map((item, idx) => {
        const vals = columns.map((col, colIdx) => `$${idx * columns.length + colIdx + 1}`);
        this.qb._whereParams.push(...columns.map(col => item[col]));
        return `(${vals.join(', ')})`;
      }).join(', ');
      
      // 显式指定 schema 为 public，避免访问 auth.users
      return `INSERT INTO public.${this.qb._table} (${columns.join(', ')}) VALUES ${values} RETURNING *`;
    } else {
      const columns = Object.keys(data);
      const placeholders = columns.map((_, idx) => `$${idx + 1}`).join(', ');
      this.qb._whereParams = columns.map(col => data[col]);
      
      // 显式指定 schema 为 public，避免访问 auth.users
      return `INSERT INTO public.${this.qb._table} (${columns.join(', ')}) VALUES (${placeholders}) RETURNING *`;
    }
  }

  // 构建 UPDATE 查询
  private buildUpdateQuery(): string {
    const data = this.qb._updateData!;
    
    const setClauses: string[] = [];
    const updateParams: any[] = [];
    
    Object.keys(data).forEach((key, idx) => {
      setClauses.push(`${key} = $${idx + 1}`);
      updateParams.push(data[key]);
    });
    
    this.qb._whereParams = [...updateParams, ...this.qb._whereParams];
    
    // 显式指定 schema 为 public，避免访问 auth.users
    let sql = `UPDATE public.${this.qb._table} SET ${setClauses.join(', ')}`;
    
    if (this.qb._where.length > 0) {
      // 正确计算每个 WHERE 条件的占位符偏移量
      const whereClause = this.qb._where.map((w, idx) => {
        // 计算前面所有 WHERE 条件的占位符数量
        let prevPlaceholders = 0;
        for (let i = 0; i < idx; i++) {
          const matches = this.qb._where[i].match(/\$/g);
          prevPlaceholders += matches ? matches.length : 0;
        }
        // 当前条件的占位符偏移量 = UPDATE 字段数量 + 前面 WHERE 条件的占位符数量
        const currentOffset = updateParams.length + prevPlaceholders;
        return w.replace(/\$(\d+)/g, (_, num) => `$${parseInt(num) + currentOffset}`);
      }).join(' AND ');
      sql += ` WHERE ${whereClause}`;
    }
    
    sql += ' RETURNING *';
    
    return sql;
  }

  // 构建 DELETE 查询
  private buildDeleteQuery(): string {
    // 显式指定 schema 为 public，避免访问 auth.users
    let sql = `DELETE FROM public.${this.qb._table}`;
    
    if (this.qb._where.length > 0) {
      sql += ` WHERE ${this.qb._where.join(' AND ')}`;
    }
    
    sql += ' RETURNING *';
    
    return sql;
  }
}

// 客户端接口
export interface PostgresClient {
  from: <T = any>(table: string) => PostgresQueryBuilder<T>;
  /**
   * 执行原生 SQL 查询
   * 返回原始的 PostgreSQL 结果（不进行键名转换）
   */
  raw: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number }>;
}

// 获取客户端
function getPostgresClient(): PostgresClient {
  const pool = getPool();
  
  return {
    from: <T = any>(table: string) => new PostgresQueryBuilder<T>(table, pool),
    raw: async (sql: string, params: any[] = []) => {
      const client = await pool.connect();
      try {
        await client.query('SET search_path TO public');
        const result = await client.query(sql, params);
        return {
          rows: result.rows,
          rowCount: result.rowCount || 0,
        };
      } finally {
        client.release();
      }
    },
  };
}

// 导出
export { loadEnv, getPostgresConfig, getPool, getPostgresClient };
