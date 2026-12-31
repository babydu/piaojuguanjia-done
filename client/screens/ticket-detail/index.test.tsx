import React from 'react';
import { Text, View } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import TicketDetailScreen from './index';
import { unifiedStorageService } from '@/services/local-storage';

let mockParams: { id: string } = { id: 'ticket-a' };
let mockFocusCallbacks: Array<() => void | (() => void)> = [];
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };
const mockFormatDate = jest.fn((value: Date) =>
  `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`,
);

jest.setTimeout(20_000);
jest.mock('@/contexts/I18nProvider', () => ({
  useI18n: () => ({
    language: 'zh-CN',
    t: (key: string) => key,
    formatDate: mockFormatDate,
  }),
}));

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    require('react').useEffect(() => {
      mockFocusCallbacks.push(callback);
      callback();
      return () => { mockFocusCallbacks = mockFocusCallbacks.filter(item => item !== callback); };
    }, [callback]);
  },
}));
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeSearchParams: () => mockParams,
  useSafeRouter: () => mockRouter,
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children) }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: () => require('react').createElement(require('react-native').View) }));
jest.mock('@/components/ThemedText', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').Text, null, children),
}));
jest.mock('@/components/ThemedView', () => ({ ThemedView: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children) }));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => require('react').createElement(require('react-native').View) }));
jest.mock('expo-image', () => ({ Image: () => require('react').createElement(require('react-native').View) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: {
    getTicketIndex: jest.fn(),
    getTicket: jest.fn(),
    getSettings: jest.fn(),
    resolveTicketImageUri: jest.fn(),
    deleteTicket: jest.fn(),
  },
}));
jest.mock('@/services/security/PrivacyPasswordService', () => ({
  getPrivacyPasswordStatus: jest.fn(),
  verifyPrivacyPassword: jest.fn(),
}));
jest.mock('@/services/security/PrivacySession', () => ({
  isPrivacySessionUnlocked: () => true,
  subscribePrivacySession: () => () => undefined,
  unlockPrivacySession: jest.fn(),
}));
jest.mock('react-native-gesture-handler', () => {
  const chain = () => {
    const gesture: Record<string, unknown> = {};
    ['onBegin', 'onUpdate', 'onEnd', 'onTouchesMove', 'manualActivation', 'numberOfTaps'].forEach(name => {
      gesture[name] = () => gesture;
    });
    return gesture;
  };
  return {
    Gesture: { Pinch: chain, Pan: chain, Tap: chain, Simultaneous: chain },
    GestureDetector: ({ children }: { children: React.ReactNode }) => children,
    GestureHandlerRootView: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children),
  };
});
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { View: require('react-native').View },
  runOnJS: (fn: unknown) => fn,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
}));

const getTicketIndex = unifiedStorageService.getTicketIndex as jest.Mock;
const getTicket = unifiedStorageService.getTicket as jest.Mock;
const getSettings = unifiedStorageService.getSettings as jest.Mock;

function ticket(id: string, title: string, ticketDate: string | null = null) {
  return {
    id, title, ticketDate, expiryDate: null, summary: null, ocrText: null,
    collectionId: null, collectionName: null, location: null, notes: null,
    isPrivate: false, createdAt: '2026-01-01T00:00:00.000Z',
    localPath: `file:///tickets/${id}.json`, images: [], tags: [],
  };
}

describe('TicketDetailScreen 加载与日期', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockParams = { id: 'ticket-a' };
    mockFocusCallbacks = [];
    getTicketIndex.mockResolvedValue({ tickets: [] });
    getSettings.mockResolvedValue({ ticketFieldDefinitions: [] });
  });

  it('ID 变化后忽略旧请求的迟到响应', async () => {
    let resolveOld!: (value: ReturnType<typeof ticket>) => void;
    const oldRequest = new Promise<ReturnType<typeof ticket>>(resolve => { resolveOld = resolve; });
    getTicket.mockImplementation((id: string) => id === 'ticket-a' ? oldRequest : Promise.resolve(ticket(id, '新票据')));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketDetailScreen />); });

    mockParams = { id: 'ticket-b' };
    await act(async () => { tree.update(<TicketDetailScreen />); });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('新票据');

    await act(async () => { resolveOld(ticket('ticket-a', '旧票据')); });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('新票据');
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).not.toContain('旧票据');
    await act(async () => tree.unmount());
  });

  it('编辑返回重新聚焦时刷新票据', async () => {
    getTicket.mockResolvedValueOnce(ticket('ticket-a', '编辑前')).mockResolvedValueOnce(ticket('ticket-a', '编辑后'));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketDetailScreen />); });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('编辑前');

    await act(async () => { mockFocusCallbacks.forEach(cb => cb()); });
    expect(getTicket).toHaveBeenCalledTimes(2);
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('编辑后');
    await act(async () => tree.unmount());
  });

  it('显示金额、自定义字段及已删除定义的历史值', async () => {
    getSettings.mockResolvedValue({
      ticketFieldDefinitions: [{
        id: 'merchant', name: '商户', type: 'text', enabled: true, sortOrder: 0,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    getTicket.mockResolvedValue({
      ...ticket('ticket-a', '金额票据'),
      amount: '88.50', currency: 'CNY',
      customFields: { merchant: '测试商户', removed: '历史内容' },
    });
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketDetailScreen />); });
    const text = tree.root.findAllByType(Text).map(node => node.props.children).flat().join('|');
    expect(text).toContain('88.50');
    expect(text).toContain('测试商户');
    expect(text).toContain('历史内容');
    expect(text).not.toContain('removed');
    await act(async () => tree.unmount());
  });

  it('YYYY-MM-DD 按本地日期显示，负时区不减一天', async () => {
    getTicket.mockResolvedValue(ticket('ticket-a', '日期票据', '2026-03-09'));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketDetailScreen />); });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('2026-03-09');
    const formatted = mockFormatDate.mock.calls.at(-1)?.[0];
    expect(formatted?.getHours()).toBe(0);
    expect([formatted?.getFullYear(), formatted?.getMonth(), formatted?.getDate()]).toEqual([2026, 2, 9]);
    await act(async () => tree.unmount());
  });
});
