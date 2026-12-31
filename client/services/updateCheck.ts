import Constants from 'expo-constants';
import { Linking } from 'react-native';

export interface UpdateInfo {
  version: string;
  versionCode: number;
  apkUrl: string;
  downloadUrl: string;
  notes?: string;
}

const MANIFEST_URL = 'https://piaoju.foxzzz.site/version.json';
const GH_PROXY_PREFIX = 'https://gh-proxy.com/';
const REQUEST_TIMEOUT_MS = 5_000;
const CACHE_TTL_MS = 6 * 60 * 60 * 1_000;

interface Manifest {
  version: string;
  versionCode: number;
  apkUrl: string;
  notes?: string;
}

interface CacheEntry {
  info: UpdateInfo | null;
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
let pending: Promise<UpdateInfo | null> | null = null;

/** 只接受字段完整的 manifest，任何一个字段不符合预期都视为无效。 */
function parseManifest(raw: unknown): Manifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const version = record.version;
  const versionCode = record.versionCode;
  const apkUrl = record.apkUrl;
  if (typeof version !== 'string' || version.trim().length === 0) return null;
  if (typeof versionCode !== 'number' || !Number.isFinite(versionCode)) return null;
  if (typeof apkUrl !== 'string' || !/^https?:\/\/\S+$/i.test(apkUrl.trim())) return null;
  const notes = typeof record.notes === 'string' && record.notes.trim().length > 0 ? record.notes : undefined;
  return { version: version.trim(), versionCode, apkUrl: apkUrl.trim(), notes };
}

async function fetchManifest(): Promise<Manifest | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(MANIFEST_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    return parseManifest(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function compareVersions(left: string, right: string): number {
  const parts = (value: string) => value.split('.').map(part => Number.parseInt(part, 10) || 0);
  const leftParts = parts(left);
  const rightParts = parts(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

function isNewer(manifest: Manifest): boolean {
  const currentCode = Constants.expoConfig?.android?.versionCode;
  if (typeof currentCode === 'number' && Number.isFinite(currentCode)) {
    return manifest.versionCode > currentCode;
  }
  const currentVersion = Constants.expoConfig?.version;
  if (typeof currentVersion === 'string' && currentVersion.length > 0) {
    return compareVersions(manifest.version, currentVersion) > 0;
  }
  return false;
}

function toUpdateInfo(manifest: Manifest): UpdateInfo {
  return {
    version: manifest.version,
    versionCode: manifest.versionCode,
    apkUrl: manifest.apkUrl,
    downloadUrl: `${GH_PROXY_PREFIX}${manifest.apkUrl}`,
    notes: manifest.notes,
  };
}

async function resolveUpdate(): Promise<UpdateInfo | null> {
  const manifest = await fetchManifest();
  if (!manifest) return null;
  return isNewer(manifest) ? toUpdateInfo(manifest) : null;
}

/** 同一时刻只发一次请求，并顺手把结果（含“无更新”）写入内存缓存。 */
function loadUpdate(): Promise<UpdateInfo | null> {
  if (!pending) {
    pending = resolveUpdate()
      .then((info) => {
        cache = { info, fetchedAt: Date.now() };
        return info;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** 启动时静默预热，失败不抛错、不打扰首屏。 */
export function prefetchUpdateInfo(): void {
  void checkForUpdate();
}

/** 读取内存缓存中的更新信息（无缓存或无更新时为 null）。 */
export function getCachedUpdate(): UpdateInfo | null {
  return cache?.info ?? null;
}

/** 有更新时返回更新信息，否则返回 null；任何异常都不向外抛出。 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache.info;
    return await loadUpdate();
  } catch {
    return null;
  }
}

/** 优先打开加速下载地址；打不开（如代理失效）时自动回退 GitHub 原站地址。 */
export async function openUpdateDownload(info: UpdateInfo): Promise<void> {
  try {
    await Linking.openURL(info.downloadUrl);
  } catch {
    await Linking.openURL(info.apkUrl);
  }
}
