let mockStoredCredential: string | null = null;

jest.mock('./NativePrivacyCrypto', () => ({
  nativePrivacyCrypto: jest.fn(),
}));

jest.mock('./SecureCredentialStore', () => ({
  getCredential: jest.fn(async (name: string) => (name === 'privacy-password-lockout.v1' ? null : mockStoredCredential)),
  saveCredential: jest.fn(async (_name: string, value: string) => {
    mockStoredCredential = value;
  }),
  removeCredential: jest.fn(async () => undefined),
}));

jest.mock('@noble/hashes/pbkdf2.js', () => ({
  pbkdf2Async: jest.fn(async () => new Uint8Array(32).fill(7)),
}));

jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { HEX: 'hex' },
  randomUUID: jest.fn(() => 'native-test-salt'),
  digestStringAsync: jest.fn(),
}));

type Service = typeof import('./PrivacyPasswordService');

function load(): {
  nativePrivacyCrypto: jest.Mock;
  pbkdf2Async: jest.Mock;
  service: Service;
} {
  const native = require('./NativePrivacyCrypto');
  const noble = require('@noble/hashes/pbkdf2.js');
  const service = require('./PrivacyPasswordService') as Service;
  return { nativePrivacyCrypto: native.nativePrivacyCrypto, pbkdf2Async: noble.pbkdf2Async, service };
}

describe('PrivacyPasswordService native PBKDF2 path', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const { nativePrivacyCrypto } = load();
    nativePrivacyCrypto.mockReturnValue(null);
    mockStoredCredential = null;
  });

  it('uses the native bridge and stores its verifier when available', async () => {
    const { nativePrivacyCrypto, pbkdf2Async, service } = load();
    const pbkdf2 = jest.fn(async () => 'native-derived-verifier');
    nativePrivacyCrypto.mockReturnValue({ pbkdf2Sha256: pbkdf2 });

    await service.setPrivacyPassword('pass1234');

    expect(pbkdf2).toHaveBeenCalledWith('pass1234', 'native-test-salt', 210_000, 32);
    expect(pbkdf2Async).not.toHaveBeenCalled();
    expect(JSON.parse(mockStoredCredential!).verifier).toBe('native-derived-verifier');
  });

  it('falls back to JS PBKDF2 when the native bridge rejects', async () => {
    const { nativePrivacyCrypto, pbkdf2Async, service } = load();
    nativePrivacyCrypto.mockReturnValue({
      pbkdf2Sha256: jest.fn(async () => { throw new Error('native boom'); }),
    });

    await service.setPrivacyPassword('pass1234');

    expect(pbkdf2Async).toHaveBeenCalled();
    expect(JSON.parse(mockStoredCredential!).verifier).toBeDefined();
  });

  it('falls back to JS PBKDF2 when the native module is absent', async () => {
    const { pbkdf2Async, service } = load();

    await service.setPrivacyPassword('pass1234');

    expect(pbkdf2Async).toHaveBeenCalled();
    expect(JSON.parse(mockStoredCredential!).verifier).toBeDefined();
  });
});
