import type { ExportFormat, ExportGroup } from '@/services/export/exportModel';
import type { ExportRegistration } from '@/services/export/NativeExport';
import type { TicketCurrency, TicketCustomFieldValues } from '@/services/ticket-fields/ticketFields';
import type { LocalCollection, LocalSettings, LocalTag, LocalTicket, TicketIndex, TicketIndexItem } from './types';
import type { LocalTicketLegacyCloudFields } from './storagePaths';

export interface BatchDeleteResult {
  succeeded: string[];
  failed: Array<{ id: string; reason: string }>;
}

export interface LocalTicketCreateInput {
  title: string;
  summary?: string;
  ocrText?: string;
  collectionId?: string;
  collectionName?: string;
  location?: string;
  ticketDate?: string;
  expiryDate?: string;
  notes?: string;
  amount?: string | number | null;
  currency?: TicketCurrency | string | null;
  customFields?: TicketCustomFieldValues;
  isPrivate?: boolean;
  allowLlmProcessing?: boolean;
  tags?: string[];
}

/** 更新入口：金额/币种允许显式 null，表示清空该结构化字段。 */
export interface LocalTicketUpdateInput extends Omit<
  Partial<LocalTicket>,
  'id' | 'createdAt' | 'images' | 'amount' | 'currency'
> {
  amount?: string | number | null;
  currency?: TicketCurrency | string | null;
}

/** 独占操作内部使用的写入口；直接复用已持有的串行队列，避免重入死锁。 */
export interface LocalTicketMutationContext {
  getTicket(ticketId: string, cachedIndex?: TicketIndex): Promise<LocalTicket | null>;
  /** Export must not migrate or rewrite archived metadata/images as a side effect of reading. */
  getTicketForExport(ticketId: string): Promise<LocalTicket | null>;
  registerExportSelection(groups: readonly ExportGroup[], format: ExportFormat, configuration: string): Promise<ExportRegistration>;
  getTicketIndex(): Promise<TicketIndex>;
  getTickets(options?: {
    sortBy?: 'newest' | 'oldest';
    tagFilter?: string;
    collectionFilter?: string;
    includePrivatePlaceholders?: boolean;
  }): Promise<TicketIndexItem[]>;
  getCollections(): Promise<Array<LocalCollection & { ticketCount: number }>>;
  getTags(): Promise<LocalTag[]>;
  getSettings(): Promise<LocalSettings>;
  createCollection(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<LocalCollection>;
  deleteCollection(collectionId: string): Promise<boolean>;
  createTag(name: string, legacyCloud?: LocalTicketLegacyCloudFields): Promise<LocalTag>;
  ensureTagForRestore(
    name: string,
    legacyCloud?: LocalTicketLegacyCloudFields,
    stagingRoot?: string,
    preferredId?: string,
  ): Promise<{ tag: LocalTag; created: boolean }>;
  deleteTag(tagId: string): Promise<boolean>;
  deleteTickets(ticketIds: readonly string[]): Promise<BatchDeleteResult>;
  updateSettings(settings: Partial<LocalSettings>): Promise<LocalSettings>;
  beginStagedRestore(): Promise<string>;
  recordStagedRestoreSideEffects(
    stagingRoot: string,
    collectionIds: string[],
    tagIds: string[],
  ): Promise<void>;
  discardStagedRestore(stagingRoot: string): Promise<void>;
  rollbackStagedRestore(stagingRoot: string): Promise<void>;
  writeRestoredTicketMetadata(directory: string, ticket: LocalTicket, stagingRoot?: string): Promise<void>;
  publishStagedRestores(stagingRoot: string, ticketIds: string[]): Promise<void>;
}
