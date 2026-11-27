/**
 * 本地存储类型定义
 */

// 票据索引项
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
  metadataPending?: boolean; // 私密索引占位项，解锁后需要从密文元数据补全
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
  isPrivate: boolean;
  allowLlmProcessing?: boolean;
  createdAt: string;
  updatedAt: string;
  
  // 图片信息
  images: LocalImage[];
  
  // 标签
  tags: string[];
  tagIds?: string[];         // 同步后的云端标签ID
  
  // 同步状态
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

// 同步状态
export interface SyncStatus {
  lastSyncAt?: string;
  pendingUploads: string[];
  pendingUpdates: string[];
  pendingDeletes: string[];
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
  return {
    ...settings,
    storageMode: 'local-only',
    cloudBackup: false,
    allowPrivateCloudStorage: false,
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

// 默认同步状态
export const DEFAULT_SYNC_STATUS: SyncStatus = {
  pendingUploads: [],
  pendingUpdates: [],
  pendingDeletes: [],
  version: 1,
};
