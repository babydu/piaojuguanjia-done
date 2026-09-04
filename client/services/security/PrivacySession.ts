const PRIVACY_SESSION_TTL_MS = 5 * 60 * 1000;
let unlockedUntil = 0;

export function unlockPrivacySession(): void {
  unlockedUntil = Date.now() + PRIVACY_SESSION_TTL_MS;
}

export function lockPrivacySession(): void {
  unlockedUntil = 0;
}

export function isPrivacySessionUnlocked(): boolean {
  if (unlockedUntil === 0) return false;
  if (Date.now() >= unlockedUntil) {
    lockPrivacySession();
    return false;
  }
  return true;
}
