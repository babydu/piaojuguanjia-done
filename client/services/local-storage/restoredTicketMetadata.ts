/**
 * 恢复票据元数据写入。
 * 负责恢复流程里“补齐稳定标签引用 → 按当前字段定义归一化 → 落盘”的顺序，
 * 目录、设置与写入实现全部由宿主显式注入，本模块不持有任何缓存状态。
 */

import * as Crypto from 'expo-crypto';

import {
  DEFAULT_TAGS_DATA,
  normalizeLocalTicket,
  type LocalSettings,
  type LocalTagsData,
  type LocalTicket,
} from './types';
import { TAGS_FILE } from './storagePaths';
import { resolveTicketTagRefs } from './tag-refs';

export interface TicketTagRefsOptions {
  getBaseDir: () => string;
  readJson: <T>(filePath: string, defaultValue: T) => Promise<T>;
  writeJson: <T>(filePath: string, data: T) => Promise<void>;
  /** 暂存恢复期间隐式新建的标签需要先登记副作用，供回滚撤销。 */
  recordStagedRestoreSideEffects: (
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ) => Promise<void>;
}

export interface RestoredTicketMetadataOptions {
  /** 标签引用补齐实现；保留宿主覆写以支持故障注入。 */
  prepareTagRefs: (ticket: LocalTicket, stagingRoot?: string) => Promise<LocalTicket>;
  getSettings: () => Promise<LocalSettings>;
  /** 真正的元数据写入实现；保留宿主覆写以支持故障注入。 */
  writeMetadata: (directory: string, ticket: LocalTicket) => Promise<void>;
}

/** 写元数据前补齐稳定标签引用，并保留标签表中零计数标签的 ID。 */
export async function prepareTicketTagRefs(
  options: TicketTagRefsOptions,
  ticket: LocalTicket,
  stagingRoot?: string,
): Promise<LocalTicket> {
  const tagsPath = `${options.getBaseDir()}/${TAGS_FILE}`;
  const data = await options.readJson<LocalTagsData>(tagsPath, DEFAULT_TAGS_DATA);
  const { refs } = resolveTicketTagRefs(ticket.tags, ticket.tagRefs, data.tags, () => Crypto.randomUUID());
  const createdTagIds: string[] = [];
  for (const ref of refs) {
    if (!data.tags.some(tag => tag.id === ref.id || tag.name === ref.name)) {
      data.tags.push({ id: ref.id, name: ref.name, count: 0, isCloudSynced: false });
      createdTagIds.push(ref.id);
    }
  }
  // 与显式恢复标签相同：先落日志再写活动标签表，确保发布回滚能撤销这些隐式新建项。
  if (stagingRoot && createdTagIds.length > 0) {
    await options.recordStagedRestoreSideEffects(stagingRoot, [], createdTagIds);
  }
  if (createdTagIds.length > 0) {
    data.lastUpdated = new Date().toISOString();
    await options.writeJson(tagsPath, data);
  }
  return { ...ticket, tags: refs.map(ref => ref.name), tagRefs: refs };
}

/** 恢复流程写元数据：先补齐标签引用，再按当前字段定义归一化。 */
export async function writeRestoredTicketMetadata(
  options: RestoredTicketMetadataOptions,
  directory: string,
  ticket: LocalTicket,
  stagingRoot?: string,
): Promise<void> {
  const prepared = await options.prepareTagRefs(ticket, stagingRoot);
  const settings = await options.getSettings();
  const normalized = normalizeLocalTicket(prepared, settings.ticketFieldDefinitions ?? []);
  await options.writeMetadata(directory, normalized);
}
