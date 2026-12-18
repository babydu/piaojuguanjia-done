import React from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import TicketEditScreen from './index';
import { unifiedStorageService } from '@/services/local-storage/UnifiedStorageService';
import Toast from 'react-native-toast-message';
import type { TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';

const mockBack = jest.fn();
const mockPreventDefault = jest.fn();
let mockBeforeRemove: ((event: { preventDefault: () => void }) => void) | null = null;
let mockTicket: Record<string, unknown>;
let mockDefinitions: TicketFieldDefinition[];
const mockTranslate = (key: string) => key;

jest.mock('@/contexts/I18nProvider', () => ({
  useI18n: () => ({
    t: mockTranslate,
    language: 'zh-CN',
  }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({ back: mockBack, replace: jest.fn(), push: jest.fn() }),
  useSafeSearchParams: () => ({ id: 'ticket-1' }),
}));
jest.mock('expo-router', () => ({
  useFocusEffect: jest.fn(),
  useNavigation: () => ({
    addListener: (event: string, callback: (event: { preventDefault: () => void }) => void) => {
      if (event === 'beforeRemove') mockBeforeRemove = callback;
      return jest.fn();
    },
  }),
}));
jest.mock('@/components/Screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children),
}));
jest.mock('@/components/ThemedText', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').Text, null, children),
}));
jest.mock('@/components/AppHeader', () => ({
  __esModule: true,
  default: ({ onBackPress }: { onBackPress?: () => boolean }) => require('react').createElement(require('react-native').TouchableOpacity, {
    accessibilityLabel: 'mock-back',
    onPress: () => { onBackPress?.(); },
  }),
}));
jest.mock('@/components/DropdownPicker', () => ({ DropdownPicker: () => null }));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => require('react').createElement(require('react-native').View) }));
jest.mock('expo-image', () => ({ Image: () => require('react').createElement(require('react-native').View) }));
jest.mock('react-native-modal-datetime-picker', () => ({ __esModule: true, default: () => null }));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('@/services/security/PrivacyPasswordService', () => ({
  getPrivacyPasswordStatus: jest.fn(async () => ({ hasPassword: true, hint: null })),
  verifyPrivacyPassword: jest.fn(),
}));
jest.mock('@/services/security/PrivacySession', () => ({
  isPrivacySessionUnlocked: jest.fn(() => true),
  subscribePrivacySession: jest.fn(() => jest.fn()),
  unlockPrivacySession: jest.fn(),
}));
jest.mock('@/services/local-storage/UnifiedStorageService', () => ({
  unifiedStorageService: {
    getSettings: jest.fn(async () => ({ ticketFieldDefinitions: mockDefinitions })),
    getTicketIndex: jest.fn(async () => ({ tickets: [{ id: 'ticket-1', isPrivate: false }] })),
    getTicket: jest.fn(async () => mockTicket),
    getCollections: jest.fn(async () => []),
    updateTicket: jest.fn(async (_id: string, data: Record<string, unknown>) => ({ ...mockTicket, ...data })),
    resolveTicketImageUri: jest.fn(async (_id: string, path: string) => path),
    clearPrivateImageCache: jest.fn(async () => undefined),
  },
}));

const updateTicket = unifiedStorageService.updateTicket as jest.Mock;
const toastShow = Toast.show as jest.Mock;

function fieldDefinition(
  id: string,
  name: string,
  overrides: Partial<TicketFieldDefinition> = {},
): TicketFieldDefinition {
  return {
    id,
    name,
    type: 'text',
    enabled: true,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function input(tree: ReactTestRenderer, testID: string) {
  return tree.root.find(node => node.props.testID === testID);
}

function texts(tree: ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(node => [node.props.children].flat(Infinity).join(''));
}

jest.setTimeout(20_000);

async function renderScreen(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<TicketEditScreen />);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => {
    const started = Date.now();
    while (Date.now() - started < 3_000) {
      const titleInput = tree.root.findAllByType(TextInput).find(node => node.props.placeholder === '请输入票据标题');
      if (titleInput?.props.value === '展览门票') break;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  });
  return tree;
}

async function save(tree: ReactTestRenderer) {
  const saveButton = tree.root.findAllByType(TouchableOpacity).find(node =>
    node.findAllByType(Text).some(child => child.props.children === '保存'),
  );
  if (!saveButton) throw new Error('Missing save button');
  await act(async () => { await saveButton.props.onPress(); });
}

describe('TicketEditScreen 结构化字段', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockBeforeRemove = null;
    mockPreventDefault.mockClear();
    mockDefinitions = [
      fieldDefinition('seat', '座位'),
      fieldDefinition('note', '备注'),
      fieldDefinition('retired', '旧字段', { enabled: false }),
      fieldDefinition('deleted', '已删除', { deletedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    mockTicket = {
      id: 'ticket-1',
      localPath: '/tickets/ticket-1',
      title: '展览门票',
      summary: null,
      notes: null,
      location: null,
      ticketDate: null,
      expiryDate: null,
      ocrText: null,
      collectionId: null,
      isPrivate: false,
      amount: '88.00',
      currency: 'CNY',
      customFields: {
        seat: 'A区',
        note: '待清空',
        retired: '停用历史值',
        deleted: '删除历史值',
        legacy_unknown: '缺失定义历史值',
      },
      images: [],
      tags: [],
    };
  });

  it('更新活动字段、删除已清空活动值，并保留全部停用/删除/未知历史值', async () => {
    const tree = await renderScreen();
    expect(texts(tree)).toEqual(expect.arrayContaining(['停用历史值', '删除历史值', '缺失定义历史值']));

    await act(async () => { input(tree, 'ticket-amount-input').props.onChangeText('128.5'); });
    await act(async () => { input(tree, 'custom-field-seat').props.onChangeText('B区'); });
    await act(async () => { input(tree, 'custom-field-note').props.onChangeText(''); });
    await save(tree);

    expect(toastShow).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(updateTicket).toHaveBeenCalledTimes(1);
    const [id, data] = updateTicket.mock.calls[0];
    expect(id).toBe('ticket-1');
    expect(data).toMatchObject({
      amount: '128.50',
      currency: 'CNY',
      customFields: {
        seat: 'B区',
        retired: '停用历史值',
        deleted: '删除历史值',
        legacy_unknown: '缺失定义历史值',
      },
    });
    expect(data.customFields).not.toHaveProperty('note');
    await act(async () => tree.unmount());
  });

  it('清空金额时显式提交 undefined，确保旧 amount/currency 被删除', async () => {
    mockTicket.amount = '88.00';
    mockTicket.currency = 'USD';
    const tree = await renderScreen();
    await act(async () => { input(tree, 'ticket-amount-input').props.onChangeText(''); });
    await save(tree);

    const data = updateTicket.mock.calls[0][1];
    expect(data).toHaveProperty('amount', undefined);
    expect(data).toHaveProperty('currency', undefined);
    expect(data.customFields).toEqual(mockTicket.customFields);
    await act(async () => tree.unmount());
  });

  it('新字段变化会进入未保存离开确认，保存校验失败时不调用 updateTicket', async () => {
    const tree = await renderScreen();
    await act(async () => { input(tree, 'custom-field-seat').props.onChangeText('C区'); });
    act(() => { mockBeforeRemove?.({ preventDefault: mockPreventDefault }); });
    expect(mockPreventDefault).toHaveBeenCalledTimes(1);

    await act(async () => { input(tree, 'ticket-amount-input').props.onChangeText('-2'); });
    await save(tree);
    expect(updateTicket).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error',
      text1: '请检查金额和自定义字段',
    }));
    await act(async () => tree.unmount());
  });
});
