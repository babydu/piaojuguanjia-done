import { COMMON_TAGS, getPresetTagLabel } from './tags';
import { translate } from '@/i18n';

describe('preset tags', () => {
  it('跨语言选择始终持久化相同稳定 key，仅展示标签翻译', () => {
    const simplified = COMMON_TAGS.map(tag => getPresetTagLabel(tag.key, key => translate('zh-CN', key)));
    const traditional = COMMON_TAGS.map(tag => getPresetTagLabel(tag.key, key => translate('zh-TW', key)));
    const english = COMMON_TAGS.map(tag => getPresetTagLabel(tag.key, key => translate('en', key)));

    expect(simplified).toEqual(COMMON_TAGS.map(tag => tag.key));
    expect(traditional).toContain('證件');
    expect(english).toContain('Invoice');
    expect(COMMON_TAGS.map(tag => tag.key)).toEqual([
      '证件', '门票', '车票', '发票', '收据', '合同', '证书', '其他',
    ]);
    expect(new Set(COMMON_TAGS.map(tag => tag.id)).size).toBe(COMMON_TAGS.length);
  });

  it('兼容已有标签数据且不改写用户自定义名称', () => {
    const existing = ['证件', 'Invoice', '我的自定义标签'];
    expect(existing.map(tag => getPresetTagLabel(tag, key => translate('en', key))))
      .toEqual(['ID document', 'Invoice', '我的自定义标签']);
    expect(existing).toEqual(['证件', 'Invoice', '我的自定义标签']);
  });
});
