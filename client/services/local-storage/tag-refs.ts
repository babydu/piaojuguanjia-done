import { normalizeTagNames } from './tag-utils';
import type { LocalTag, TicketTagRef } from './types';

export interface TagRefResolution {
  refs: TicketTagRef[];
  changed: boolean;
}

/**
 * 将历史“仅名称”标签迁移为稳定引用。
 * 已有引用优先按 ID 保留；其次按名称复用标签表 ID；最后创建新 ID。
 */
export function resolveTicketTagRefs(
  tagNames: readonly string[] | undefined,
  existingRefs: readonly TicketTagRef[] | undefined,
  availableTags: readonly LocalTag[],
  createId: () => string,
): TagRefResolution {
  const names = normalizeTagNames(tagNames);
  if (names.length === 0) {
    return { refs: [], changed: (existingRefs?.length ?? 0) > 0 };
  }

  const tagsByName = new Map(availableTags.map(tag => [tag.name, tag]));
  const tagsById = new Map(availableTags.map(tag => [tag.id, tag]));
  const refsByName = new Map((existingRefs ?? []).map(ref => [ref.name, ref]));
  const usedIds = new Set<string>();
  const refs: TicketTagRef[] = [];

  for (const name of names) {
    const existingByName = refsByName.get(name);
    const knownTag = tagsByName.get(name);
    const existingId = existingByName?.id;
    const reusableExistingId = existingId && (!knownTag || tagsById.has(existingId));
    const id = knownTag?.id || (reusableExistingId ? existingId : createId());
    if (usedIds.has(id)) {
      throw new Error('标签引用包含重复 ID，已停止迁移以避免数据关联错误');
    }
    usedIds.add(id);
    // 标签表是名称权威；已有引用只负责保留稳定 ID。
    refs.push({ id, name: tagsById.get(id)?.name || name });
  }

  const previous = existingRefs ?? [];
  const changed = previous.length !== refs.length || previous.some((ref, index) =>
    ref.id !== refs[index].id || ref.name !== refs[index].name
  );
  return { refs, changed };
}
