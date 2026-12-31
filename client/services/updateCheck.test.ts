import type * as UpdateCheckModule from './updateCheck';

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.0.17', android: { versionCode: 18 } } },
}));

const APK_URL = 'https://github.com/babydu/piaojuguanjia-done/releases/download/v1.0.18/piaojuguanjia-v1.0.18-release.apk';

const manifest = {
  version: '1.0.18',
  versionCode: 19,
  package: 'site.foxzzz.piaoju',
  apkUrl: APK_URL,
  downloadPage: 'https://piaoju.foxzzz.site/',
  sizeBytes: 53_000_000,
  sha256: '',
  releasedAt: '2026-12-27',
  notes: '',
};

const fetchMock = jest.fn();
const mockOpenURL = jest.fn();
jest.mock('react-native', () => ({ Linking: { openURL: (...args: unknown[]) => mockOpenURL(...args) } }));

function jsonResponse(payload: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => payload } as unknown as Response;
}

/** 每个用例都重新加载模块，避免内存缓存跨用例串味。 */
function loadModule(): typeof UpdateCheckModule {
  let loaded: typeof UpdateCheckModule | undefined;
  jest.isolateModules(() => {
    loaded = require('./updateCheck') as typeof UpdateCheckModule;
  });
  return loaded as typeof UpdateCheckModule;
}

beforeEach(() => {
  fetchMock.mockReset();
  mockOpenURL.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
});

describe('updateCheck', () => {
  it('清单版本更高时返回更新信息，下载地址使用 gh-proxy 加速前缀', async () => {
    fetchMock.mockResolvedValue(jsonResponse(manifest));
    const { checkForUpdate } = loadModule();

    const info = await checkForUpdate();

    expect(info).toEqual({
      version: '1.0.18',
      versionCode: 19,
      apkUrl: APK_URL,
      downloadUrl: `https://gh-proxy.com/${APK_URL}`,
      notes: undefined,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('同版本与旧版本都返回 null', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...manifest, version: '1.0.17', versionCode: 18 }));
    await expect(loadModule().checkForUpdate()).resolves.toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ ...manifest, version: '1.0.16', versionCode: 17 }));
    await expect(loadModule().checkForUpdate()).resolves.toBeNull();
  });

  it('非 200 响应返回 null', async () => {
    fetchMock.mockResolvedValue(jsonResponse(manifest, false));
    await expect(loadModule().checkForUpdate()).resolves.toBeNull();
  });

  it('清单 JSON 非法或字段缺失时返回 null', async () => {
    fetchMock.mockImplementationOnce(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }));
    await expect(loadModule().checkForUpdate()).resolves.toBeNull();

    fetchMock.mockResolvedValueOnce(jsonResponse({ version: 1, versionCode: '19' }));
    await expect(loadModule().checkForUpdate()).resolves.toBeNull();
  });

  it('请求超时返回 null', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));

    const pending = loadModule().checkForUpdate();
    await jest.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toBeNull();
  });

  it('缓存命中时不重复请求', async () => {
    fetchMock.mockResolvedValue(jsonResponse(manifest));
    const { checkForUpdate, getCachedUpdate } = loadModule();

    const first = await checkForUpdate();
    const second = await checkForUpdate();

    expect(second).toEqual(first);
    expect(getCachedUpdate()).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('openUpdateDownload', () => {
  it('opens proxy URL first and falls back to original apkUrl when proxy fails', async () => {
    mockOpenURL.mockRejectedValueOnce(new Error('proxy down')).mockResolvedValueOnce(undefined);
    const { openUpdateDownload } = loadModule();
    const info = { version: '1.0.18', versionCode: 19, apkUrl: APK_URL, downloadUrl: `https://gh-proxy.com/${APK_URL}` };

    await expect(openUpdateDownload(info)).resolves.toBeUndefined();
    expect(mockOpenURL).toHaveBeenNthCalledWith(1, info.downloadUrl);
    expect(mockOpenURL).toHaveBeenNthCalledWith(2, APK_URL);
  });

  it('does not open fallback when proxy URL opens successfully', async () => {
    mockOpenURL.mockResolvedValueOnce(undefined);
    const { openUpdateDownload } = loadModule();
    await openUpdateDownload({ version: '1.0.18', versionCode: 19, apkUrl: APK_URL, downloadUrl: `https://gh-proxy.com/${APK_URL}` });
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
  });
});
