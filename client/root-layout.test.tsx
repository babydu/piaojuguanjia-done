import React from 'react';
import { AppState } from 'react-native';
import renderer, { act } from 'react-test-renderer';

jest.unmock('@/contexts/I18nProvider');

let mockOperationActive = false;
let mockStackScreenOptions: { gestureEnabled?: boolean } | undefined;

jest.mock('expo-router', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Stack = Object.assign(
    ({ children, screenOptions }: { children: React.ReactNode; screenOptions: { gestureEnabled?: boolean } }) => {
      mockStackScreenOptions = screenOptions;
      return React.createElement(View, null, children);
    },
    { Screen: () => null },
  );
  return { Stack };
});

jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-toast-message', () => () => null);
jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/contexts/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/contexts/AppOperationContext', () => ({
  AppOperationProvider: ({ children }: { children: React.ReactNode }) => children,
  useAppOperation: () => ({ isOperationActive: mockOperationActive }),
}));
jest.mock('@/hooks/useColorScheme', () => ({
  ColorSchemeProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/hooks/useTheme', () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/services/security/PrivacySession', () => ({
  lockPrivacySession: jest.fn(),
}));
jest.mock('@/services/local-storage/LocalTicketService', () => ({
  localTicketService: { flushTicketIndex: jest.fn(async () => undefined) },
}));
jest.mock('@/services/export/PdfExportService', () => ({
  cleanupOldPdfExports: jest.fn(async () => undefined),
}));

import RootLayout from '@/app/_layout';

describe('RootLayout localization boundary', () => {
  afterEach(() => {
    mockOperationActive = false;
    jest.restoreAllMocks();
  });

  it('renders the real I18n provider before any translated navigator', async () => {
    const subscription = { remove: jest.fn() };
    jest.spyOn(AppState, 'addEventListener').mockReturnValue(subscription as never);

    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<RootLayout />);
    });

    expect(tree!.root).toBeDefined();
    expect(mockStackScreenOptions?.gestureEnabled).toBe(true);

    mockOperationActive = true;
    await act(async () => tree!.update(<RootLayout />));
    expect(mockStackScreenOptions?.gestureEnabled).toBe(false);

    expect(subscription.remove).toBeDefined();
    await act(async () => tree!.unmount());
    expect(subscription.remove).toHaveBeenCalledTimes(1);
  });
});
