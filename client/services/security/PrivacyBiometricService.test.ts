let mockStoredCredential: string | null = null;
let mockPasswordCredential: string | null = JSON.stringify({ version: 2, salt: 's', verifier: 'verifier-a' });
const mockPlatform: { OS: 'android' | 'ios' | 'web' } = { OS: 'android' };

const mockHasHardwareAsync = jest.fn(async () => true);
const mockIsEnrolledAsync = jest.fn(async () => true);
const mockSupportedAuthenticationTypesAsync = jest.fn(async () => [1]);
const mockGetEnrolledLevelAsync = jest.fn(async () => 3);
type MockAuthResult = { success: true } | { success: false; error: string };
const mockAuthenticateAsync = jest.fn(async (_options?: unknown): Promise<MockAuthResult> => ({ success: true }));

jest.mock('react-native', () => ({ Platform: mockPlatform }));

jest.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC: 2, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  hasHardwareAsync: () => mockHasHardwareAsync(),
  isEnrolledAsync: () => mockIsEnrolledAsync(),
  supportedAuthenticationTypesAsync: () => mockSupportedAuthenticationTypesAsync(),
  getEnrolledLevelAsync: () => mockGetEnrolledLevelAsync(),
  authenticateAsync: (options?: unknown) => mockAuthenticateAsync(options),
}));

jest.mock('./SecureCredentialStore', () => ({
  getCredential: jest.fn(async (name: string) => (
    name === 'privacy-biometric.v1' ? mockStoredCredential : mockPasswordCredential
  )),
  saveCredential: jest.fn(async (name: string, value: string) => {
    if (name === 'privacy-biometric.v1') mockStoredCredential = value;
    else mockPasswordCredential = value;
  }),
  removeCredential: jest.fn(async (name: string) => {
    if (name === 'privacy-biometric.v1') mockStoredCredential = null;
    else mockPasswordCredential = null;
  }),
}));

type PrivacyBiometricService = typeof import('./PrivacyBiometricService');

function loadService(): PrivacyBiometricService {
  let service!: PrivacyBiometricService;
  jest.isolateModules(() => {
    service = jest.requireActual('./PrivacyBiometricService');
  });
  return service;
}

