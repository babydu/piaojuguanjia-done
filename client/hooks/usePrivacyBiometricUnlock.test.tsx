import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';
import Toast from 'react-native-toast-message';
import { authenticatePrivacyBiometric, getPrivacyBiometricState } from '@/services/security/PrivacyBiometricService';
import { usePrivacyBiometricUnlock } from './usePrivacyBiometricUnlock';

jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
let mockFocusCallback: (() => void) | null = null;
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => {
    require('react').useEffect(() => {
      mockFocusCallback = callback;
      callback();
      return () => { if (mockFocusCallback === callback) mockFocusCallback = null; };
    }, [callback]);
  },
}));
jest.mock('@/services/security/PrivacyBiometricService', () => ({
  getPrivacyBiometricState: jest.fn(),
  authenticatePrivacyBiometric: jest.fn(),
}));
jest.mock('@/services/security/PrivacySession', () => ({
  getPrivacySessionGeneration: jest.fn(() => 7),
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
  const originalAppState = Object.getOwnPropertyDescriptor(AppState, 'currentState')!;

  beforeEach(() => {
    Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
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

  it('refreshes availability on focus and when returning to foreground', async () => {
    const appStateAdd = jest.spyOn(AppState, 'addEventListener');
    const { result, tree } = await renderHook(jest.fn());
    expect(result.current.biometricAvailable).toBe(true);

    getState.mockResolvedValue({ supported: true, enabled: false, unavailableReason: null });
    await act(async () => { mockFocusCallback?.(); });
    expect(result.current.biometricAvailable).toBe(false);

    getState.mockResolvedValue({ supported: true, enabled: true, unavailableReason: null });
    const onChange = appStateAdd.mock.calls[0][1] as (state: string) => void;
    await act(async () => { onChange('active'); });
    expect(result.current.biometricAvailable).toBe(true);

    appStateAdd.mockRestore();
    await act(async () => { tree.unmount(); });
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

  it('does not unlock when app leaves active state or session generation changes during prompt', async () => {
    const { getPrivacySessionGeneration } = require('@/services/security/PrivacySession');
    const onUnlocked = jest.fn();
    const { result, tree } = await renderHook(onUnlocked);
    const descriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState')!;

    try {
      Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'background' });
      await act(async () => { await result.current.unlockWithBiometrics(); });
      expect(onUnlocked).not.toHaveBeenCalled();

      Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
      (getPrivacySessionGeneration as jest.Mock).mockReturnValueOnce(7).mockReturnValueOnce(8);
      await act(async () => { await result.current.unlockWithBiometrics(); });
      expect(onUnlocked).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(AppState, 'currentState', descriptor);
      (getPrivacySessionGeneration as jest.Mock).mockReturnValue(7);
    }
    await act(async () => { tree.unmount(); });
  });

  it('does not call back after unmounting mid-prompt', async () => {
    const onUnlocked = jest.fn();
    const { result, tree } = await renderHook(onUnlocked);
    let resolveAuth!: (value: { success: true }) => void;
    authenticate.mockReturnValueOnce(new Promise(resolve => { resolveAuth = resolve; }));
    let pending!: Promise<boolean>;
    await act(async () => { pending = result.current.unlockWithBiometrics(); });
    await act(async () => { tree.unmount(); });
    await act(async () => { resolveAuth({ success: true }); await pending; });
    expect(onUnlocked).not.toHaveBeenCalled();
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
