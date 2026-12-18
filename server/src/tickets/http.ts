import type { Response } from 'express';
import { TicketFieldValidationError } from '../services/ticket-fields.js';
import { RequestValidationError } from './validation.js';

export const PRIVACY_NOTICE = {
  e2ee: false,
  storage: 'server-managed',
  notice: '云私密票据当前不是端到端加密，服务端可读取内容',
} as const;

export function isValidationError(error: unknown): boolean {
  return error instanceof RequestValidationError || error instanceof TicketFieldValidationError;
}

export function handleTicketRouteError(
  res: Response,
  error: unknown,
  fallbackMessage: string,
): void {
  if (isValidationError(error)) {
    res.status(400).json({ error: error instanceof Error ? error.message : '票据参数无效' });
    return;
  }
  console.error(`${fallbackMessage}:`, error);
  res.status(500).json({ error: fallbackMessage });
}

export function routeId(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new RequestValidationError('票据 ID 无效');
  return value;
}

export function isPrivacyAccessError(error: unknown): error is Error {
  return error instanceof Error && (
    error.message === 'PRIVACY_ACCESS_REQUIRED' ||
    error.message === 'PRIVATE_CLOUD_STORAGE_DISABLED'
  );
}
