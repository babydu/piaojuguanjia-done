/**
 * 本地设置读写。
 * 负责设置缓存、历史云端模式的归一化迁移与更新写盘；
 * 字段定义变更后的搜索缓存失效通过宿主回调触发。
 */

import { DEFAULT_LOCAL_SETTINGS, normalizeLocalSettings, type LocalSettings } from './types';
import { SETTINGS_FILE } from './storagePaths';

export interface LocalSettingsStoreOptions {
  ensureInitialized: () => Promise<void>;
  getBaseDir: () => string;
  readJson: <T>(filePath: string, defaultValue: T) => Promise<T>;
  writeJson: <T>(filePath: string, data: T) => Promise<void>;
  /** 字段名参与搜索文本，字段定义变更后必须失效票据正文搜索缓存。 */
  onFieldDefinitionsChanged: () => void;
}

export class LocalSettingsStore {
  private cached: LocalSettings | null = null;
  private readonly options: LocalSettingsStoreOptions;

  constructor(options: LocalSettingsStoreOptions) {
    this.options = options;
  }

  /** 设置内存快照；切换账号或清空数据时置空以读取新目录。 */
  get cachedSettings(): LocalSettings | null {
    return this.cached;
  }

  set cachedSettings(settings: LocalSettings | null) {
    this.cached = settings;
  }

  async read(): Promise<LocalSettings> {
    await this.options.ensureInitialized();
    if (this.cached) {
      return JSON.parse(JSON.stringify(this.cached)) as LocalSettings;
    }
    const settingsPath = `${this.options.getBaseDir()}/${SETTINGS_FILE}`;
    const settings = await this.options.readJson<LocalSettings>(settingsPath, DEFAULT_LOCAL_SETTINGS);
    const normalizedSettings = normalizeLocalSettings(settings);

    // 本地个人版将历史云端模式统一收敛为本地模式。
    if (
      settings.storageMode !== normalizedSettings.storageMode ||
      settings.cloudBackup !== normalizedSettings.cloudBackup ||
      settings.allowPrivateCloudStorage !== normalizedSettings.allowPrivateCloudStorage
    ) {
      await this.options.writeJson(settingsPath, normalizedSettings);
      console.log('[LocalStorage] 已迁移存储模式为: local-only');
    }
    this.cached = normalizedSettings;
    return JSON.parse(JSON.stringify(normalizedSettings)) as LocalSettings;
  }

  /** readCurrent 由宿主传入，保留子类对设置读取的覆写与故障注入能力。 */
  async update(
    patch: Partial<LocalSettings>,
    readCurrent: () => Promise<LocalSettings>,
  ): Promise<LocalSettings> {
    await this.options.ensureInitialized();

    const settingsPath = `${this.options.getBaseDir()}/${SETTINGS_FILE}`;
    const currentSettings = await readCurrent();

    const updatedSettings = normalizeLocalSettings({
      ...currentSettings,
      ...patch,
      lastUpdated: new Date().toISOString(),
    });

    await this.options.writeJson(settingsPath, updatedSettings);
    this.cached = JSON.parse(JSON.stringify(updatedSettings)) as LocalSettings;
    if (patch.ticketFieldDefinitions !== undefined) {
      this.options.onFieldDefinitionsChanged();
    }
    return updatedSettings;
  }
}
