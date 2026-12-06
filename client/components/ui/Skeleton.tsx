import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { useReducedMotion } from '@/components/Motion';
import { BorderRadius, Spacing } from '@/constants/theme';

interface SkeletonProps {
  width?: number | `${number}%`;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

/** 骨架占位：首屏与静默刷新都用它替代整屏转圈，避免内容区跳变。 */
export function Skeleton({ width = '100%', height = 12, radius = BorderRadius.sm, style }: SkeletonProps) {
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reducedMotion) {
      progress.setValue(0.5);
      return;
    }
    const animation = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1100,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [progress, reducedMotion]);

  return (
    <Animated.View
      style={[
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: theme.skeleton,
          opacity: progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.55, 1, 0.55] }),
        },
        style,
      ]}
    />
  );
}

/** 票据列表骨架：与真实卡片同尺寸，切换到真实数据时不产生布局抖动。 */
export function TicketListSkeleton({ count = 4 }: { count?: number }) {
  const { theme } = useTheme();
  return (
    <View style={styles.list}>
      {Array.from({ length: count }).map((_, index) => (
        <View key={index} style={[styles.card, { backgroundColor: theme.backgroundDefault }]}>
          <Skeleton width={56} height={56} radius={BorderRadius.md} />
          <View style={styles.body}>
            <Skeleton width="72%" height={14} />
            <Skeleton width="40%" height={10} />
            <Skeleton width="28%" height={10} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: Spacing.sm,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
  },
  body: {
    flex: 1,
    gap: Spacing.sm,
  },
});
