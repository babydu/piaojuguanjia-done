let mockStoredCredential: string | null = null;
let mockBiometricCredential: string | null = null;
let mockLockoutCredential: string | null = null;

jest.mock('./SecureCredentialStore', () => ({
  getCredential: jest.fn(async (name: string) => {
    if (name === 'privacy-biometric.v1') return mockBiometricCredential;
    if (name === 'privacy-password-lockout.v1') return mockLockoutCredential;
    return mockStoredCredential;
  }),
  saveCredential: jest.fn(async (name: string, value: string) => {
    if (name === 'privacy-biometric.v1') mockBiometricCredential = value;
    else if (name === 'privacy-password-lockout.v1') mockLockoutCredential = value;
    else mockStoredCredential = value;
  }),
  removeCredential: jest.fn(async (name: string) => {
    if (name === 'privacy-biometric.v1') mockBiometricCredential = null;
    else if (name === 'privacy-password-lockout.v1') mockLockoutCredential = null;
    else mockStoredCredential = null;
  }),
}));

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async (_hash: unknown, password: string) => (
    new Uint8Array(32).fill(password === 'pass1234' ? 1 : 2)
  )),
}));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
  randomUUID: jest.fn(() => 'test-salt'),
  digestStringAsync: jest.fn(async (_algorithm: string, value: string) => (
    value.endsWith(':pass1234') ? 'a'.repeat(64) : 'b'.repeat(64)
  )),
}));

type PrivacyPasswordService = typeof import('./PrivacyPasswordService');

function loadService(): PrivacyPasswordService {
  let service!: PrivacyPasswordService;
  jest.isolateModules(() => {
    service = jest.requireActual('./PrivacyPasswordService');
  });
  return service;
}

describe('PrivacyPasswordService', () => {
  beforeEach(() => {
    mockStoredCredential = null;
    mockBiometricCredential = null;
    mockLockoutCredential = null;
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores a version 2 verifier and accepts the correct password', async () => {
    const service = loadService();

    await expect(service.getPrivacyPasswordStatus()).resolves.toEqual({
      hasPassword: false,
      hint: null,
    });
    await service.setPrivacyPassword('pass1234', { hint: '测试提示' });

    const record = JSON.parse(mockStoredCredential!);
    expect(record).toMatchObject({ version: 2, salt: 'test-salt', hint: '测试提示' });
    await expect(service.verifyPrivacyPassword('pass1234')).resolves.toBe(true);
    await expect(service.getPrivacyPasswordStatus()).resolves.toEqual({
      hasPassword: true,
      hint: '测试提示',
    });
  });

  it('clears biometric preference whenever password is set or changed', async () => {
    const service = loadService();
    mockBiometricCredential = JSON.stringify({ version: 1, enabled: true, passwordVerifier: 'old' });
    await service.setPrivacyPassword('pass1234');
    expect(mockBiometricCredential).toBeNull();

    mockBiometricCredential = JSON.stringify({ version: 1, enabled: true, passwordVerifier: 'old' });
    await service.setPrivacyPassword('pass1234', { currentPassword: 'pass1234' });
    expect(mockBiometricCredential).toBeNull();
  });

  it('enforces the configured password length and complexity rules', async () => {
    const service = loadService();
    const min = service.PRIVACY_PASSWORD_MIN_LENGTH;
    const max = service.PRIVACY_PASSWORD_MAX_LENGTH;
    // 字母 + 数字的边界合法密码
    const validAtMin = 'a1' + 'x'.repeat(Math.max(0, min - 2));
    const validAtMax = 'a1' + 'y'.repeat(Math.max(0, max - 2));

    await expect(service.setPrivacyPassword('x'.repeat(min - 1))).rejects.toThrow();
    await expect(service.setPrivacyPassword('x'.repeat(max + 1))).rejects.toThrow();
    await expect(service.setPrivacyPassword('aaaa')).rejects.toThrow('密码需同时包含字母和数字');
    await expect(service.setPrivacyPassword('1234')).rejects.toThrow('密码需同时包含字母和数字');

    await expect(service.setPrivacyPassword(validAtMin)).resolves.toBeUndefined();
    mockStoredCredential = null;
    await expect(service.setPrivacyPassword(validAtMax)).resolves.toBeUndefined();
  });

  it('serializes concurrent failures and enforces the lockout window', async () => {
    const service = loadService();
    await service.setPrivacyPassword('pass1234');
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);

    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () => service.verifyPrivacyPassword('bad1234')),
    );

    expect(attempts.slice(0, 5).every(result => result.status === 'fulfilled' && result.value === false)).toBe(true);
    expect(attempts[5]).toMatchObject({
      status: 'rejected',
      reason: new Error('尝试次数过多，请稍后再试'),
    });

    now.mockReturnValue(31_001);
    await expect(service.verifyPrivacyPassword('pass1234')).resolves.toBe(true);
  });

  it('verifies a legacy version 1 record and migrates it to version 2', async () => {
    mockStoredCredential = JSON.stringify({
      version: 1,
      salt: 'legacy-salt',
      verifier: 'a'.repeat(64),
      hint: '旧提示',
    });
    const service = loadService();

    await expect(service.verifyPrivacyPassword('pass1234')).resolves.toBe(true);
    expect(JSON.parse(mockStoredCredential!)).toMatchObject({
      version: 2,
      salt: 'legacy-salt',
      hint: '旧提示',
    });
  });

  it('persists lockout deadline across module reloads until it expires', async () => {
    const first = loadService();
    await first.setPrivacyPassword('pass1234');
    const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
    for (let i = 0; i < 5; i += 1) {
      await expect(first.verifyPrivacyPassword('bad1234')).resolves.toBe(false);
    }
    expect(mockLockoutCredential).not.toBeNull();

    // 模拟进程重启后模块重新加载，仍在锁定期内。
    const reloaded = loadService();
    await expect(reloaded.verifyPrivacyPassword('pass1234')).rejects.toThrow('尝试次数过多，请稍后再试');

    now.mockReturnValue(40_001);
    await expect(reloaded.verifyPrivacyPassword('pass1234')).resolves.toBe(true);
    expect(mockLockoutCredential).toBeNull();
  });
});
