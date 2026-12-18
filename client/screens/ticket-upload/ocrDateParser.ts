import { parseLocalDate } from '@/utils/dateParser';

/** 严格构造本地日期，避免不存在的日期被 Date 自动进位到下个月。 */
const createStrictLocalDate = (year: number, month: number, day: number): Date | null => {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
};

/**
 * 解析OCR识别出的日期字符串，返回Date对象
 * 支持多种日期格式：
 * - YYYY年MM月DD日
 * - YYYY-MM-DD
 * - YYYY/MM/DD
 * - MM月DD日（默认当年）
 * - 其他常见格式
 */
export const parseDateFromOcr = (dateStr: string): Date | null => {
  if (!dateStr || typeof dateStr !== 'string') return null;

  const str = dateStr.trim();

  // 匹配 YYYY年MM月DD日 格式
  const chineseFormat = str.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (chineseFormat) {
    const year = parseInt(chineseFormat[1], 10);
    const month = parseInt(chineseFormat[2], 10);
    const day = parseInt(chineseFormat[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(year, month, day);
    }
  }

  // 匹配 YYYY-MM-DD 或 YYYY/MM/DD 格式
  const isoFormat = str.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoFormat) {
    const year = parseInt(isoFormat[1], 10);
    const month = parseInt(isoFormat[2], 10);
    const day = parseInt(isoFormat[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(year, month, day);
    }
  }

  // 匹配 MM月DD日 格式（默认当年）
  const shortChineseFormat = str.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (shortChineseFormat) {
    const currentYear = new Date().getFullYear();
    const month = parseInt(shortChineseFormat[1], 10);
    const day = parseInt(shortChineseFormat[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(currentYear, month, day);
    }
  }

  // 匹配 MM-DD 或 MM/DD 格式（默认当年）
  const shortFormat = str.match(/^(\d{1,2})[-/](\d{1,2})$/);
  if (shortFormat) {
    const currentYear = new Date().getFullYear();
    const month = parseInt(shortFormat[1], 10);
    const day = parseInt(shortFormat[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(currentYear, month, day);
    }
  }

  // 仅接受严格的本地日期格式，避免 ISO 日期被按 UTC 解析后偏移一天。
  return parseLocalDate(str);
};
