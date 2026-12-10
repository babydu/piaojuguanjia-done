jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: { TicketKeeperExport: { openPrivacySession: jest.fn(async () => 'native-session'), closePrivacySession: jest.fn() } } }), { virtual: true });
import { NativeModules, Platform } from 'react-native';

jest.mock('./PrivateStorageCryptoService', () => ({
  clearPrivateStorageKeyCache: jest.fn(),
}));

import {
  getPrivacySessionGeneration,
  getNativeExportPrivacySession,
  isPrivacySessionUnlocked,
  lockPrivacySession,
  registerPrivacyCacheCleanup,
  subscribePrivacySession,
  touchPrivacySession,
  unlockPrivacySession,
} from './PrivacySession';

const PRIVACY_SESSION_TTL_MS = 5 * 60 * 1000;

describe('PrivacySession', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
    NativeModules.TicketKeeperExport.openPrivacySession.mockResolvedValue('native-session');
    lockPrivacySession();
  });

  afterEach(() => {
    lockPrivacySession();
    jest.useRealTimers();
  });

  it('only explicit unlock opens native authorization; touches never renew it, locking clears it', async () => {
    jest.clearAllMocks();
    await expect(getNativeExportPrivacySession()).resolves.toBeNull();
    touchPrivacySession(); expect(NativeModules.TicketKeeperExport.openPrivacySession).not.toHaveBeenCalled();
    unlockPrivacySession();
    expect(NativeModules.TicketKeeperExport.openPrivacySession).toHaveBeenCalledTimes(1);
    await expect(getNativeExportPrivacySession()).resolves.toBe('native-session');
    touchPrivacySession(); isPrivacySessionUnlocked();
    expect(NativeModules.TicketKeeperExport.openPrivacySession).toHaveBeenCalledTimes(1);
    lockPrivacySession(); await expect(getNativeExportPrivacySession()).resolves.toBeNull();
    expect(NativeModules.TicketKeeperExport.closePrivacySession).toHaveBeenCalledTimes(1);
  });
  it('仅在显式解锁期间允许访问私密内容', () => {
    expect(isPrivacySessionUnlocked()).toBe(false);

    unlockPrivacySession();
    expect(isPrivacySessionUnlocked()).toBe(true);

    lockPrivacySession();
    expect(isPrivacySessionUnlocked()).toBe(false);
  });

  it('锁定再解锁会生成新的隐私会话代次', () => {
    unlockPrivacySession();
    const first = getPrivacySessionGeneration();
    lockPrivacySession();
    const locked = getPrivacySessionGeneration();
    unlockPrivacySession();
    expect(locked).toBeGreaterThan(first);
    expect(getPrivacySessionGeneration()).toBeGreaterThan(locked);
  });

  it('自动使超过 TTL 的解锁会话失效', () => {
    jest.useFakeTimers();
    unlockPrivacySession();
    expect(isPrivacySessionUnlocked()).toBe(true);

    jest.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(isPrivacySessionUnlocked()).toBe(false);
    jest.useRealTimers();
  });

  it('活动续期：有效期内 touch 会滚动刷新 TTL', () => {
    jest.useFakeTimers();
    unlockPrivacySession();
    jest.advanceTimersByTime(4 * 60 * 1000);
    expect(isPrivacySessionUnlocked()).toBe(true);
    jest.advanceTimersByTime(4 * 60 * 1000);
    expect(isPrivacySessionUnlocked()).toBe(true);
    jest.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(isPrivacySessionUnlocked()).toBe(false);
    jest.useRealTimers();
  });

  it('过期读取不会同步改写会话状态，补锁延后到下一个宏任务', async () => {
    const listener = jest.fn();
    const unsubscribe = subscribePrivacySession(listener);
    const realNow = Date.now;
    const start = 1_700_000_000_000;
    try {
      Date.now = () => start;
      unlockPrivacySession();
      expect(listener).toHaveBeenLastCalledWith(true);

      // 自动锁定定时器依赖真实时钟，尚未触发；此处模拟系统时间已过 TTL。
      Date.now = () => start + PRIVACY_SESSION_TTL_MS + 1;
      expect(isPrivacySessionUnlocked()).toBe(false);
      // 读取路径不得同步触发监听器，否则会在票据遍历中途清理私密缓存。
      expect(listener).toHaveBeenLastCalledWith(true);

      await new Promise<void>(resolve => { setTimeout(resolve, 0); });
      expect(listener).toHaveBeenLastCalledWith(false);
    } finally {
      Date.now = realNow;
      unsubscribe();
    }
  });

  it('锁定时通知订阅者并清理私密缓存', async () => {
    const listener = jest.fn();
    const cleanup = jest.fn().mockResolvedValue(undefined);
    const unsubscribe = subscribePrivacySession(listener);
    registerPrivacyCacheCleanup(cleanup);
    unlockPrivacySession();
    lockPrivacySession();
    await Promise.resolve();

    expect(listener).toHaveBeenLastCalledWith(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});
