/**
 * 本地优先统一存储服务。
 * 所有业务数据操作委托给 LocalTicketService，WebDAV 仅作为独立备份能力。
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { localTicketService, type LocalTicketMutationContext } from './LocalTicketService';
import { validateWebDavConfig } from '@/services/backup/WebDavBackupService';
import { validateUserLlmConfig } from '@/services/ai/UserAiService';
import { cleanupLegacyPrivateTemporaryFiles } from '@/services/security/PrivateStorageCryptoService';
import {
  type LocalCollection,
  type LocalSettings,
  type LocalTag,
  type LocalTicket,
  type TicketIndexItem,
  DEFAULT_LOCAL_SETTINGS,
  normalizeLocalSettings,
} from './types';

const WEB_SETTINGS_KEY = '@ticketmanager/settings';

type TicketOptions = {
  sortBy?: 'newest' | 'oldest';
  tagFilter?: string;
  collectionFilter?: string;
};

type TicketInput = {
  title: string;
  summary?: string;
  ocrText?: string;
  collectionId?: string;
  collectionName?: string;
  location?: string;
  ticketDate?: string;
  expiryDate?: string;
  notes?: string;
  isPrivate?: boolean;
  allowLlmProcessing?: boolean;
  tags?: string[];
};

export class UnifiedStorageService {
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;
  private settings: LocalSettings = DEFAULT_LOCAL_SETTINGS;
  private currentOwnerId: string | null = null;
  private ownerSwitchTail: Promise<void> = Promise.resolve();
  private pendingOwnerSwitch: Promise<void> | null = null;

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializationPromise) return this.initializationPromise;

    const promise = this.initializeInternal();
    this.initializationPromise = promise;
    try {
      await promise;
    } finally {
      if (this.initializationPromise === promise) {
        this.initializationPromise = null;
      }
    }
  }

  private async initializeInternal(): Promise<void> {
    if (Platform.OS === 'web') {
      const settingsValue = await AsyncStorage.getItem(WEB_SETTINGS_KEY);
      let parsedSettings: Record<string, unknown> = {};
      if (settingsValue) {
        try {
          const parsed = JSON.parse(settingsValue);
          if (parsed && typeof parsed === 'object') parsedSettings = parsed as Record<string, unknown>;
        } catch {
          parsedSettings = {};
        }
      }
      this.settings = normalizeLocalSettings({ ...DEFAULT_LOCAL_SETTINGS, ...parsedSettings });
      await AsyncStorage.setItem(WEB_SETTINGS_KEY, JSON.stringify(this.settings));
    } else {
      await localTicketService.initialize();
      const baseDirectory = localTicketService.getBaseDir();
      await Promise.all([
        cleanupLegacyPrivateTemporaryFiles(`${baseDirectory}/tickets`),
        cleanupLegacyPrivateTemporaryFiles(`${baseDirectory}/trash`),
      ]);
      this.settings = await localTicketService.getSettings();
      void localTicketService.cleanExpiredTrash().catch(() => undefined);
    }

    this.initialized = true;
  }

  async setCurrentUser(ownerId: string): Promise<void> {
    const switchOwner = this.ownerSwitchTail.then(async () => {
      await this.initialize();
      if (Platform.OS === 'web') {
        this.currentOwnerId = ownerId;
        return;
      }
      if (this.currentOwnerId === ownerId && localTicketService.getOwnerId() === ownerId) {
        return;
      }
      await localTicketService.setOwnerId(ownerId);
      this.settings = await localTicketService.getSettings();
      // 只有本地目录、索引和设置全部切换完成后才发布新用户上下文。
      this.currentOwnerId = ownerId;
    });
    this.ownerSwitchTail = switchOwner.then(() => undefined, () => undefined);
    this.pendingOwnerSwitch = switchOwner;
    try {
      await switchOwner;
    } finally {
      if (this.pendingOwnerSwitch === switchOwner) this.pendingOwnerSwitch = null;
    }
  }

  getCurrentOwnerId(): string {
    return this.currentOwnerId ?? 'guest';
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await this.initialize();
    }
  }

  private async ensureUserContext(): Promise<void> {
    if (this.pendingOwnerSwitch) await this.pendingOwnerSwitch;
    if (Platform.OS === 'web' || !this.currentOwnerId) {
      return;
    }

    if (localTicketService.getOwnerId() !== this.currentOwnerId) {
      await localTicketService.setOwnerId(this.currentOwnerId);
    }
  }

  async getSettings(): Promise<LocalSettings> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return this.settings;
  }

  async updateSettings(newSettings: Partial<LocalSettings>): Promise<LocalSettings> {
    return this.persistSettings(newSettings, settings => localTicketService.updateSettings(settings));
  }

  /** 独占操作内部保存设置，复用当前写队列，避免再次入队造成死锁。 */
  async updateSettingsWithinMutation(
    newSettings: Partial<LocalSettings>,
    mutation: LocalTicketMutationContext,
  ): Promise<LocalSettings> {
    return this.persistSettings(newSettings, settings => mutation.updateSettings(settings));
  }

  private async persistSettings(
    newSettings: Partial<LocalSettings>,
    writeSettings: (settings: LocalSettings) => Promise<LocalSettings>,
  ): Promise<LocalSettings> {
    await this.ensureInitialized();
    await this.ensureUserContext();

    const validatedSettings: Partial<LocalSettings> = {
      ...newSettings,
      ...(newSettings.webdav?.enabled ? { webdav: validateWebDavConfig(newSettings.webdav) } : {}),
      ...(newSettings.llm?.enabled ? { llm: validateUserLlmConfig(newSettings.llm) } : {}),
    };
    this.settings = normalizeLocalSettings({ ...this.settings, ...validatedSettings });

    if (Platform.OS === 'web') {
      await AsyncStorage.setItem(WEB_SETTINGS_KEY, JSON.stringify(this.settings));
    } else {
      await writeSettings(this.settings);
    }

    return this.settings;
  }

  async createTicket(
    data: TicketInput,
    imageUris: string[]
  ): Promise<LocalTicket> {
    await this.ensureInitialized();
    await this.ensureUserContext();

    if (Platform.OS === 'web') {
      throw new Error('Web 平台的本地票据仓库尚未启用，请使用移动端保存票据');
    }

    return localTicketService.createTicket(data, imageUris);
  }

  async getTickets(options?: TicketOptions): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getTickets(options);
  }

  async getTicket(ticketId: string): Promise<LocalTicket | null> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getTicket(ticketId);
  }

  async updateTicket(
    ticketId: string,
    data: Partial<Omit<LocalTicket, 'id' | 'createdAt' | 'images'>>,
  ): Promise<LocalTicket | null> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.updateTicket(ticketId, data);
  }

  async deleteTicket(ticketId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.deleteTicket(ticketId);
  }

  async getCollections(): Promise<Array<LocalCollection & { ticketCount: number }>> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getCollections();
  }

  async createCollection(name: string): Promise<LocalCollection> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.createCollection(name);
  }

  async updateCollection(collectionId: string, name: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.updateCollection(collectionId, name);
  }

  async deleteCollection(collectionId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.deleteCollection(collectionId);
  }

  async getTags(): Promise<LocalTag[]> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getTags();
  }

  async createTag(name: string): Promise<LocalTag> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.createTag(name);
  }

  async renameTag(tagId: string, name: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.renameTag(tagId, name);
  }

  async deleteTag(tagId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.deleteTag(tagId);
  }

  async mergeTags(sourceTagIds: string[], targetTagId: string): Promise<boolean> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.mergeTags(sourceTagIds, targetTagId);
  }

  async searchTickets(keyword: string): Promise<TicketIndexItem[]> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.searchTickets(keyword);
  }

  getTicketImageUri(ticketId: string, imagePath: string): string {
    return localTicketService.getTicketImageUri(ticketId, imagePath);
  }

  async resolveTicketImageUri(ticketId: string, imagePath: string): Promise<string> {
    return localTicketService.resolveTicketImageUri(ticketId, imagePath);
  }

  retainPrivateImageCache(): void {
    localTicketService.retainPrivateImageCache();
  }

  async releasePrivateImageCache(): Promise<void> {
    return localTicketService.releasePrivateImageCache();
  }

  async clearPrivateImageCache(): Promise<void> {
    return localTicketService.clearPrivateImageCache();
  }

  async getTicketIndex() {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getTicketIndex();
  }

  async getStorageStats(): Promise<{ ticketCount: number; totalImages: number; estimatedSize: number }> {
    await this.ensureInitialized();
    await this.ensureUserContext();
    return localTicketService.getStorageStats();
  }
}

export const unifiedStorageService = new UnifiedStorageService();
