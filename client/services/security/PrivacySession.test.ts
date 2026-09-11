jest.mock('./PrivateStorageCryptoService', () => ({
  clearPrivateStorageKeyCache: jest.fn(),
}));

import {
  isPrivacySessionUnlocked,
  lockPrivacySession,
  touchPrivacySession,
  unlockPrivacySession,
} from './PrivacySession';

describe('PrivacySession', () => {
  beforeEach(() => {
    lockPrivacySession();
  });

  it('仅在显式解锁期间允许访问私密内容', () => {
    expect(isPrivacySessionUnlocked()).toBe(false);

    unlockPrivacySession();
    expect(isPrivacySessionUnlocked()).toBe(true);

    lockPrivacySession();
    expect(isPrivacySessionUnlocked()).toBe(false);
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
});
