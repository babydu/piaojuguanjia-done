let mockStoredCredential: string | null = null;

jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }), { virtual: true });

jest.mock('./SecureCredentialStore', () => ({
  getCredential: jest.fn(async () => mockStoredCredential),
  saveCredential: jest.fn(async (_name: string, value: string) => {
    mockStoredCredential = value;
  }),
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

/**
 * 在同一个模块作用域里取出 react-native、noble mock 与 service：
 * 只有这样，对 NativeModules 的注入、对 pbkdf2Async 的断言才能命中 service 实际使用的同一实例。
 * （jest.isolateModules 会创建独立注册表，跨边界断言 mock 调用次数会拿到 0。）
 */
function load(): {
  NativeModules: Record<string, unknown>;
  pbkdf2Async: jest.Mock;
  service: Service;
} {
  const rn = require('react-native');
  const noble = require('@noble/hashes/pbkdf2.js');
  const service = require('./PrivacyPasswordService') as Service;
  return { NativeModules: rn.NativeModules, pbkdf2Async: noble.pbkdf2Async, service };
}

describe('PrivacyPasswordService native PBKDF2 path', () => {
  beforeEach(() => {
    jest.resetModules();
    mockStoredCredential = null;
  });

  it('uses the native bridge and stores its verifier when available', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    const pbkdf2 = jest.fn(async () => 'native-derived-verifier');
    NativeModules.TicketKeeperPrivacyCrypto = { pbkdf2Sha256: pbkdf2 };

    await service.setPrivacyPassword('pass1234');

    expect(pbkdf2).toHaveBeenCalledWith('pass1234', 'native-test-salt', 210_000, 32);
    expect(pbkdf2Async).not.toHaveBeenCalled();
    expect(JSON.parse(mockStoredCredential!).verifier).toBe('native-derived-verifier');
  });

  it('falls back to JS PBKDF2 when the native bridge rejects', async () => {
    const { NativeModules, pbkdf2Async, service } = load();
    NativeModules.TicketKeeperPrivacyCrypto = {
      pbkdf2Sha256: jest.fn(async () => { throw new Error('native boom'); }),
    };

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
