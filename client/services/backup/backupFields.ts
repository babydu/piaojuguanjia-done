/**
 * 备份中的票据结构化字段与字段定义合并逻辑。
 *
 * 与日常设置校验不同，恢复时必须容忍单个坏定义/坏值：只丢弃不可用部分，
 * 不让整份历史备份或整张票据失败。不同 ID 的同名定义代表不同历史字段，
 * 不能套用新增定义时的“同类型同名唯一”规则。
 */

import {
  MAX_FIELD_DEFINITIONS,
  sanitizeAmount,
  sanitizeCustomFieldValues,
  sanitizeFieldDefinitions,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';
import type { LocalCollection, LocalTag, LocalTicket } from '@/services/local-storage/types';
import type { BackupData } from './backupValidation';

/** 允许扫描的原始条目数；最终仍受 MAX_FIELD_DEFINITIONS 约束。 */
export const MAX_BACKUP_FIELD_DEFINITION_ENTRIES = MAX_FIELD_DEFINITIONS * 4;

type BackupDefinitionSource = {
  fieldDefinitions?: unknown;
  settings?: unknown;
};

export interface MergeFieldDefinitionsResult {
  definitions: TicketFieldDefinition[];
  changed: boolean;
  added: number;
  updated: number;
  skipped: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function definitionTime(value: string | undefined): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function sameDefinitionVersion(left: TicketFieldDefinition, right: TicketFieldDefinition): number {
  const timeDiff = definitionTime(left.updatedAt) - definitionTime(right.updatedAt);
  if (timeDiff !== 0) return timeDiff;
  // 同一备份内重复 ID 且时间相同，用稳定的内容顺序选择，避免依赖数组先后。
  const leftCanonical = JSON.stringify([
    left.name,
    left.type,
    left.enabled,
    left.sortOrder,
    left.createdAt,
    left.deletedAt ?? '',
  ]);
  const rightCanonical = JSON.stringify([
    right.name,
    right.type,
    right.enabled,
    right.sortOrder,
    right.createdAt,
    right.deletedAt ?? '',
  ]);
  return leftCanonical < rightCanonical ? 1 : leftCanonical > rightCanonical ? -1 : 0;
}

function preserveDeletion(
  winner: TicketFieldDefinition,
  other: TicketFieldDefinition | undefined,
): TicketFieldDefinition {
  if (!other?.deletedAt && !winner.deletedAt) return winner;
  const deletedAt = [winner.deletedAt, other?.deletedAt]
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => definitionTime(left) - definitionTime(right) || left.localeCompare(right))[0];
  return { ...winner, enabled: false, deletedAt };
}

function mergeDuplicateDefinition(
  previous: TicketFieldDefinition | undefined,
  candidate: TicketFieldDefinition,
): TicketFieldDefinition {
  if (!previous) return candidate;
  const winner = sameDefinitionVersion(candidate, previous) > 0 ? candidate : previous;
  return preserveDeletion(winner, previous === winner ? candidate : previous);
}

function definitionSort(left: TicketFieldDefinition, right: TicketFieldDefinition): number {
  return left.sortOrder - right.sortOrder
    || left.createdAt.localeCompare(right.createdAt)
    || left.id.localeCompare(right.id);
}

/**
 * 分别清洗每个原始定义，从而绕开 sanitizeFieldDefinitions 的同类型同名去重；
 * 该严格函数的默认行为保持不变。返回的每个定义仍经过同一套字段边界校验。
 * 同一 ID 的重复条目只保留 updatedAt 较新者，时间相同时按内容稳定选择。
 */
export function readFieldDefinitionsWithoutNameDedup(value: unknown): TicketFieldDefinition[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, TicketFieldDefinition>();
  for (const raw of value.slice(0, MAX_BACKUP_FIELD_DEFINITION_ENTRIES)) {
    const candidate = sanitizeFieldDefinitions([raw])[0];
    if (!candidate) continue;
    byId.set(candidate.id, mergeDuplicateDefinition(byId.get(candidate.id), candidate));
  }
  return [...byId.values()].sort(definitionSort);
}

export function readBackupFieldDefinitions(data: unknown): TicketFieldDefinition[] {
  const root = asRecord(data);
  if (!root) return [];
  const settings = asRecord(root.settings);
  const byId = new Map<string, TicketFieldDefinition>();
  const sources = [root.fieldDefinitions, settings?.ticketFieldDefinitions];

  for (const source of sources) {
    for (const candidate of readFieldDefinitionsWithoutNameDedup(source)) {
      byId.set(candidate.id, mergeDuplicateDefinition(byId.get(candidate.id), candidate));
    }
  }

  return [...byId.values()].sort(definitionSort);
}

function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function suffixedName(baseName: string, id: string, length: number, salt: number): string {
  const suffix = fnv1a32(`${salt}:${id}`).toString(16).toUpperCase().padStart(8, '0').slice(0, length);
  const marker = `#${suffix}`;
  const base = baseName.slice(0, Math.max(1, 30 - marker.length)).trimEnd() || '字段';
  return `${base}${marker}`;
}

function nameKey(definition: Pick<TicketFieldDefinition, 'name' | 'type'>): string {
  return `${definition.type}:${definition.name.toLocaleLowerCase()}`;
}

/**
 * 为不同 ID 的同类型同名定义生成稳定且唯一的显示名。只给后合并的一方加短
 * 哈希后缀；本地已有名称优先，避免恢复时无意义地改写用户熟悉的名称。
 */
function assignUniqueDisplayName(
  definition: TicketFieldDefinition,
  usedNames: Set<string>,
): TicketFieldDefinition {
  if (!usedNames.has(nameKey(definition))) {
    usedNames.add(nameKey(definition));
    return definition;
  }

  for (const length of [6, 8, 10, 8]) {
    const salt = length === 8 ? 1 : 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidateName = suffixedName(definition.name, definition.id, length, salt + attempt * 17);
      const candidate = { ...definition, name: candidateName };
      const key = nameKey(candidate);
      if (!usedNames.has(key)) {
        usedNames.add(key);
        return candidate;
      }
    }
  }

  // 理论上只有刻意构造的哈希碰撞才会走到这里；ID 唯一，追加稳定序号即可保证有界终止。
  for (let counter = 2; counter < 10_000; counter += 1) {
    const marker = `~${counter}`;
    const base = definition.name.slice(0, Math.max(1, 30 - marker.length)).trimEnd() || '字段';
    const candidate = { ...definition, name: `${base}${marker}` };
    const key = nameKey(candidate);
    if (!usedNames.has(key)) {
      usedNames.add(key);
      return candidate;
    }
  }

  throw new Error('无法生成唯一的备份字段名称');
}

