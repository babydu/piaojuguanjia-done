/**
 * 预设头像常量与工具。
 * avatar 取值两类：
 * - `preset:<id>`：预设头像，渲染为带色圆形图标
 * - 其他字符串：图片 URI（本地文件或 data URL）
 */
export const PRESET_AVATARS = [
  { id: 'cat', label: '小猫', icon: 'cat', color: '#F59E0B' },
  { id: 'dog', label: '小狗', icon: 'dog', color: '#A16207' },
  { id: 'dragon', label: '小龙', icon: 'dragon', color: '#10B981' },
  { id: 'fish', label: '小鱼', icon: 'fish', color: '#0EA5E9' },
  { id: 'rocket', label: '火箭', icon: 'rocket', color: '#8B5CF6' },
  { id: 'star', label: '星星', icon: 'star', color: '#EC4899' },
] as const;

export type PresetAvatar = (typeof PRESET_AVATARS)[number];

export const isPresetAvatar = (value?: string | null): boolean =>
  Boolean(value?.startsWith('preset:'));

export const resolvePresetAvatar = (value?: string | null): PresetAvatar =>
  PRESET_AVATARS.find(item => `preset:${item.id}` === value) ?? PRESET_AVATARS[0];
