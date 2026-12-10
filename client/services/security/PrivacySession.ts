import { NativeModules, Platform } from 'react-native';
import { clearPrivateStorageKeyCache } from './PrivateStorageCryptoService';

let nativeExportSession: Promise<string | null> = Promise.resolve(null);
/** Only the existing verified unlock transition opens native authorization, never rendering/touch. */
export function getNativeExportPrivacySession(): Promise<string | null> { return nativeExportSession; }

const PRIVACY_SESSION_TTL_MS = 5 * 60 * 1000;
let unlockedUntil = 0;
let sessionGeneration = 0;
let lockTimer: ReturnType<typeof setTimeout> | null = null;
let cacheCleanup: (() => Promise<void>) | null = null;
const listeners = new Set<(unlocked: boolean) => void>();

function notifySessionState(): void {
  const unlocked = unlockedUntil !== 0;
  listeners.forEach(listener => listener(unlocked));
}

function scheduleAutomaticLock(): void {
  if (lockTimer !== null) clearTimeout(lockTimer);
  lockTimer = null;
  if (unlockedUntil === 0) return;
  lockTimer = setTimeout(() => {
    if (Date.now() >= unlockedUntil) lockPrivacySession();
    else scheduleAutomaticLock();
  }, Math.max(0, unlockedUntil - Date.now()));
}

/** 本地存储注册解锁会话失效时的私密图片缓存清理回调。 */
export function registerPrivacyCacheCleanup(cleanup: () => Promise<void>): void {
  cacheCleanup = cleanup;
}

export function subscribePrivacySession(listener: (unlocked: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function unlockPrivacySession(): void {
  sessionGeneration += 1;
  unlockedUntil = Date.now() + PRIVACY_SESSION_TTL_MS;
  nativeExportSession = Platform.OS === 'android' && NativeModules.TicketKeeperExport
    ? NativeModules.TicketKeeperExport.openPrivacySession().catch(() => null)
    : Promise.resolve(null);
  scheduleAutomaticLock();
  notifySessionState();
}

export function lockPrivacySession(): void {
  const wasUnlocked = unlockedUntil !== 0;
  if (lockTimer !== null) clearTimeout(lockTimer);
  lockTimer = null;
  unlockedUntil = 0;
  nativeExportSession = Promise.resolve(null);
  if (Platform.OS === 'android') NativeModules.TicketKeeperExport?.closePrivacySession();
  sessionGeneration += 1;
  clearPrivateStorageKeyCache();
  if (cacheCleanup) {
    void cacheCleanup().catch(error => console.error('[Privacy] 清理私密缓存失败:', error));
  }
  if (wasUnlocked) notifySessionState();
}

/** 有效期内滚动刷新过期时间；已过期或未解锁时不复活会话。 */
export function touchPrivacySession(): void {
  if (unlockedUntil === 0) return;
  if (Date.now() >= unlockedUntil) {
    lockPrivacySession();
    return;
  }
  unlockedUntil = Date.now() + PRIVACY_SESSION_TTL_MS;
  scheduleAutomaticLock();
}

let deferredLockPending = false;

/** 已过期但定时器未触发时，把补锁推迟到下一个宏任务，避免读取路径同步改写会话状态。 */
function scheduleDeferredLock(): void {
  if (deferredLockPending) return;
  deferredLockPending = true;
  setTimeout(() => {
    deferredLockPending = false;
    if (unlockedUntil !== 0 && Date.now() >= unlockedUntil) lockPrivacySession();
  }, 0);
}

/** Read-only deadline; never refreshes or unlocks the session. */
export function getPrivacySessionDeadline(): number {
  return unlockedUntil;
}

export function getPrivacySessionGeneration(): number {
  return sessionGeneration;
}

export function isPrivacySessionUnlocked(): boolean {
  if (unlockedUntil === 0) return false;
  if (Date.now() >= unlockedUntil) {
    // 读取路径不做同步状态变更：定时器被系统延后时只报告“已锁定”，补锁放到下一个宏任务，
    // 避免在票据遍历中途触发监听器与私密缓存清理。
    scheduleDeferredLock();
    return false;
  }
  touchPrivacySession();
  return true;
}
