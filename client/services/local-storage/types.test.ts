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

  it('migrates legacy LLM settings with cloud vision disabled', () => {
    const legacy: LocalSettings = {
      ...DEFAULT_LOCAL_SETTINGS,
      llm: { enabled: true, baseUrl: 'https://api.example.test/v1', model: 'text-model', timeoutMs: 40_000 },
    };

    expect(normalizeLocalSettings(legacy).llm?.vision).toEqual({ enabled: false });
  });

  it('preserves an explicit cloud vision opt-in', () => {
    const settings: LocalSettings = {
      ...DEFAULT_LOCAL_SETTINGS,
      llm: { enabled: true, baseUrl: 'https://api.example.test/v1', model: 'vision-model', timeoutMs: 40_000, vision: { enabled: true } },
    };

    expect(normalizeLocalSettings(settings).llm?.vision).toEqual({ enabled: true });
  });

  it('does not add an LLM section when none was configured', () => {
    expect(Object.hasOwn(normalizeLocalSettings(DEFAULT_LOCAL_SETTINGS), 'llm')).toBe(false);
  });

  it('preserves the local avatar preference', () => {
    const settings = normalizeLocalSettings({
      ...DEFAULT_LOCAL_SETTINGS,
      avatar: 'preset:cat',
    });

    expect(settings.avatar).toBe('preset:cat');
  });
});
