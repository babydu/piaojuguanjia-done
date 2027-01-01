import React from 'react';
import { Modal } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import AppHeader from './index';

jest.mock('@expo/vector-icons', () => ({ FontAwesome6: 'FontAwesome6' }));
jest.mock('expo-router', () => ({ usePathname: () => '/' }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    isDark: false,
    theme: new Proxy({}, { get: () => '#fff' }),
  }),
}));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({ push: jest.fn(), navigate: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));
jest.mock('@/components/Motion', () => {
  const ReactLib = require('react');
  return {
    FadeSlideIn: ({ children }: { children: React.ReactNode }) => ReactLib.createElement(ReactLib.Fragment, null, children),
    PressableScale: ({ children, ...props }: { children?: React.ReactNode }) => ReactLib.createElement('PressableScale', props, children),
    useReducedMotion: () => true,
  };
});

describe('AppHeader menu modal', () => {
  it('keeps statusBarTranslucent false so the menu scrim does not cover the phone status bar', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<AppHeader />); });
    const openButton = tree.root.findByProps({ accessibilityLabel: '打开菜单' });
    await act(async () => { openButton.props.onPress(); });
    const modal = tree.root.findByType(Modal);
    expect(modal.props.statusBarTranslucent).toBe(false);
    await act(async () => { tree.unmount(); });
  });
});
