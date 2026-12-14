jest.mock('react-native', () => ({
  NativeModules: {},
}), { virtual: true });

import { resolveNativePrivacyCrypto } from './NativePrivacyCrypto';

describe('resolveNativePrivacyCrypto', () => {
  it('returns null when the native module is absent', () => {
    expect(resolveNativePrivacyCrypto({})).toBeNull();
    expect(resolveNativePrivacyCrypto(null)).toBeNull();
  });

  it('returns the bridge when the native module is present', () => {
    const bridge = { pbkdf2Sha256: jest.fn() };
    expect(resolveNativePrivacyCrypto({ TicketKeeperPrivacyCrypto: bridge })).toBe(bridge);
  });
});
