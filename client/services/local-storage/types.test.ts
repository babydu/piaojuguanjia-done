import { DEFAULT_LOCAL_SETTINGS, normalizeLocalSettings, type LocalSettings } from './types';

describe('normalizeLocalSettings', () => {
  it('uses local-only defaults', () => {
    expect(DEFAULT_LOCAL_SETTINGS.storageMode).toBe('local-only');
    expect(DEFAULT_LOCAL_SETTINGS.cloudBackup).toBe(false);
    expect(DEFAULT_LOCAL_SETTINGS.allowPrivateCloudStorage).toBe(false);
  });

  it('migrates legacy cloud preferences without changing unrelated settings', () => {
    const legacy: LocalSettings = {
      ...DEFAULT_LOCAL_SETTINGS,
      storageMode: 'cloud',
      cloudBackup: true,
      allowPrivateCloudStorage: true,
      theme: 'dark',
      version: 9,
    };

    expect(normalizeLocalSettings(legacy)).toEqual({
      ...legacy,
      storageMode: 'local-only',
      cloudBackup: false,
      allowPrivateCloudStorage: false,
    });
  });

  it('keeps local preferences local after a settings update attempt', () => {
    const attemptedCloudUpdate: LocalSettings = {
      ...DEFAULT_LOCAL_SETTINGS,
      storageMode: 'cloud',
      cloudBackup: true,
      allowPrivateCloudStorage: true,
      avatar: 'preset:fox',
    };

    const settings = normalizeLocalSettings(attemptedCloudUpdate);
    expect(settings.avatar).toBe('preset:fox');
    expect(settings.storageMode).toBe('local-only');
    expect(settings.cloudBackup).toBe(false);
    expect(settings.allowPrivateCloudStorage).toBe(false);
  });

  it('preserves the local avatar preference', () => {
    const settings = normalizeLocalSettings({
      ...DEFAULT_LOCAL_SETTINGS,
      avatar: 'preset:cat',
    });

    expect(settings.avatar).toBe('preset:cat');
  });
});