function sameDefinition(left: TicketFieldDefinition, right: TicketFieldDefinition): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * 合并本地与备份定义：
 * - 同 ID 仅在备份 updatedAt 更新时替换；时间相同保留本地；
 * - 软删除定义始终作为历史名称保留，不因为 enabled=false 被清理；
 * - 不同 ID 的同名定义不丢弃，必要时给备份方稳定短后缀；
 * - 总数遵守现有 50 个定义上限，本地定义优先，避免恢复挤掉当前配置。
 */
export function mergeBackupFieldDefinitions(
  localValue: unknown,
  backupValue: unknown,
): MergeFieldDefinitionsResult {
  const local = readFieldDefinitionsWithoutNameDedup(localValue).slice(0, MAX_FIELD_DEFINITIONS);
  const backup = readBackupFieldDefinitions({ fieldDefinitions: backupValue });
  const selected = new Map<string, TicketFieldDefinition>(local.map(field => [field.id, field]));
  const changedIds = new Set<string>();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const incoming of backup) {
    const current = selected.get(incoming.id);
    if (current) {
      const newer = definitionTime(incoming.updatedAt) > definitionTime(current.updatedAt);
      // 软删除是历史名称墓碑：旧备份不能复活已删除定义，较新的备份也不能
      // 因为本地 updatedAt 更新而丢掉它带来的删除标记。
      const merged = preserveDeletion(newer ? incoming : current, newer ? current : incoming);
      if (!sameDefinition(merged, current)) {
        selected.set(incoming.id, merged);
        changedIds.add(incoming.id);
        if (newer) updated += 1;
      }
      continue;
    }
    if (selected.size >= MAX_FIELD_DEFINITIONS) {
      skipped += 1;
      continue;
    }
    selected.set(incoming.id, incoming);
    changedIds.add(incoming.id);
    added += 1;
  }

  // 先按稳定顺序保留本地 ID 的名称，再处理新增 ID。即使备份定义的
  // sortOrder 更小，也不会把后缀反而加到已有本地字段上；重复恢复时，
  // 已带稳定后缀的本地名称会先被占用，结果保持不变。
  const usedNames = new Set<string>();
  const finalById = new Map<string, TicketFieldDefinition>();
  const localIds = new Set(local.map(field => field.id));
  const ordered = [
    ...local.map(field => selected.get(field.id)).filter((field): field is TicketFieldDefinition => Boolean(field)),
    ...[...selected.values()].filter(field => !localIds.has(field.id)).sort(definitionSort),
  ];
  for (const field of ordered) {
    const named = assignUniqueDisplayName(field, usedNames);
    finalById.set(named.id, named);
  }

  const definitions = [...finalById.values()].sort(definitionSort);
  const changed = definitions.length !== local.length || definitions.some(field => {
    const original = local.find(item => item.id === field.id);
    return !original || !sameDefinition(original, field);
  });

  return { definitions, changed, added, updated, skipped };
}

