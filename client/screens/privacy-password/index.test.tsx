import React from 'react';
import { Switch } from 'react-native';
const Pressable = require('react-native').Pressable;
import renderer, { act } from 'react-test-renderer';
import PrivacyPasswordScreen from './index';
import { disablePrivacyBiometricUnlock, getPrivacyBiometricState } from '@/services/security/PrivacyBiometricService';

let mockFocusEffect: () => void = () => undefined;
const mockGetState = getPrivacyBiometricState as jest.Mock;
const mockDisable = disablePrivacyBiometricUnlock as jest.Mock;

jest.mock('expo-router', () => ({
  useFocusEffect: (cb: () => void) => {
    mockFocusEffect = cb;
    require('react').useEffect(() => cb(), [cb]);
  },
}));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: {}, isDark: false }) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => ({ back: jest.fn() }) }));
jest.mock('@/components/Screen', () => ({ Screen: require('react-native').View }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/ui', () => {
  const R = require('react');
  const { Text } = require('react-native');
  return {
    Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
      R.createElement(require('react-native').Pressable, { accessibilityLabel: label, onPress }, R.createElement(Text, null, label)),
    TextField: () => null,
  };
});
jest.mock('@/services/security/PrivacyPasswordService', () => ({
  getPrivacyPasswordStatus: jest.fn(async () => ({ hasPassword: true, hint: null })),
  getPrivacyPasswordRuleError: () => null,
  setPrivacyPassword: jest.fn(),
  PRIVACY_PASSWORD_HINT_MAX_LENGTH: 100,
  PRIVACY_PASSWORD_MAX_LENGTH: 8,
  PRIVACY_PASSWORD_MIN_LENGTH: 4,
}));
jest.mock('@/services/security/PrivacyBiometricService', () => ({
  getPrivacyBiometricState: jest.fn(),
  enablePrivacyBiometricUnlock: jest.fn(),
  disablePrivacyBiometricUnlock: jest.fn(),
}));

describe('PrivacyPasswordScreen biometric state sync', () => {
  it('refreshes availability on focus and re-reads persisted state after disable failure', async () => {
    mockGetState.mockResolvedValue({ supported: true, enabled: true, unavailableReason: null });
    mockDisable.mockRejectedValue(new Error('fail'));

    let tree!: renderer.ReactTestRenderer;
    await act(async () => { tree = renderer.create(<PrivacyPasswordScreen />); });
    expect(tree.root.findByType(Switch).props.value).toBe(true);

    // 模拟从系统设置返回：硬件录入失效，页面重新聚焦后同步 supported=false 与 enabled=false。
    mockGetState.mockResolvedValue({ supported: false, enabled: false, unavailableReason: 'not_enrolled' });
    await act(async () => { mockFocusEffect(); });
    expect(tree.root.findByType(Switch).props.value).toBe(false);
    expect(tree.root.findByType(Switch).props.disabled).toBe(true);

    // 恢复可用后关闭失败：不信任本地 setState，而是重读持久化状态。
    mockGetState.mockResolvedValue({ supported: true, enabled: true, unavailableReason: null });
    await act(async () => { mockFocusEffect(); });
    mockGetState.mockResolvedValue({ supported: true, enabled: true, unavailableReason: null });
    await act(async () => { tree.root.findByType(Switch).props.onValueChange(false); });
    expect(mockDisable).toHaveBeenCalled();
    expect(tree.root.findByType(Switch).props.value).toBe(true);

    await act(async () => { tree.unmount(); });
  });
});
