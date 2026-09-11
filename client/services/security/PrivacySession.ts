import { clearPrivateStorageKeyCache } from './PrivateStorageCryptoService';

const PRIVACY_SESSION_TTL_MS = 5 * 60 * 1000;
let unlockedUntil = 0;

export function unlockPrivacySession(): void {
  unlockedUntil = Date.now() + PRIVACY_SESSION_TTL_MS;
}

export function lockPrivacySession(): void {
  unlockedUntil = 0;
  clearPrivateStorageKeyCache();
}

/** 有效期内滚动刷新过期时间；已过期或未解锁时不复活会话。 */
export function touchPrivacySession(): void {
  if (unlockedUntil === 0) return;
  if (Date.now() >= unlockedUntil) {
    lockPrivacySession();
    return;
  }
  unlockedUntil = Date.now() + PRIVACY_SESSION_TTL_MS;
}

export function isPrivacySessionUnlocked(): boolean {
  if (unlockedUntil === 0) return false;
  if (Date.now() >= unlockedUntil) {
    lockPrivacySession();
    return false;
  }
  touchPrivacySession();
  return true;
}
