import React from 'react';
import renderer, { act } from 'react-test-renderer';
import RecycleBinScreen from './index';

const mockRestore = jest.fn(async (_id: string) => true);
const mockDeleteForever = jest.fn(async (_id: string) => true);
const mockVerifyPassword = jest.fn(async (_pwd: string) => true);
const mockUnlockSession = jest.fn();
const mockAppState = { currentState: 'active' };
let mockGeneration = 10;
let mockBiometricCallback: (() => void | Promise<void>) | undefined;
const mockItems = [{
  id: 't1', title: '私密票据', isPrivate: true, images: [], tags: [], createdAt: '1', updatedAt: '1', trashedAt: '1',
}];

jest.mock('react-native', () => ({
  Platform: { OS: 'android', select: (opts: Record<string, unknown>) => opts.android ?? opts.default },
  StyleSheet: { create: (s: unknown) => s, hairlineWidth: 1 },
  get AppState() { return mockAppState; },
  Pressable: (props: Record<string, unknown>) => require('react').createElement('Pressable', props, props.children),
  TextInput: (props: Record<string, unknown>) => require('react').createElement('TextInput', props),
  View: (props: Record<string, unknown>) => require('react').createElement('View', props),
  Text: (props: Record<string, unknown>) => require('react').createElement('Text', props, props.children),
  FlatList: ({ data, renderItem }: { data: unknown[]; renderItem: (x: unknown) => React.ReactNode }) =>
    <>{data.map(item => renderItem({ item }))}</>,
  ActivityIndicator: () => null,
}));
let mockOnFocus: () => void = () => undefined;
jest.mock('expo-router', () => ({ useFocusEffect: (cb: () => void) => { mockOnFocus = cb; } }));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => null }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: {}, isDark: false }) }));
jest.mock('@/components/ThemedText', () => ({ ThemedText: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/components/Motion', () => ({
  PressableScale: (props: Record<string, unknown>) => require('react').createElement(require('react-native').Pressable, props, props.children),
  MotionModal: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <>{children}</> : null),
}));
jest.mock('@/components/ui', () => {
  const R = require('react');
  const RN = require('react-native');
  return {
    Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
      R.createElement(RN.Pressable, { accessibilityLabel: label, onPress }, R.createElement(RN.Text, null, label)),
    ConfirmDialog: () => null,
    EmptyState: () => null,
    TextField: (props: Record<string, unknown>) => R.createElement(RN.TextInput, props),
    TicketListSkeleton: () => null,
  };
});
jest.mock('@/services/local-storage', () => ({
  localTicketService: {
    getTrashedTickets: async () => mockItems,
    restoreTicket: (id: string) => mockRestore(id),
    permanentlyDeleteTicket: (id: string) => mockDeleteForever(id),
    getTicketImageUri: () => '',
  },
}));
jest.mock('@/services/security/PrivacyPasswordService', () => ({
  verifyPrivacyPassword: (pwd: string) => mockVerifyPassword(pwd),
}));
jest.mock('@/services/security/PrivacySession', () => ({
  getPrivacySessionGeneration: () => mockGeneration,
  isPrivacySessionUnlocked: () => false,
  subscribePrivacySession: () => () => undefined,
  unlockPrivacySession: () => mockUnlockSession(),
}));
jest.mock('@/hooks/usePrivacyBiometricUnlock', () => ({
  usePrivacyBiometricUnlock: (cb: () => void | Promise<void>) => {
    mockBiometricCallback = cb;
    return { biometricAvailable: true, biometricAuthenticating: false, unlockWithBiometrics: jest.fn() };
  },
}));

let tree: renderer.ReactTestRenderer;

async function openUnlockModal() {
  const all = tree.root.findAll(node => node.props.accessibilityLabel === '解锁' && typeof node.props.onPress === 'function');
  const button = all[all.length - 1];
  await act(async () => { button.props.onPress(); });
}

describe('RecycleBinScreen privacy session guards', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockGeneration = 10;
    mockRestore.mockResolvedValue(true);
    mockVerifyPassword.mockResolvedValue(true);
    mockAppState.currentState = 'active';
    await act(async () => { tree = renderer.create(<RecycleBinScreen />); });
    await act(async () => { mockOnFocus(); });
    await openUnlockModal();
  });

  afterEach(async () => {
    await act(async () => { tree.unmount(); });
  });

  it('does not continue restore when biometric succeeds after app backgrounds', async () => {
    mockAppState.currentState = 'background';
    mockGeneration += 1;
    await act(async () => { await mockBiometricCallback?.(); });
    expect(mockUnlockSession).not.toHaveBeenCalled();
    expect(mockRestore).not.toHaveBeenCalled();
  });

  it('does not continue a late biometric callback after modal was cancelled', async () => {
    const lateCallback = mockBiometricCallback;
    const cancelButton = tree.root.findAll(node => node.props.accessibilityLabel === '取消' && typeof node.props.onPress === 'function').at(-1)!;
    await act(async () => { cancelButton.props.onPress(); });
    await act(async () => { await lateCallback?.(); });
    expect(mockUnlockSession).not.toHaveBeenCalled();
    expect(mockRestore).not.toHaveBeenCalled();
  });

  it('restores normally when unlock completes while active and modal open', async () => {
    await act(async () => { await mockBiometricCallback?.(); });
    expect(mockUnlockSession).toHaveBeenCalledTimes(1);
    expect(mockRestore).toHaveBeenCalledWith('t1');
  });
});
