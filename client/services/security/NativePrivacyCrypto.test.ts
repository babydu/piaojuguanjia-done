jest.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }), { virtual: true });

import { NativeModules } from 'react-native';
import { nativePrivacyCrypto } from './NativePrivacyCrypto';

describe('nativePrivacyCrypto', () => {
  afterEach(() => {
    delete (NativeModules as { TicketKeeperPrivacyCrypto?: unknown }).TicketKeeperPrivacyCrypto;
  });

  it('returns null when the native module is absent', () => {
    expect(nativePrivacyCrypto()).toBeNull();
  });

  it('returns the bridge when the native module is present on Android', () => {
    const bridge = { pbkdf2Sha256: jest.fn() };
    (NativeModules as { TicketKeeperPrivacyCrypto?: typeof bridge }).TicketKeeperPrivacyCrypto = bridge;
    expect(nativePrivacyCrypto()).toBe(bridge);
  });
});
