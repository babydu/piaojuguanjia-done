import { Platform, type ViewStyle } from 'react-native';

export const Colors = {
  light: {
    // 淡蓝色风格 - 清新、简洁、现代
    textPrimary: "#1E3A5F", // 深蓝灰 - 主要文本
    textSecondary: "#4A6FA5", // 中蓝色 - 次要文本
    textMuted: "#526F8F", // 辅助文本在浅色背景上保持足够对比度
    primary: "#2F6FBF", // 主蓝色 - 品牌色，白字对比度超过 4.5:1
    accent: "#4F46E5", // 强调色默认值，实际取值由 useTheme 按强调色与明暗模式覆盖
    accentSoft: "#4F46E51F",
    onAccent: "#FFFFFF",
    success: "#2E7D32", // 成功绿，白底对比度 >= 4.5:1
    successSoft: "#2E7D321F",
    error: "#B42318", // 错误红
    errorSoft: "#B4231815",
    warning: "#9A6700", // 警告橙
    warningSoft: "#9A670015",
    backgroundRoot: "#F4F8FD", // 淡蓝白 - 根背景
    backgroundDefault: "#FFFFFF", // 纯白色 - 卡片背景
    backgroundTertiary: "#E8F2FF", // 浅蓝背景 - 去线留白
    surfaceRaised: "#FFFFFF", // 浮层/悬浮卡片
    skeleton: "#E8F0FA", // 骨架占位底色
    buttonPrimaryText: "#FFFFFF", // 按钮文字
    tabIconSelected: "#3D83D4", // Tab选中色
    border: "#D6E4FF", // 边框色 - 淡蓝边框
    borderLight: "#E5EEF9", // 浅色分隔与边界
    divider: "#E5EEF9", // 列表行内分隔线
    overlay: "rgba(7, 20, 35, 0.48)", // 弹层遮罩
  },
  dark: {
    textPrimary: "#E8F2FF",
    textSecondary: "#A8C8E8",
    textMuted: "#7BA3D0",
    primary: "#6CB4EE", // 暗色模式 - 浅蓝色
    accent: "#A5B4FC",
    accentSoft: "#A5B4FC24",
    onAccent: "#0D1B2A",
    success: "#7BD88F",
    successSoft: "#7BD88F24",
    error: "#FFB4AB",
    errorSoft: "#FFB4AB24",
    warning: "#FAD779",
    warningSoft: "#FAD77924",
    backgroundRoot: "#0D1B2A", // 深蓝黑
    backgroundDefault: "#1B2838", // 深蓝灰
    backgroundTertiary: "#243447",
    surfaceRaised: "#22344A",
    skeleton: "#243447",
    buttonPrimaryText: "#0D1B2A",
    tabIconSelected: "#6CB4EE",
    border: "#2C4A6E",
    borderLight: "#1E3A5F",
    divider: "#22364F",
    overlay: "rgba(3, 8, 15, 0.7)",
  },
};

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  "2xl": 24,
  "3xl": 32,
  "4xl": 40,
  "5xl": 48,
  "6xl": 64,
};

export const BorderRadius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  "2xl": 24,
  "3xl": 28,
  "4xl": 32,
  full: 9999,
};

/**
 * 抬升层级：卡片不再靠 1px 描边表达层级，统一走阴影。
 * Android 只认 elevation，iOS 用 shadow*，两端都返回可安全展开的样式对象。
 */
const createShadow = (level: 1 | 2 | 3): ViewStyle =>
  Platform.select<ViewStyle>({
    ios: {
      shadowColor: '#0B1B33',
      shadowOffset: { width: 0, height: level * 2 },
      shadowOpacity: 0.05 + level * 0.03,
      shadowRadius: level * 5,
    },
    android: { elevation: level * 2 },
    default: {},
  }) ?? {};

export const Shadows = {
  none: {} as ViewStyle,
  sm: createShadow(1),
  md: createShadow(2),
  lg: createShadow(3),
};

/** 图标尺寸档位，替换散落在各处的裸数字。 */
export const IconSize = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
  xl: 24,
  "2xl": 32,
  "3xl": 48,
};

/** 标签/合集色板：按名称稳定取色，让列表有视觉锚点。 */
export const TagPalette = [
  '#4F46E5',
  '#0EA5E9',
  '#059669',
  '#D97706',
  '#DB2777',
  '#7C3AED',
  '#0891B2',
  '#B45309',
] as const;

export function getTagColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return TagPalette[hash % TagPalette.length];
}

export const Typography = {
  display: {
    fontSize: 112,
    lineHeight: 112,
    fontWeight: "200" as const,
    letterSpacing: -4,
  },
  displayLarge: {
    fontSize: 112,
    lineHeight: 112,
    fontWeight: "200" as const,
    letterSpacing: -2,
  },
  displayMedium: {
    fontSize: 48,
    lineHeight: 56,
    fontWeight: "200" as const,
  },
  h1: {
    fontSize: 32,
    lineHeight: 40,
    fontWeight: "700" as const,
  },
  h2: {
    fontSize: 28,
    lineHeight: 36,
    fontWeight: "700" as const,
  },
  h3: {
    fontSize: 24,
    lineHeight: 32,
    fontWeight: "600" as const,
  },
  h4: {
    fontSize: 20,
    lineHeight: 28,
    fontWeight: "600" as const,
  },
  title: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: "700" as const,
  },
  /** 分组标题统一档位，替代各屏自行拼装的 14/15/16 组合。 */
  sectionTitle: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600" as const,
    letterSpacing: 0.4,
  },
  body: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: "400" as const,
  },
  bodyMedium: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: "500" as const,
  },
  small: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "400" as const,
  },
  smallMedium: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500" as const,
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "400" as const,
  },
  captionMedium: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500" as const,
  },
  label: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500" as const,
    letterSpacing: 2,
    textTransform: "uppercase" as const,
  },
  labelSmall: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500" as const,
    letterSpacing: 1,
    textTransform: "uppercase" as const,
  },
  labelTitle: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700" as const,
    letterSpacing: 2,
    textTransform: "uppercase" as const,
  },
  link: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: "400" as const,
  },
  stat: {
    fontSize: 30,
    lineHeight: 36,
    fontWeight: "600" as const,
  },
  tiny: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "400" as const,
  },
  navLabel: {
    fontSize: 10,
    lineHeight: 14,
    fontWeight: "500" as const,
  },
};

export type Theme = typeof Colors.light;
