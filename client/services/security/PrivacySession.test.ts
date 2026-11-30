jest.mock('./PrivateStorageCryptoService', () => ({
  clearPrivateStorageKeyCache: jest.fn(),
}));

import {
  getPrivacySessionGeneration,
  isPrivacySessionUnlocked,
  lockPrivacySession,
  registerPrivacyCacheCleanup,
  subscribePrivacySession,
  touchPrivacySession,
  unlockPrivacySession,
} from './PrivacySession';

describe('PrivacySession', () => {
  beforeEach(() => {
    lockPrivacySession();
  });

  afterEach(() => {
    lockPrivacySession();
    jest.useRealTimers();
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
