import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import Toast from 'react-native-toast-message';
import { authenticatePrivacyBiometric, getPrivacyBiometricState } from '@/services/security/PrivacyBiometricService';
import { usePrivacyBiometricUnlock } from './usePrivacyBiometricUnlock';

jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/services/security/PrivacyBiometricService', () => ({
  getPrivacyBiometricState: jest.fn(),
  authenticatePrivacyBiometric: jest.fn(),
}));

const getState = getPrivacyBiometricState as jest.Mock;
const authenticate = authenticatePrivacyBiometric as jest.Mock;
const toastShow = (Toast as unknown as { show: jest.Mock }).show;

type HookResult = ReturnType<typeof usePrivacyBiometricUnlock>;

async function renderHook(onUnlocked: () => void | Promise<void>) {
  const result = { current: null as unknown as HookResult };
  function Harness() {
    result.current = usePrivacyBiometricUnlock(onUnlocked);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(Harness));
  });
  return { result, tree };
}

describe('usePrivacyBiometricUnlock', () => {
  beforeEach(() => {
    getState.mockResolvedValue({ supported: true, enabled: true, unavailableReason: null });
    authenticate.mockResolvedValue({ success: true });
    jest.clearAllMocks();
  });

  it('marks biometrics available only when enabled on device', async () => {
    const { result, tree } = await renderHook(jest.fn());
    expect(result.current.biometricAvailable).toBe(true);
    await act(async () => { tree.unmount(); });

    getState.mockResolvedValue({ supported: true, enabled: false, unavailableReason: null });
    const disabled = await renderHook(jest.fn());
    expect(disabled.result.current.biometricAvailable).toBe(false);
    await act(async () => { disabled.tree.unmount(); });
  });

  it('calls onUnlocked only after successful authentication', async () => {
    const onUnlocked = jest.fn();
    const { result, tree } = await renderHook(onUnlocked);

    let outcome = false;
    await act(async () => {
      outcome = await result.current.unlockWithBiometrics();
    });
    expect(outcome).toBe(true);
    expect(onUnlocked).toHaveBeenCalledTimes(1);
    expect(authenticate).toHaveBeenCalledWith({
      promptMessage: '验证生物识别以解锁隐私箱',
      cancelLabel: '取消',
    });
    await act(async () => { tree.unmount(); });
  });

  it('keeps the session locked and notifies the user on cancellation, failure and unavailable', async () => {
    const onUnlocked = jest.fn();
    const { result, tree } = await renderHook(onUnlocked);

    authenticate.mockResolvedValue({ success: false, reason: 'cancelled' });
    await act(async () => { await result.current.unlockWithBiometrics(); });
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();

    authenticate.mockResolvedValue({ success: false, reason: 'failed' });
    await act(async () => { await result.current.unlockWithBiometrics(); });
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith({
      type: 'error',
      text1: '生物识别验证失败，请使用密码解锁',
    });

    authenticate.mockResolvedValue({ success: false, reason: 'lockout' });
    await act(async () => { await result.current.unlockWithBiometrics(); });
    expect(toastShow).toHaveBeenCalledWith({
      type: 'error',
      text1: '生物识别已暂时锁定，请使用密码解锁',
    });

    authenticate.mockResolvedValue({ success: false, reason: 'unavailable' });
    await act(async () => { await result.current.unlockWithBiometrics(); });
    expect(result.current.biometricAvailable).toBe(false);
    expect(toastShow).toHaveBeenCalledWith({
      type: 'info',
      text1: '生物识别不可用，请使用密码解锁',
    });
    expect(onUnlocked).not.toHaveBeenCalled();
    await act(async () => { tree.unmount(); });
  });
});