/**
 * 全量备份携带完整设置；范围备份只携带所选票据实际引用的定义，
 * 避免泄露范围外的字段名称。未知历史值没有定义时仍按通用“历史字段”展示。
 */
export function scopeBackupFieldDefinitions(
  tickets: readonly LocalTicket[],
  definitions: readonly TicketFieldDefinition[],
  includeUnused = false,
): TicketFieldDefinition[] {
  if (includeUnused) return [...definitions].sort(definitionSort);
  const referencedIds = new Set(tickets.flatMap(ticket => Object.keys(ticket.customFields ?? {})));
  return definitions.filter(field => referencedIds.has(field.id)).sort(definitionSort);
}

/** 恢复白名单中的金额/自定义字段；未知 ID 的合法历史值继续保留。 */
export function sanitizeRestoredStructuredTicket<T extends LocalTicket>(
  ticket: T,
  definitions: readonly TicketFieldDefinition[],
): T {
  const money = sanitizeAmount(ticket.amount, ticket.currency);
  const customFields = sanitizeCustomFieldValues(ticket.customFields, definitions);
  const {
    amount: _amount,
    currency: _currency,
    customFields: _customFields,
    ...base
  } = ticket;

  return {
    ...base,
    ...money,
    ...(customFields ? { customFields } : {}),
  } as T;
}

/** 导出唯一允许进入 data.json 的设置子集；显式列出键，防止未来误带密钥。 */
export function buildSafeBackupSettings(
  settings: { ticketFieldDefinitions?: unknown } | undefined,
): { ticketFieldDefinitions: TicketFieldDefinition[] } {
  return {
    // 这里不能用严格的同名去重：不同 ID 的同名定义都承载历史值，导入时再合并命名。
    ticketFieldDefinitions: readFieldDefinitionsWithoutNameDedup(settings?.ticketFieldDefinitions)
      .slice(0, MAX_FIELD_DEFINITIONS),
  };
}

/**
 * Web、原生和 WebDAV 共用的唯一 data.json 载荷构造入口。
 * 顶层 fieldDefinitions 与 settings 中的定义来自同一数组，避免两处漂移。
 */
export function buildBackupData(input: {
  tickets: readonly LocalTicket[];
  collections: readonly LocalCollection[];
  tags: readonly LocalTag[];
  fieldDefinitions?: unknown;
}): BackupData {
  const settings = buildSafeBackupSettings({ ticketFieldDefinitions: input.fieldDefinitions });
  return {
    tickets: input.tickets.map(ticket => ({ ...ticket, localPath: undefined })),
    collections: [...input.collections],
    tags: [...input.tags],
    fieldDefinitions: settings.ticketFieldDefinitions,
    settings,
  };
}
