import { resolveTicketTagRefs } from './tag-refs';
import type { LocalTag } from './types';

const tag = (id: string, name: string): LocalTag => ({ id, name, count: 1, isCloudSynced: false });

describe('resolveTicketTagRefs', () => {
  it('为历史名称标签复用标签表稳定 ID', () => {
    const result = resolveTicketTagRefs([' 票据 ', '票据', ''], undefined, [tag('local-1', '票据')], () => 'new');
    expect(result).toEqual({
      refs: [{ id: 'local-1', name: '票据' }],
      changed: true,
    });
  });

  it('重命名后保留原 ID 并采用标签表新名称', () => {
    const result = resolveTicketTagRefs(
      ['新名称'],
      [{ id: 'local-1', name: '旧名称' }],
      [tag('local-1', '新名称')],
      () => 'new',
    );
    expect(result.refs).toEqual([{ id: 'local-1', name: '新名称' }]);
  });

  it('恢复备份时按名称重映射到本地 ID，不信任备份 ID', () => {
    const result = resolveTicketTagRefs(
      ['常用'],
      [{ id: 'backup-id', name: '常用' }],
      [tag('local-id', '常用')],
      () => 'new',
    );
    expect(result.refs).toEqual([{ id: 'local-id', name: '常用' }]);
  });

  it('为空时清除过期引用', () => {
    expect(resolveTicketTagRefs([], [{ id: 'old', name: '旧' }], [], () => 'new')).toEqual({
      refs: [],
      changed: true,
    });
  });

  it('拒绝重复稳定 ID，避免错误关联', () => {
    expect(() => resolveTicketTagRefs(
      ['甲', '乙'],
      [
        { id: 'same', name: '甲' },
        { id: 'same', name: '乙' },
      ],
      [],
      () => 'new',
    )).toThrow('重复 ID');
  });
});
