let mockStoredCredential: string | null = null;

jest.mock('./SecureCredentialStore', () => ({
  getCredential: jest.fn(async () => mockStoredCredential),
  saveCredential: jest.fn(async (_name: string, value: string) => {
    mockStoredCredential = value;
  }),
}));

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async (_hash: unknown, password: string) => (
    new Uint8Array(32).fill(password === 'correct-password' ? 1 : 2)
  )),
}));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
  randomUUID: jest.fn(() => 'test-salt'),
  digestStringAsync: jest.fn(async (_algorithm: string, value: string) => (
    value.endsWith(':correct-password') ? 'a'.repeat(64) : 'b'.repeat(64)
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
    await service.setPrivacyPassword('correct-password', { hint: '测试提示' });

    const record = JSON.parse(mockStoredCredential!);
    expect(record).toMatchObject({ version: 2, salt: 'test-salt', hint: '测试提示' });
    await expect(service.verifyPrivacyPassword('correct-password')).resolves.toBe(true);
    await expect(service.getPrivacyPasswordStatus()).resolves.toEqual({
      hasPassword: true,
      hint: '测试提示',
    });
  });

  it('serializes concurrent failures and enforces the lockout window', async () => {
    const service = loadService();
    await service.setPrivacyPassword('correct-password');
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);

    const attempts = await Promise.allSettled(
      Array.from({ length: 6 }, () => service.verifyPrivacyPassword('wrong-password')),
    );

    expect(attempts.slice(0, 5).every(result => result.status === 'fulfilled' && result.value === false)).toBe(true);
    expect(attempts[5]).toMatchObject({
      status: 'rejected',
      reason: new Error('尝试次数过多，请稍后再试'),
    });

    now.mockReturnValue(31_001);
    await expect(service.verifyPrivacyPassword('correct-password')).resolves.toBe(true);
  });

  it('verifies a legacy version 1 record and migrates it to version 2', async () => {
    mockStoredCredential = JSON.stringify({
      version: 1,
      salt: 'legacy-salt',
      verifier: 'a'.repeat(64),
      hint: '旧提示',
    });
    const service = loadService();

    await expect(service.verifyPrivacyPassword('correct-password')).resolves.toBe(true);
    expect(JSON.parse(mockStoredCredential!)).toMatchObject({
      version: 2,
      salt: 'legacy-salt',
      hint: '旧提示',
    });
  });
});
