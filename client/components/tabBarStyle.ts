import { StyleSheet, type ViewStyle } from 'react-native';
import type { Theme } from '@/constants/theme';

/**
 * 底部标签栏样式只定义一次：布局里用它，首页进入批量选择模式时
 * 临时隐藏标签栏后也用它恢复，避免两处各写一份而漂移。
 */
export function createTabBarStyle(theme: Theme): ViewStyle {
  return {
    backgroundColor: theme.backgroundDefault,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.divider,
  };
}
