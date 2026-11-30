import { useI18n } from '@/contexts/I18nProvider';
import React, { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

let reducedMotionSnapshot = false;
const reducedMotionListeners = new Set<() => void>();
let reducedMotionSubscription: { remove: () => void } | null = null;

function updateReducedMotion(value: boolean): void {
  reducedMotionSnapshot = value;
  for (const listener of reducedMotionListeners) listener();
}

function subscribeReducedMotion(listener: () => void): () => void {
  reducedMotionListeners.add(listener);
  if (!reducedMotionSubscription) {
    void AccessibilityInfo.isReduceMotionEnabled()
      .then(updateReducedMotion)
      .catch(() => undefined);
    reducedMotionSubscription = AccessibilityInfo.addEventListener('reduceMotionChanged', updateReducedMotion);
  }
  return () => {
    reducedMotionListeners.delete(listener);
    if (reducedMotionListeners.size === 0) {
      reducedMotionSubscription?.remove();
      reducedMotionSubscription = null;
    }
  };
}

/** 所有轻量动效共享一个系统“减少动态效果”订阅，长列表不会每行注册监听器。 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => reducedMotionSnapshot, () => false);
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressableScaleProps = Omit<PressableProps, 'style' | 'children'> & {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  pressedScale?: number;
};

/** 统一按压反馈；布局仍由普通 View 样式描述，便于复用现有样式表。 */
export function PressableScale({
  children,
  style,
  pressedScale = 0.97,
  onPressIn,
  onPressOut,
  disabled,
  accessibilityRole = 'button',
  ...props
}: PressableScaleProps) {
  const { t } = useI18n();
  const scale = useRef(new Animated.Value(1)).current;
  const reducedMotion = useReducedMotion();

  const animateTo = (value: number) => {
    if (reducedMotion || disabled) {
      scale.setValue(1);
      return;
    }
    Animated.timing(scale, {
      toValue: value,
      duration: value === 1 ? 120 : 90,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  };

  return (
    <AnimatedPressable
      {...props}
      accessibilityRole={accessibilityRole}
      disabled={disabled}
      style={[style, { transform: [{ scale }] }]}
      onPressIn={event => {
        animateTo(pressedScale);
        onPressIn?.(event);
      }}
      onPressOut={event => {
        animateTo(1);
        onPressOut?.(event);
      }}
    >
      {children}
    </AnimatedPressable>
  );
}

type FadeSlideInProps = {
  children: ReactNode;
  index?: number;
  distance?: number;
  style?: StyleProp<ViewStyle>;
};

/** 用于短列表或静态区域的入场，避免给长列表每行增加动画节点。 */
export function FadeSlideIn({ children, index = 0, distance = 10, style }: FadeSlideInProps) {
  const { t } = useI18n();
  const progress = useRef(new Animated.Value(0)).current;
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (reducedMotion) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 180,
      delay: Math.min(index * 35, 180),
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [index, progress, reducedMotion]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] }) }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

type MotionModalProps = {
  visible: boolean;
  onRequestClose: () => void;
  children: ReactNode;
  panelStyle?: StyleProp<ViewStyle>;
};

/** 备份页和下拉选择器共用的弹层：遮罩淡入，面板轻微缩放上移。 */
export function MotionModal({ visible, onRequestClose, children, panelStyle }: MotionModalProps) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (visible) {
      setMounted(true);
      progress.setValue(reducedMotion ? 1 : 0);
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: reducedMotion ? 0 : 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: Platform.OS !== 'web',
      });
      animation.start();
      return () => animation.stop();
    }

    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: reducedMotion ? 0 : 110,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start(({ finished }) => {
      if (finished) {
        closeTimerRef.current = setTimeout(() => {
          closeTimerRef.current = null;
          setMounted(false);
        }, 0);
      }
    });
    return () => {
      animation.stop();
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [visible, progress, reducedMotion]);

  if (!mounted) return null;

  const overlayStyle = {
    opacity: progress,
  };
  const panelAnimatedStyle = {
    opacity: progress,
    transform: [
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) },
      { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
    ],
  };

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onRequestClose}
    >
      <View style={StyleSheet.absoluteFill}>
        <Animated.View pointerEvents={visible ? 'auto' : 'none'} style={[StyleSheet.absoluteFill, overlayStyle, styles.overlay]}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={onRequestClose}
            disabled={!visible}
            accessibilityRole="button"
            accessibilityLabel={t("关闭弹窗")}
          />
        </Animated.View>
        <Animated.View pointerEvents={visible ? 'box-none' : 'none'} style={[styles.center, panelAnimatedStyle]}>
          <View
            accessible={false}
            accessibilityViewIsModal
            style={[styles.panel, panelStyle]}
          >
            {children}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    backgroundColor: 'rgba(7, 20, 35, 0.48)',
  },
  center: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  panel: {
    width: '86%',
    maxWidth: 400,
    maxHeight: '88%',
    overflow: 'hidden',
  },
});
