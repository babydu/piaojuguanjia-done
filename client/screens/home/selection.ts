/** 批量操作只能保留当前列表仍可见的票据，搜索或筛选后不得操作隐藏项。 */
export function intersectSelectedIds(
  selectedIds: ReadonlySet<string>,
  visibleTickets: ReadonlyArray<{ id: string }>,
): Set<string> {
  const visibleIds = new Set(visibleTickets.map(ticket => ticket.id));
  return new Set([...selectedIds].filter(id => visibleIds.has(id)));
}
