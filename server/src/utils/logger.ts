/**
 * 日志工具类
 * 提供安全的日志输出，自动脱敏敏感信息
 * 
 * 日志级别控制：
 * - 开发环境：输出所有级别（debug, info, warn, error）
 * - 生产环境：仅输出 warn 和 error（除非设置 DEBUG_LOGS=true）
 */

// 是否为生产环境
const isProduction = process.env.NODE_ENV === 'production';

// 是否启用调试日志（生产环境默认关闭）
const isDebugEnabled = process.env.DEBUG_LOGS === 'true';

/**
 * 格式化时间戳
 */
function getTimestamp(): string {
  return new Date().toISOString();
}

/**
 * 脱敏手机号：显示前3位和后4位，中间用*替代
 * 例如：13812345678 -> 138****5678
 */
export function maskPhone(phone: string | undefined | null): string {
  if (!phone) return '';
  if (phone.length < 7) return '***';
  return `${phone.substring(0, 3)}****${phone.substring(phone.length - 4)}`;
}

/**
 * 脱敏 Token：只显示前几个字符
 * 例如：abcdef123456 -> abc***
 */
export function maskToken(token: string | undefined | null, visibleChars: number = 8): string {
  if (!token) return '';
  if (token.length <= visibleChars) return `${token.substring(0, 2)}***`;
  return `${token.substring(0, visibleChars)}***`;
}

/**
 * 脱敏用户ID：只显示前几位
 * 例如：user-uuid-12345 -> user-u***
 */
export function maskUserId(userId: string | undefined | null, visibleChars: number = 8): string {
  if (!userId) return '';
  if (userId.length <= visibleChars) return `${userId.substring(0, 2)}***`;
  return `${userId.substring(0, visibleChars)}***`;
}

/**
 * 脱敏邮箱：显示用户名前2位和@后的域名
 * 例如：test@example.com -> te***@example.com
 */
export function maskEmail(email: string | undefined | null): string {
  if (!email) return '';
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [username, domain] = parts;
  const maskedUsername = username.length > 2 
    ? `${username.substring(0, 2)}***` 
    : '***';
  return `${maskedUsername}@${domain}`;
}

/**
 * 安全日志 - 自动脱敏
 * 生产环境默认不输出 debug/info 级别日志
 */
export const logger = {
  /**
   * 信息日志
   * 生产环境默认关闭，除非设置 DEBUG_LOGS=true
   */
  info(message: string, ...args: any[]): void {
    if (!isProduction || isDebugEnabled) {
      console.log(`${getTimestamp()} [INFO] ${message}`, ...args);
    }
  },

  /**
   * 警告日志
   * 所有环境都会输出
   */
  warn(message: string, ...args: any[]): void {
    console.warn(`${getTimestamp()} [WARN] ${message}`, ...args);
  },

  /**
   * 错误日志
   * 所有环境都会输出
   */
  error(message: string, ...args: any[]): void {
    console.error(`${getTimestamp()} [ERROR] ${message}`, ...args);
  },

  /**
   * 调试日志 - 仅开发环境输出
   */
  debug(message: string, ...args: any[]): void {
    if (!isProduction || isDebugEnabled) {
      console.log(`${getTimestamp()} [DEBUG] ${message}`, ...args);
    }
  },

  /**
   * 敏感信息日志 - 自动脱敏后输出
   * 在生产环境会自动脱敏
   */
  sensitive(message: string, data: {
    phone?: string;
    token?: string;
    userId?: string;
    email?: string;
    [key: string]: any;
  }): void {
    // 自动脱敏
    const maskedData = {
      ...data,
      phone: data.phone ? maskPhone(data.phone) : undefined,
      token: data.token ? maskToken(data.token) : undefined,
      userId: data.userId ? maskUserId(data.userId) : undefined,
      email: data.email ? maskEmail(data.email) : undefined,
    };
    
    if (!isProduction || isDebugEnabled) {
      console.log(`${getTimestamp()} [INFO] ${message}`, maskedData);
    }
  },
};

export default logger;
