import React from 'react';
import { Switch, Text, TextInput, View } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import SettingsScreen from './index';
import { unifiedStorageService } from '@/services/local-storage';
import { getEndpointCredential } from '@/services/security/SecureCredentialStore';
import { checkForUpdate } from '@/services/updateCheck';

let mockLanguage = 'zh-CN';
const mockSetLanguage = jest.fn(async (language: string) => { mockLanguage = language; });
const mockTranslate = (key: string, params: Record<string, unknown> = {}) =>
  key.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? `{${name}}`));

jest.setTimeout(20_000);

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    require('react').useEffect(callback, [callback]);
  },
}));
jest.mock('@/contexts/I18nProvider', () => ({
  useI18n: () => ({ language: mockLanguage, setLanguage: mockSetLanguage, t: mockTranslate }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({
    theme: require('@/constants/theme').Colors.light,
    isDark: false,
    themeMode: 'system',
    setThemeMode: jest.fn(),
  }),
}));
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children) }));
jest.mock('@/components/AppHeader', () => ({ __esModule: true, default: () => require('react').createElement(require('react-native').View) }));
jest.mock('@/components/ThemedText', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').Text, null, children),
}));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => require('react').createElement(require('react-native').View) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: { initialize: jest.fn(), getSettings: jest.fn(), updateSettings: jest.fn() },
}));
jest.mock('@/services/security/SecureCredentialStore', () => ({
  getEndpointCredential: jest.fn(),
  removeCredential: jest.fn(),
  saveEndpointCredential: jest.fn(),
}));
jest.mock('@/services/backup/WebDavBackupService', () => ({ validateWebDavConfig: jest.fn(value => value) }));
jest.mock('@/services/ai/UserAiService', () => ({
  validateUserApiKey: jest.fn(value => value),
  validateUserLlmConfig: jest.fn(value => value),
}));
jest.mock('@/services/updateCheck', () => ({ checkForUpdate: jest.fn(async () => null), prefetchUpdateInfo: jest.fn() }));

const initialize = unifiedStorageService.initialize as jest.Mock;
const getSettings = unifiedStorageService.getSettings as jest.Mock;
const getCredential = getEndpointCredential as jest.Mock;
const updateSettings = unifiedStorageService.updateSettings as jest.Mock;

const savedSettings = {
  storageMode: 'local-only',
  webdav: { enabled: false, serverUrl: '', username: '', remotePath: '/ticketkeeper' },
  llm: { enabled: false, baseUrl: '', model: '', timeoutMs: 40_000 },
};

/** 共享按钮组件使用 PressableScale，按无障碍标签查找可点击节点。 */
function pressable(tree: ReactTestRenderer, label: string) {
  const result = tree.root.findAll(node => typeof node.props?.onPress === 'function' && node.props?.accessibilityLabel === label)[0];
  if (!result) throw new Error(`Missing pressable: ${label}`);
  return result;
}

async function press(tree: ReactTestRenderer, label: string) {
  await act(async () => {
    pressable(tree, label).props.onPress();
    await new Promise(resolve => setImmediate(resolve));
  });
}

describe('SettingsScreen 加载恢复', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLanguage = 'zh-CN';
    initialize.mockResolvedValue(undefined);
    getSettings.mockResolvedValue(savedSettings);
    getCredential.mockResolvedValue(null);
  });

  it('初始化失败显示错误与重试，重试成功后恢复设置页', async () => {
    initialize.mockRejectedValueOnce(new Error('本地设置读取失败'));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<SettingsScreen />); });
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('本地设置读取失败');

    const retry = tree.root.findAll(node => typeof node.props?.onPress === 'function' && node.props?.accessibilityLabel === '重试');
    expect(retry.length).toBeGreaterThan(0);
    await press(tree, '重试');

    expect(initialize).toHaveBeenCalledTimes(2);
    expect(getSettings).toHaveBeenCalledTimes(1);
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('外观');
    await act(async () => tree.unmount());
  });

  it('旧配置的多模态默认关闭，开启后保存明确授权状态', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<SettingsScreen />); });
    const visionSwitch = () => tree.root.findAllByType(Switch).find(node => node.props.accessibilityLabel === '启用云端多模态识别');
    expect(visionSwitch()?.props.value).toBe(false);
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('开启多模态识别需要配置支持图片输入的云端多模态大模型，不能仅使用文本大模型。');
    expect(tree.root.findAllByType(Text).map(node => node.props.children)).toContain('启用后，主识别流程不再运行本地 OCR；只有主动选择“使用本地 OCR”或使用私密票据时才会运行本地 OCR。');

    await act(async () => { visionSwitch()!.props.onValueChange(true); });
    await press(tree, '保存本地设置');

    expect(updateSettings.mock.calls[0][0].llm.vision).toEqual({ enabled: true });
    await act(async () => tree.unmount());
  });

  it('语言切换不重新读取设置，也不清空未保存密码', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<SettingsScreen />); });
    const passwordInputs = tree.root.findAllByType(TextInput).filter(node => node.props.secureTextEntry);
    expect(passwordInputs).toHaveLength(2);
    await act(async () => { passwordInputs[0].props.onChangeText('draft-secret'); });
    expect(tree.root.findAllByType(TextInput).find(node => node.props.secureTextEntry)?.props.value).toBe('draft-secret');

    await act(async () => {
      await mockSetLanguage('en');
      tree.update(<SettingsScreen />);
    });

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(tree.root.findAllByType(TextInput).filter(node => node.props.secureTextEntry)[0].props.value).toBe('draft-secret');
    await act(async () => tree.unmount());
  });

  it('没有新版本时不渲染额外的更新行', async () => {
    (checkForUpdate as jest.Mock).mockResolvedValueOnce(null);
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<SettingsScreen />); });

    const texts = tree.root.findAllByType(Text).map(node => node.props.children);
    expect(texts).toContain('版本');
    expect(texts.some(text => typeof text === 'string' && text.includes('发现新版本'))).toBe(false);
    expect(texts).not.toContain('点击下载更新');
    await act(async () => tree.unmount());
  });
});
