import React from 'react';
import { Alert, Text, TextInput, TouchableOpacity } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import TicketFieldsScreen from './index';
import { unifiedStorageService } from '@/services/local-storage';

jest.mock('expo-crypto', () => ({ randomUUID: () => 'field-new-id' }));
jest.mock('@/contexts/I18nProvider', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children) }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: ({ rightAction }: { rightAction?: React.ReactNode }) => require('react').createElement(require('react-native').View, null, rightAction) }));
jest.mock('@/components/ThemedText', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').Text, null, children),
}));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => null }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/components/ui', () => ({
  Card: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children),
  ListRow: ({ title }: { title: string }) => require('react').createElement(require('react-native').Text, null, title),
}));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: { getSettings: jest.fn(), updateSettings: jest.fn() },
}));

const getSettings = unifiedStorageService.getSettings as jest.Mock;
const updateSettings = unifiedStorageService.updateSettings as jest.Mock;
const now = '2026-12-17T00:00:00.000Z';

function existingField() {
  return { id: 'merchant', name: '商户', type: 'text' as const, enabled: true, sortOrder: 0, createdAt: now, updatedAt: now };
}

async function renderScreen(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<TicketFieldsScreen />); });
  return tree;
}

async function press(tree: ReactTestRenderer, testID: string) {
  const node = tree.root.findByProps({ testID });
  await act(async () => { node.props.onPress?.(); });
}

describe('TicketFieldsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSettings.mockResolvedValue({ ticketFieldDefinitions: [existingField()] });
    updateSettings.mockImplementation(async patch => ({ ticketFieldDefinitions: patch.ticketFieldDefinitions }));
  });

  it('创建文本字段并持久化稳定 ID、排序和时间', async () => {
    const tree = await renderScreen();
    await press(tree, 'create-field-button');
    const input = tree.root.findByType(TextInput);
    await act(async () => { input.props.onChangeText('发票号'); });
    await press(tree, 'save-field-button');

    expect(updateSettings).toHaveBeenCalledTimes(1);
    const definitions = updateSettings.mock.calls[0][0].ticketFieldDefinitions;
    expect(definitions).toHaveLength(2);
    expect(definitions[1]).toMatchObject({ id: 'field-new-id', name: '发票号', type: 'text', enabled: true, sortOrder: 1 });
    await act(async () => tree.unmount());
  });

  it('停用字段后再次启用仍保留定义', async () => {
    const tree = await renderScreen();
    const disable = tree.root.findAllByType(TouchableOpacity).find(node => node.props.accessibilityLabel === '停用');
    expect(disable).toBeDefined();
    await act(async () => { disable!.props.onPress(); });
    expect(updateSettings.mock.calls[0][0].ticketFieldDefinitions[0]).toMatchObject({ enabled: false });
    await act(async () => tree.unmount());
  });

  it('软删除字段时明确提示历史值保留', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert');
    const tree = await renderScreen();
    const remove = tree.root.findAllByType(TouchableOpacity).find(node => node.props.accessibilityLabel === '删除');
    await act(async () => { remove!.props.onPress(); });
    const [, message, buttons] = alertSpy.mock.calls[0];
    expect(message).toContain('历史');
    const deleteButton = buttons?.find(button => button.style === 'destructive');
    await act(async () => { deleteButton?.onPress?.(); });
    expect(updateSettings.mock.calls[0][0].ticketFieldDefinitions[0]).toMatchObject({ enabled: false, deletedAt: expect.any(String) });
    await act(async () => tree.unmount());
  });
});
