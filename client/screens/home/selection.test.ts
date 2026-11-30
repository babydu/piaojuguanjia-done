import { intersectSelectedIds } from './selection';
import { createStyles } from './styles';
import { Colors } from '@/constants/theme';

describe('首页批量选择', () => {
  it('搜索或筛选后只保留仍可见的票据 ID', () => {
    const selected = new Set(['visible-a', 'hidden-b', 'visible-c']);

    expect(intersectSelectedIds(selected, [{ id: 'visible-a' }, { id: 'visible-c' }]))
      .toEqual(new Set(['visible-a', 'visible-c']));
    expect(selected).toEqual(new Set(['visible-a', 'hidden-b', 'visible-c']));
  });

  it('可见列表为空时不保留任何隐藏选择', () => {
    expect(intersectSelectedIds(new Set(['a', 'b']), [])).toEqual(new Set());
  });

  it('首页列表保持无左右外边距', () => {
    expect(createStyles(Colors.light).ticketList.paddingHorizontal).toBe(0);
  });
});
