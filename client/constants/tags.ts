/**
 * 预设标签的 key 是持久化稳定标识，翻译只用于展示。
 * key 沿用既有简体名称，旧标签数据无需迁移，用户自定义名称原样保留。
 */
export const COMMON_TAGS = [
  { id: 'identity-document', key: '证件' },
  { id: 'admission-ticket', key: '门票' },
  { id: 'transit-ticket', key: '车票' },
  { id: 'invoice', key: '发票' },
  { id: 'receipt', key: '收据' },
  { id: 'contract', key: '合同' },
  { id: 'certificate', key: '证书' },
  { id: 'other', key: '其他' },
] as const;

export type PresetTag = (typeof COMMON_TAGS)[number];

export function getPresetTagLabel(tag: string, translate: (key: string) => string): string {
  const preset = COMMON_TAGS.find(item => item.key === tag);
  return preset ? translate(preset.key) : tag;
}
