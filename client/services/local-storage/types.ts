/**
 * 本地存储类型定义
 */

import type {
  TicketCurrency,
  TicketCustomFieldValues,
  TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';
import { sanitizeAmount, sanitizeFieldDefinitions, sanitizeCustomFieldValues } from '@/services/ticket-fields/ticketFields';

export type {
  TicketCurrency,
  TicketCustomFieldValues,
  TicketFieldDefinition,
  TicketFieldType,
} from '@/services/ticket-fields/ticketFields';

// 票据与本地标签的稳定引用；名称仅用于展示，重命名不会改变 ID。
export interface TicketTagRef {
  id: string;
  name: string;
}

// 票据索引项
// 注：isCloudSynced / cloudId / isCloudCached 仅保留用于读取旧数据与备份兼容；
// 本地个人版不再提供云同步，也不在 UI 中消费这些字段。
export interface TicketIndexItem {
  id: string;
  title: string;
  ticketDate: string | null;
  createdAt: string;
  updatedAt: string;
  isCloudSynced: boolean;
  isPrivate?: boolean;
  cloudId?: string;
  thumbnailPath?: string;
  imageCount: number;
  ownerId?: string;  // 数据归属用户标识（guest 或 userId）
  isCloudCached?: boolean;  // 标记为云端缓存（仅索引，图片未下载到本地）
  collectionId?: string;  // 所属合集 ID（用于列表显示）
  collectionName?: string; // 公开票据的合集名称；私密占位项必须省略
  tagRefs?: TicketTagRef[]; // 公开票据的稳定标签引用；私密占位项必须省略
  hasOcr?: boolean; // 是否已识别出 OCR 文本，供统计页免读盘统计；旧索引项可能缺失
  metadataPending?: boolean; // 私密索引占位项，解锁后需要从密文元数据补全
  // 金额仅用于公开票据列表展示；私密占位项必须省略。
  amount?: string;
  currency?: TicketCurrency;
}

// 票据索引
export interface TicketIndex {
  tickets: TicketIndexItem[];
  lastUpdated: string;
  version: number;
}

// 本地图片
export interface LocalImage {
  id: string;
  fileName: string;          // 文件名
  localPath: string;         // 相对于票据目录的路径
  thumbnailPath?: string;    // 缩略图相对路径
  sortOrder: number;
  cloudUrl?: string;         // 同步后的云端URL
  cloudThumbnailUrl?: string;
}

// 本地票据
export interface LocalTicket {
  id: string;
  title: string;
  summary?: string;
  ocrText?: string;
  collectionId?: string;
  collectionName?: string;   // 合集名称（便于显示）
  location?: string;
  ticketDate?: string;       // YYYY-MM-DD
  expiryDate?: string;
  notes?: string;
  amount?: string;          // 规范化十进制字符串；空值表示未填写
  currency?: TicketCurrency;
  customFields?: TicketCustomFieldValues; // key 为字段定义 ID
  isPrivate: boolean;
  allowLlmProcessing?: boolean;
  createdAt: string;
  updatedAt: string;
  
  // 图片信息
  images: LocalImage[];
  
  // 标签
  tags: string[];
  tagIds?: string[];         // 历史云端标签 ID，仅用于旧备份兼容
  tagRefs?: TicketTagRef[];  // 本地稳定标签引用，与 tags 一一对应
  
  // 历史云同步字段（兼容旧数据，不参与本地业务）
  isCloudSynced: boolean;
  cloudId?: string;
  lastSyncAt?: string;
  
  // 本地特有
  localPath?: string;        // 票据目录路径
  trashedAt?: string;
}

// 本地合集
export interface LocalCollection {
  id: string;
  name: string;
  createdAt: string;
  isCloudSynced: boolean;
  cloudId?: string;
}

// 合集数据
export interface LocalCollectionsData {
  collections: LocalCollection[];
  lastUpdated: string;
  version: number;
}

// 本地标签
export interface LocalTag {
  id: string;
  name: string;
  count: number;
  isCloudSynced: boolean;
  cloudId?: string;
}

// 标签数据
export interface LocalTagsData {
  tags: LocalTag[];
  lastUpdated: string;
  version: number;
}

// 用户设置
export interface LocalSettings {
  storageMode: 'local-only' | 'cloud';
  cloudBackup: boolean;
  aiServiceEnabled: boolean;
  allowPrivateCloudStorage: boolean;
  webdav?: WebDavBackupConfig;
  llm?: UserLlmConfig;
  ticketFieldDefinitions?: TicketFieldDefinition[];
  theme?: string;
  avatar?: string;
  lastUpdated: string;
  version: number;
}

export interface WebDavBackupConfig {
  enabled: boolean;
  serverUrl: string;
  username: string;
  remotePath: string;
  uploadAfterLocalBackup: boolean;
  autoBackupOnLaunch: boolean;
  autoBackupMinimumHours: number;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
}

export interface UserLlmConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  /** 云端多模态识别必须显式开启；默认关闭，绝不自动上传票据图片。 */
  vision?: {
    enabled: boolean;
  };
}

// 默认设置
export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  storageMode: 'local-only',
  cloudBackup: false,
  aiServiceEnabled: true,
  allowPrivateCloudStorage: false,
  webdav: {
    enabled: false,
    serverUrl: '',
    username: '',
    remotePath: '/ticketkeeper',
    uploadAfterLocalBackup: false,
    autoBackupOnLaunch: true,
    autoBackupMinimumHours: 24,
  },
  lastUpdated: new Date().toISOString(),
  version: 1,
};

/**
 * 个人版始终以设备本地数据为唯一业务数据源。
 */
export function normalizeLocalSettings(settings: LocalSettings): LocalSettings {
  const ticketFieldDefinitions = sanitizeFieldDefinitions(settings.ticketFieldDefinitions);
  return {
    ...settings,
    storageMode: 'local-only',
    cloudBackup: false,
    allowPrivateCloudStorage: false,
    ticketFieldDefinitions,
    ...(settings.llm
      ? { llm: { ...settings.llm, vision: { enabled: settings.llm.vision?.enabled === true } } }
      : {}),
  };
}

/** 读取旧元数据/恢复数据的唯一兼容入口；不修改传入对象。 */
export function normalizeLocalTicket<T extends LocalTicket>(
  ticket: T,
  definitions: readonly TicketFieldDefinition[] = [],
): T {
  const customFields = sanitizeCustomFieldValues(ticket.customFields, definitions);
  const money = sanitizeAmount(ticket.amount, ticket.currency);
  // 显式覆盖，避免畸形旧金额因 sanitizeAmount 返回空对象而原样残留。
  return {
    ...ticket,
    amount: money.amount,
    currency: money.currency,
    customFields,
  };
}

// 默认票据索引
export const DEFAULT_TICKET_INDEX: TicketIndex = {
  tickets: [],
  lastUpdated: new Date().toISOString(),
  version: 1,
};

// 默认合集数据
export const DEFAULT_COLLECTIONS_DATA: LocalCollectionsData = {
  collections: [],
  lastUpdated: new Date().toISOString(),
  version: 1,
};

// 默认标签数据
export const DEFAULT_TAGS_DATA: LocalTagsData = {
  tags: [],
  lastUpdated: new Date().toISOString(),
  version: 1,
};
