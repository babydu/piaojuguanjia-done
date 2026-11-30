import React from 'react';
import { AccessibilityInfo, Animated, Pressable, Text, TextInput, View } from 'react-native';
import { act, create } from 'react-test-renderer';
import { MotionModal, PressableScale } from './Motion';

const createControlledAnimation = () => ({
  // 保留动画为进行中，测试无需等待真实弹簧或淡出时长。
  start: jest.fn(),
  stop: jest.fn(),
  reset: jest.fn(),
});

describe('Motion UI primitives', () => {
  const removeListener = jest.fn();

  beforeEach(() => {
    // 直接控制动画回调，避免测试等待真实弹簧或淡出时长。
    jest.spyOn(Animated, 'spring').mockImplementation(() => createControlledAnimation());
    jest.spyOn(Animated, 'timing').mockImplementation(() => createControlledAnimation());
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
    jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue({ remove: removeListener });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    removeListener.mockClear();
  });

  it('按压组件默认使用 button role，并转发点击与显式无障碍属性', async () => {
    const onPress = jest.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <PressableScale onPress={onPress} accessibilityLabel="备份">
          <Text>立即备份</Text>
        </PressableScale>,
      );
    });

    const defaultButtons = renderer.root.findAll(node => node.props.accessibilityLabel === '备份');
    expect(defaultButtons.some(node => node.props.accessibilityRole === 'button')).toBe(true);
    const defaultButton = defaultButtons.find(node => typeof node.props.onPress === 'function');
    expect(defaultButton).toBeDefined();
    await act(async () => defaultButton!.props.onPress());
    expect(onPress).toHaveBeenCalledTimes(1);

    await act(async () => {
      renderer.update(
        <PressableScale
          onPress={onPress}
          accessibilityRole="link"
          accessibilityLabel="备份详情"
        >
          <Text>查看备份</Text>
        </PressableScale>,
      );
    });
    const explicitButtons = renderer.root.findAll(node => node.props.accessibilityLabel === '备份详情');
    expect(explicitButtons.some(node => node.props.accessibilityRole === 'link')).toBe(true);
    await act(async () => renderer.unmount());
    expect(removeListener).toHaveBeenCalled();
  });

  it('多个按压组件共享同一个减少动效监听器', async () => {
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(<PressableScale accessibilityLabel="操作一"><Text>一</Text></PressableScale>);
    });
    const initialListenerCount = (AccessibilityInfo.addEventListener as jest.Mock).mock.calls.length;
    await act(async () => {
      renderer.update(
        <>
          <PressableScale accessibilityLabel="操作一"><Text>一</Text></PressableScale>
          <PressableScale accessibilityLabel="操作二"><Text>二</Text></PressableScale>
        </>,
      );
    });
    expect(AccessibilityInfo.addEventListener).toHaveBeenCalledTimes(initialListenerCount);
    await act(async () => renderer.unmount());
  });

  it('按压组件禁用时停止响应', async () => {
    const onPress = jest.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <PressableScale onPress={onPress} disabled accessibilityLabel="备份中">
          <Text>备份中</Text>
        </PressableScale>,
      );
    });

    const button = renderer.root.findByProps({ accessibilityLabel: '备份中' });
    expect(button.props.disabled).toBe(true);
    await act(async () => button.props.onPressIn?.({}));
    expect(Animated.spring).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
    expect(onPress).not.toHaveBeenCalled();
  });

  it('弹窗面板不合并内部无障碍节点，并允许通过遮罩关闭', async () => {
    const onRequestClose = jest.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <MotionModal visible={false} onRequestClose={onRequestClose}>
          <TextInput accessibilityLabel="备份名称" />
        </MotionModal>,
      );
    });
    expect(renderer.toJSON()).toBeNull();

    await act(async () => {
      renderer.update(
        <MotionModal visible onRequestClose={onRequestClose}>
          <TextInput accessibilityLabel="备份名称" />
          <Pressable accessibilityRole="button" accessibilityLabel="内部操作">
            <Text>操作</Text>
          </Pressable>
        </MotionModal>,
      );
    });

    const panel = renderer.root.findByProps({ accessibilityViewIsModal: true });
    expect(panel.type).toBe(View);
    expect(panel.props.accessible).toBe(false);
    expect(panel.props.accessibilityRole).toBeUndefined();
    expect(panel.props.onPress).toBeUndefined();
    expect(panel.findAllByType(TextInput)).toHaveLength(1);
    const internalActions = renderer.root.findAll(node => node.props.accessibilityLabel === '内部操作');
    expect(internalActions.some(node => node.props.accessibilityRole === 'button')).toBe(true);

    await act(async () => {
      renderer.root.findByProps({ accessibilityLabel: '关闭弹窗' }).props.onPress();
    });
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });

  it('弹窗关闭动画期间锁定内容交互并禁用遮罩', async () => {
    const onRequestClose = jest.fn();
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(
        <MotionModal visible onRequestClose={onRequestClose}>
          <Pressable accessibilityRole="button" accessibilityLabel="内部操作">
            <Text>操作</Text>
          </Pressable>
        </MotionModal>,
      );
    });
    expect(renderer.root.findByProps({ accessibilityLabel: '关闭弹窗' }).props.disabled).toBe(false);

    await act(async () => {
      renderer.update(
        <MotionModal visible={false} onRequestClose={onRequestClose}>
          <Pressable accessibilityRole="button" accessibilityLabel="内部操作">
            <Text>操作</Text>
          </Pressable>
        </MotionModal>,
      );
    });

    expect(renderer.root.findByProps({ accessibilityLabel: '关闭弹窗' }).props.disabled).toBe(true);
    expect(renderer.root.findAll(node => node.props.pointerEvents === 'none').length).toBeGreaterThanOrEqual(2);
    expect(renderer.root.findByProps({ accessibilityLabel: '内部操作' })).toBeTruthy();
    await act(async () => renderer.unmount());
  });
});
