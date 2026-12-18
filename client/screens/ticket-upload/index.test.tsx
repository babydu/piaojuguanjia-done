import React from 'react';
import { BackHandler, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import TicketUploadScreen from './index';
import { unifiedStorageService } from '@/services/local-storage';
import { getPrivacyPasswordStatus } from '@/services/security/PrivacyPasswordService';
import { getLlmEndpointHost, recognizeTicketWithCloudVision } from '@/services/ai/CloudTicketRecognitionService';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
let mockBackHandler: (() => boolean) | null = null;

jest.setTimeout(20_000);

jest.mock('@/contexts/I18nProvider', () => ({
  useI18n: () => ({ t: (key: string, params: Record<string, unknown> = {}) => key === '证件' ? 'ID document' : key.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? `{${name}}`)) }),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('@/components/Screen', () => ({ Screen: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').View, null, children) }));
jest.mock('@/components/ThemedText', () => ({
  ThemedText: ({ children }: { children: React.ReactNode }) => require('react').createElement(require('react-native').Text, null, children),
}));
jest.mock('@expo/vector-icons', () => ({ FontAwesome6: () => require('react').createElement(require('react-native').View) }));
jest.mock('expo-image', () => ({ Image: () => require('react').createElement(require('react-native').View) }));
jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('react-native-modal-datetime-picker', () => ({ __esModule: true, default: () => null }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///original.jpg' }] })),
}));
jest.mock('expo-location', () => ({ requestForegroundPermissionsAsync: jest.fn(), getCurrentPositionAsync: jest.fn(), reverseGeocodeAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({ getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })), deleteAsync: jest.fn(async () => undefined) }));
jest.mock('@/components/ImageEditor', () => ({
  ImageEditorModal: ({ visible, onSave }: { visible: boolean; onSave: (uri: string) => void }) => visible
    ? require('react').createElement(require('react-native').TouchableOpacity, { accessibilityLabel: 'mock-save-image', onPress: () => onSave('file:///edited.jpg') })
    : null,
}));
jest.mock('@/services/local-storage', () => ({
  unifiedStorageService: {
    initialize: jest.fn(async () => undefined),
    getCollections: jest.fn(async () => []),
    getTags: jest.fn(async () => []),
    getSettings: jest.fn(async () => ({ aiServiceEnabled: true })),
    createTicket: jest.fn(),
  },
}));
jest.mock('@/services/security/PrivacyPasswordService', () => ({ getPrivacyPasswordStatus: jest.fn() }));
jest.mock('@/services/ai/UserAiService', () => ({ requestLlmTicketOrganization: jest.fn() }));
jest.mock('@/services/ai/CloudTicketRecognitionService', () => ({
  getLlmEndpointHost: jest.fn(() => 'api.example.test'),
  recognizeTicketWithCloudVision: jest.fn(),
}));
jest.mock('@/services/ai/LocalOcrService', () => ({ recognizeLocalOcrText: jest.fn() }));
jest.mock('@/services/ai/LocalTagSuggester', () => ({ suggestTagsFromText: jest.fn(() => []) }));

const createTicket = unifiedStorageService.createTicket as jest.Mock;
const passwordStatus = getPrivacyPasswordStatus as jest.Mock;
const getSettings = unifiedStorageService.getSettings as jest.Mock;
const recognizeVision = recognizeTicketWithCloudVision as jest.Mock;
const recognizeLocalOcr = jest.requireMock('@/services/ai/LocalOcrService').recognizeLocalOcrText as jest.Mock;
const toastShow = jest.requireMock('react-native-toast-message').show as jest.Mock;
let visionEnabled = false;
let fieldDefinitions: Array<Record<string, unknown>> = [];

function button(tree: ReactTestRenderer, label: string) {
  const result = tree.root.findAllByType(TouchableOpacity).find(node => node.props.accessibilityLabel === label);
  if (!result) throw new Error(`Missing button: ${label}`);
  return result;
}

/** 共享弹窗组件使用 PressableScale，按无障碍标签查找可点击节点。 */
function pressable(tree: ReactTestRenderer, label: string) {
  const result = tree.root.findAll(node => typeof node.props?.onPress === 'function' && node.props?.accessibilityLabel === label)[0];
  if (!result) throw new Error(`Missing pressable: ${label}`);
  return result;
}

function texts(tree: ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(node => [node.props.children].flat(Infinity).join(''));
}

function hasDialog(tree: ReactTestRenderer, title: string): boolean {
  return texts(tree).some(text => text === title);
}

async function prepareDraft(tree: ReactTestRenderer) {
  await act(async () => { await button(tree, '从相册选择图片').props.onPress(); });
  await act(async () => { await button(tree, 'mock-save-image').props.onPress(); });
  const title = tree.root.findAllByType(TextInput).find(node => node.props.placeholder === '给票据起个名字');
  await act(async () => { title!.props.onChangeText('测试票据'); });
}

describe('TicketUploadScreen 提交与草稿保护', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockBackHandler = null;
    visionEnabled = false;
    fieldDefinitions = [];
    getSettings.mockImplementation(async () => ({
      aiServiceEnabled: true,
      ticketFieldDefinitions: fieldDefinitions,
      llm: { enabled: true, baseUrl: 'https://api.example.test/v1', model: 'vision-model', timeoutMs: 40_000, vision: { enabled: visionEnabled } },
    }));
    recognizeLocalOcr.mockResolvedValue('本地识别文本');
    recognizeVision.mockResolvedValue({
      transcription: '展览门票 2026-12-31',
      documentType: '门票',
      ticketDate: '2026-12-31',
      organization: { title: '展览门票', summary: '入场凭证', tags: ['展览'] },
      uncertainFields: [],
      warnings: [],
    });
    createTicket.mockResolvedValue({ id: 'created' });
    passwordStatus.mockResolvedValue({ hasPassword: true });
    jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      mockBackHandler = handler;
      return { remove: jest.fn() };
    });
  });

  afterEach(() => jest.restoreAllMocks());

  it('私密密码异步检查期间同步 ref 阻止双击重复创建', async () => {
    let resolvePassword!: (value: { hasPassword: boolean }) => void;
    passwordStatus.mockReturnValue(new Promise(resolve => { resolvePassword = resolve; }));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    await act(async () => { await button(tree, '隐私票据').props.onPress(); });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = button(tree, '保存票据').props.onPress();
      second = button(tree, '保存票据').props.onPress();
    });
    expect(passwordStatus).toHaveBeenCalledTimes(1);
    expect(createTicket).not.toHaveBeenCalled();

    await act(async () => {
      resolvePassword({ hasPassword: true });
      await Promise.all([first, second]);
    });
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    await act(async () => tree.unmount());
  });

  it('提交复制完成前禁止删除已编辑草稿，避免清理源图导致保存失败', async () => {
    let resolveCreate!: (value: { id: string }) => void;
    createTicket.mockReturnValue(new Promise(resolve => { resolveCreate = resolve; }));
    const fileSystem = jest.requireMock('expo-file-system/legacy');
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);

    let submission!: Promise<void>;
    act(() => { submission = button(tree, '保存票据').props.onPress(); });
    await act(async () => { await Promise.resolve(); });
    const remove = tree.root.find(node => node.props.testID === 'remove-image-0');
    expect(remove.props.disabled).toBe(true);
    await act(async () => { remove.props.onPress(); });
    expect(fileSystem.deleteAsync).not.toHaveBeenCalled();
    expect(createTicket).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCreate({ id: 'created' });
      await submission;
    });
    await act(async () => tree.unmount());
  });

  it('创建失败后 finally 释放提交锁，允许重试', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    createTicket.mockRejectedValueOnce(new Error('创建失败'));
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);

    await act(async () => { await button(tree, '保存票据').props.onPress(); });
    expect(button(tree, '保存票据').props.disabled).toBe(false);
    await act(async () => { await button(tree, '保存票据').props.onPress(); });
    expect(createTicket).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  it('云端多模态必须逐次确认，选择图片和取消时都不会运行本地 OCR 或上传', async () => {
    visionEnabled = true;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    expect(recognizeLocalOcr).not.toHaveBeenCalled();
    const smart = tree.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text).some(text => text.props.children === '云端多模态识别'));
    await act(async () => { await smart!.props.onPress(); });

    expect(hasDialog(tree, '允许上传票据图片？')).toBe(true);
    expect(texts(tree).some(text => text.includes('api.example.test'))).toBe(true);
    expect(recognizeLocalOcr).not.toHaveBeenCalled();
    expect(recognizeVision).not.toHaveBeenCalled();
    await act(async () => { pressable(tree, '取消').props.onPress(); });
    expect(recognizeLocalOcr).not.toHaveBeenCalled();
    expect(recognizeVision).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('确认后直接发送全部图片并填充多模态结果，不运行本地 OCR', async () => {
    visionEnabled = true;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    const smart = tree.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text).some(text => text.props.children === '云端多模态识别'));
    await act(async () => { await smart!.props.onPress(); });
    await act(async () => { await pressable(tree, '允许并识别').props.onPress(); });

    expect(recognizeVision).toHaveBeenCalledTimes(1);
    expect(recognizeLocalOcr).not.toHaveBeenCalled();
    expect(recognizeVision.mock.calls[0][1]).toEqual(['file:///edited.jpg']);
    expect(recognizeVision.mock.calls[0][2].isPrivate).toBe(false);
    expect(tree.root.findAllByType(TextInput).find(node => node.props.placeholder === '票据内容概述（可AI自动生成）')?.props.value).toBe('入场凭证');
    await act(async () => tree.unmount());
  });

  it('已启用多模态时仍可手动选择不上传图片的本地 OCR', async () => {
    visionEnabled = true;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    const local = tree.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text).some(text => text.props.children === '使用本地 OCR'));
    await act(async () => { await local!.props.onPress(); });

    expect(recognizeLocalOcr).toHaveBeenCalledTimes(1);
    expect(recognizeVision).not.toHaveBeenCalled();
    expect(hasDialog(tree, '允许上传票据图片？')).toBe(false);
    await act(async () => tree.unmount());
  });

  it('私密票据即使已启用多模态也只调用本地 OCR', async () => {
    visionEnabled = true;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    await act(async () => { await button(tree, '隐私票据').props.onPress(); });
    const smart = tree.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text).some(text => text.props.children === '智能识别'));
    await act(async () => { await smart!.props.onPress(); });

    expect(recognizeLocalOcr).toHaveBeenCalledTimes(1);
    expect(recognizeVision).not.toHaveBeenCalled();
    expect(hasDialog(tree, '允许上传票据图片？')).toBe(false);
    await act(async () => tree.unmount());
  });

  it('英文界面点击预设标签时仍持久化稳定标识', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    const preset = tree.root.findAllByType(TouchableOpacity).find(node =>
      node.findAllByType(Text).some(text => text.props.children === 'ID document'),
    );
    expect(preset).toBeDefined();
    await act(async () => { await preset!.props.onPress(); });
    await act(async () => { await button(tree, '保存票据').props.onPress(); });

    expect(createTicket.mock.calls[0][0].tags).toContain('证件');
    await act(async () => tree.unmount());
  });

  it('提交规范化金额、币种和活动自定义字段', async () => {
    fieldDefinitions = [{
      id: 'seat', name: '座位', type: 'text', enabled: true, sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }];
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);

    const amount = tree.root.find(node => node.props.testID === 'ticket-amount-input');
    const seat = tree.root.find(node => node.props.testID === 'custom-field-seat');
    await act(async () => { amount.props.onChangeText('88.5'); });
    await act(async () => { seat.props.onChangeText('A区'); });
    await act(async () => { await button(tree, '保存票据').props.onPress(); });

    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(createTicket.mock.calls[0][0]).toMatchObject({
      amount: '88.50',
      currency: 'CNY',
      customFields: { seat: 'A区' },
    });
    await act(async () => tree.unmount());
  });

  it('非法金额阻止创建并 Toast 提示，释放提交锁后可修改重试', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    const amount = tree.root.find(node => node.props.testID === 'ticket-amount-input');
    await act(async () => { amount.props.onChangeText('-1'); });

    await act(async () => { await button(tree, '保存票据').props.onPress(); });
    expect(createTicket).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error',
      text1: '请检查金额和自定义字段',
    }));
    expect(button(tree, '保存票据').props.disabled).toBe(false);

    await act(async () => { amount.props.onChangeText('0'); });
    await act(async () => { await button(tree, '保存票据').props.onPress(); });
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(createTicket.mock.calls[0][0].amount).toBe('0.00');
    await act(async () => tree.unmount());
  });

  it('OCR 金额只填入当时仍为空的金额，不覆盖用户输入', async () => {
    recognizeVision.mockResolvedValue({
      transcription: '金额 128.00',
      documentType: '门票',
      amount: '128.00',
      organization: { title: '展览门票' },
      uncertainFields: [],
      warnings: [],
    });
    visionEnabled = true;
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);
    const amount = tree.root.find(node => node.props.testID === 'ticket-amount-input');
    await act(async () => { amount.props.onChangeText('66'); });

    const smart = tree.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text).some(text => text.props.children === '云端多模态识别'));
    await act(async () => { await smart!.props.onPress(); });
    await act(async () => { await pressable(tree, '允许并识别').props.onPress(); });
    expect(tree.root.find(node => node.props.testID === 'ticket-amount-input').props.value).toBe('66');

    await act(async () => { amount.props.onChangeText(''); });
    recognizeVision.mockResolvedValue({
      transcription: '金额 128.00',
      documentType: '门票',
      amount: '128.00',
      organization: { title: '展览门票' },
      uncertainFields: [],
      warnings: [],
    });
    await act(async () => { await smart!.props.onPress(); });
    await act(async () => { await pressable(tree, '允许并识别').props.onPress(); });
    expect(tree.root.find(node => node.props.testID === 'ticket-amount-input').props.value).toBe('128.00');
    await act(async () => tree.unmount());
  });

  it('硬件返回对未保存草稿提示确认，取消后仍保留页面', async () => {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<TicketUploadScreen />); });
    await prepareDraft(tree);

    act(() => { expect(mockBackHandler?.()).toBe(true); });
    expect(hasDialog(tree, '放弃未保存的草稿？')).toBe(true);
    expect(texts(tree)).toContain('当前填写的内容尚未保存');
    expect(mockRouter.back).not.toHaveBeenCalled();
    await act(async () => { pressable(tree, '放弃').props.onPress(); });
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());
  });
});