describe('PrivacyBiometricService', () => {
  beforeEach(() => {
    mockStoredCredential = null;
    mockPasswordCredential = JSON.stringify({ version: 2, salt: 's', verifier: 'verifier-a' });
    mockPlatform.OS = 'android';
    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(true);
    mockSupportedAuthenticationTypesAsync.mockResolvedValue([1]);
    mockGetEnrolledLevelAsync.mockResolvedValue(3);
    mockAuthenticateAsync.mockResolvedValue({ success: true });
    jest.clearAllMocks();
  });

  it('reports supported hardware and persisted enabled state', async () => {
    const service = loadService();
    await expect(service.getPrivacyBiometricState()).resolves.toEqual({
      supported: true,
      enabled: false,
      unavailableReason: null,
    });

    await expect(service.enablePrivacyBiometricUnlock({ promptMessage: '启用', cancelLabel: '取消' })).resolves.toEqual({ success: true });
    expect(JSON.parse(mockStoredCredential!)).toEqual({ version: 1, enabled: true, passwordVerifier: 'verifier-a' });
    await expect(service.getPrivacyBiometricState()).resolves.toEqual({
      supported: true,
      enabled: true,
      unavailableReason: null,
    });
  });

  it('requires biometric level on Android (accepts weak class 2) and enrolled biometrics on iOS', async () => {
    const service = loadService();
    mockGetEnrolledLevelAsync.mockResolvedValue(1);
    await expect(service.getPrivacyBiometricState()).resolves.toEqual({
      supported: false,
      enabled: false,
      unavailableReason: 'weak_only',
    });
    await expect(service.enablePrivacyBiometricUnlock()).resolves.toEqual({ success: false, reason: 'unavailable' });
    expect(mockAuthenticateAsync).not.toHaveBeenCalled();

    // 部分 ROM 将指纹标为 BIOMETRIC_WEAK（level 2），仍应允许指纹解锁。
    mockGetEnrolledLevelAsync.mockResolvedValue(2);
    await expect(service.getPrivacyBiometricState()).resolves.toEqual({
      supported: true,
      enabled: false,
      unavailableReason: null,
    });

    mockPlatform.OS = 'ios';
    await expect(service.getPrivacyBiometricState()).resolves.toEqual({
      supported: true,
      enabled: false,
      unavailableReason: null,
    });
  });

  it('reports unavailable when hardware or enrollment is missing', async () => {
    const service = loadService();
    mockHasHardwareAsync.mockResolvedValue(false);
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ supported: false, unavailableReason: 'no_hardware' });

    mockHasHardwareAsync.mockResolvedValue(true);
    mockIsEnrolledAsync.mockResolvedValue(false);
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ supported: false, unavailableReason: 'not_enrolled' });

    mockIsEnrolledAsync.mockResolvedValue(true);
    mockSupportedAuthenticationTypesAsync.mockResolvedValue([]);
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ supported: false, unavailableReason: 'not_enrolled' });

    mockPlatform.OS = 'web';
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ supported: false, unavailableReason: 'unsupported_platform' });
  });

  it('does not persist the flag when the enabling prompt is cancelled', async () => {
    const service = loadService();
    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' });
    await expect(service.enablePrivacyBiometricUnlock()).resolves.toEqual({ success: false, reason: 'cancelled' });
    expect(mockStoredCredential).toBeNull();
  });

  it('authenticates only when enabled and passes strict native options', async () => {
    const service = loadService();
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'disabled' });
    expect(mockAuthenticateAsync).not.toHaveBeenCalled();

    await service.enablePrivacyBiometricUnlock();
    mockAuthenticateAsync.mockClear();

    await expect(service.authenticatePrivacyBiometric({ promptMessage: '解锁隐私箱', cancelLabel: '取消' })).resolves.toEqual({ success: true });
    expect(mockAuthenticateAsync).toHaveBeenCalledWith({
      promptMessage: '解锁隐私箱',
      cancelLabel: '取消',
      disableDeviceFallback: true,
      biometricsSecurityLevel: 'weak',
      requireConfirmation: false,
    });

    mockPlatform.OS = 'ios';
    mockAuthenticateAsync.mockClear();
    await expect(service.authenticatePrivacyBiometric({ promptMessage: '解锁隐私箱' })).resolves.toEqual({ success: true });
    expect(mockAuthenticateAsync).toHaveBeenCalledWith({
      promptMessage: '解锁隐私箱',
      cancelLabel: '取消',
      disableDeviceFallback: true,
    });
  });

  it('maps native cancellation, lockout and failure errors without unlocking', async () => {
    const service = loadService();
    await service.enablePrivacyBiometricUnlock();

    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'app_cancel' });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'cancelled' });

    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'lockout' });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'lockout' });

    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'authentication_failed' });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'failed' });

    mockAuthenticateAsync.mockResolvedValue({ success: false, error: 'not_enrolled' });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'unavailable' });

    mockAuthenticateAsync.mockRejectedValue(new Error('native failure'));
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'error' });
  });

  it('invalidates legacy unbound flags and flags bound to an old password', async () => {
    const service = loadService();
    mockStoredCredential = JSON.stringify({ version: 1, enabled: true });
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ enabled: false });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'disabled' });

    await service.enablePrivacyBiometricUnlock();
    mockPasswordCredential = JSON.stringify({ version: 2, salt: 's2', verifier: 'verifier-b' });
    await expect(service.getPrivacyBiometricState()).resolves.toMatchObject({ enabled: false });
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'disabled' });
  });

  it('does not enable biometrics when there is no password or password changes during prompt', async () => {
    const service = loadService();
    mockPasswordCredential = null;
    await expect(service.enablePrivacyBiometricUnlock()).resolves.toEqual({ success: false, reason: 'error' });
    expect(mockAuthenticateAsync).not.toHaveBeenCalled();

    mockPasswordCredential = JSON.stringify({ version: 2, salt: 's', verifier: 'verifier-a' });
    mockAuthenticateAsync.mockImplementationOnce(async () => {
      mockPasswordCredential = JSON.stringify({ version: 2, salt: 's2', verifier: 'verifier-b' });
      return { success: true };
    });
    await expect(service.enablePrivacyBiometricUnlock()).resolves.toEqual({ success: false, reason: 'error' });
    expect(mockStoredCredential).toBeNull();
  });

  it('disables unlock and clears the stored preference', async () => {
    const service = loadService();
    await service.enablePrivacyBiometricUnlock();
    await service.disablePrivacyBiometricUnlock();
    expect(mockStoredCredential).toBeNull();
    await expect(service.authenticatePrivacyBiometric()).resolves.toEqual({ success: false, reason: 'disabled' });
  });
});
