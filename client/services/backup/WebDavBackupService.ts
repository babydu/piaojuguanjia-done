import type { WebDavBackupConfig } from '@/services/local-storage/types';
import { Base64 } from 'js-base64';
import { getEndpointCredential } from '@/services/security/SecureCredentialStore';

const MAX_AUTO_BACKUP_INTERVAL_HOURS = 24 * 30;
const UPLOAD_TIMEOUT_MS = 180_000;
const BACKUP_FILE_PATTERN = /^ticket-backup-[0-9T-]+\.ticketbackup$/;

export interface WebDavBackupUpload {
  fileName: string;
  payload: string;
}

export function validateWebDavConfig(config: WebDavBackupConfig): WebDavBackupConfig {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(config.serverUrl);
  } catch {
    throw new Error('WebDAV 地址格式无效');
  }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new Error('WebDAV 地址需要使用不含凭据的 HTTPS 地址');
  }
  if (!config.username.trim() || config.username.length > 256) {
    throw new Error('WebDAV 用户名长度无效');
  }
  if (!config.remotePath.startsWith('/') || config.remotePath.includes('..')) {
    throw new Error('WebDAV 备份目录格式无效');
  }
  if (!Number.isInteger(config.autoBackupMinimumHours) || config.autoBackupMinimumHours < 1 || config.autoBackupMinimumHours > MAX_AUTO_BACKUP_INTERVAL_HOURS) {
    throw new Error('自动备份间隔需为 1 至 720 小时');
  }
  return {
    ...config,
    serverUrl: parsedUrl.toString().replace(/\/$/, ''),
    username: config.username.trim(),
    remotePath: config.remotePath.replace(/\/+$/, '') || '/',
  };
}

export function shouldAttemptAutoBackup(config: WebDavBackupConfig, now: Date = new Date()): boolean {
  if (!config.enabled || !config.autoBackupOnLaunch) {
    return false;
  }
  if (!config.lastAttemptAt) {
    return true;
  }
  const lastAttempt = new Date(config.lastAttemptAt).getTime();
  if (Number.isNaN(lastAttempt)) {
    return true;
  }
  return now.getTime() - lastAttempt >= config.autoBackupMinimumHours * 60 * 60 * 1000;
}

function validateWebDavBackupUpload(upload: WebDavBackupUpload): void {
  if (!BACKUP_FILE_PATTERN.test(upload.fileName) || upload.payload.length === 0) {
    throw new Error('备份清单无效');
  }
}

function buildRemoteUrl(config: WebDavBackupConfig, fileName: string): string {
  const server = new URL(config.serverUrl);
  const remoteSegments = config.remotePath.split('/').filter(Boolean).map(segment => encodeURIComponent(segment));
  const remotePath = [...remoteSegments, encodeURIComponent(fileName)].join('/');
  const basePath = server.pathname.replace(/\/+$/, '');
  server.pathname = `${basePath}/${remotePath}`;
  return server.toString();
}

function buildRemoteDirectoryUrls(config: WebDavBackupConfig): string[] {
  const server = new URL(config.serverUrl);
  const basePath = server.pathname.replace(/\/+$/, '');
  const remoteSegments = config.remotePath.split('/').filter(Boolean).map(segment => encodeURIComponent(segment));
  const urls: string[] = [];
  for (let index = 0; index < remoteSegments.length; index++) {
    const next = new URL(server.toString());
    next.pathname = `${basePath}/${remoteSegments.slice(0, index + 1).join('/')}`;
    urls.push(next.toString());
  }
  return urls;
}

async function putWebDavFile(
  url: string,
  authorization: string,
  body: string,
  contentType: string,
): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: authorization,
        'Content-Type': contentType,
      },
      body,
      signal: controller.signal,
    });
    if (response.ok) return;
    if (response.status === 401 || response.status === 403) {
      throw new Error('WebDAV 身份验证失败');
    }
    throw new Error(`WebDAV 上传失败 (${response.status})`);
  } catch (error) {
    if (error instanceof Error && (error.message === 'WebDAV 身份验证失败' || error.message.startsWith('WebDAV 上传失败'))) {
      throw error;
    }
    throw new Error('WebDAV 连接失败');
  } finally {
    clearTimeout(timeoutId);
  }
}

async function ensureWebDavDirectory(url: string, authorization: string): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: 'MKCOL',
      headers: { Authorization: authorization },
      signal: controller.signal,
    });
    if (response.ok || response.status === 405 || response.status === 409) {
      return;
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('WebDAV 身份验证失败');
    }
    throw new Error(`WebDAV 目录创建失败 (${response.status})`);
  } catch (error) {
    if (error instanceof Error && (error.message === 'WebDAV 身份验证失败' || error.message.startsWith('WebDAV 目录创建失败'))) {
      throw error;
    }
    throw new Error('WebDAV 连接失败');
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function uploadWebDavBackup(config: WebDavBackupConfig, upload: WebDavBackupUpload): Promise<void> {
  const validatedConfig = validateWebDavConfig(config);
  if (!validatedConfig.enabled) {
    throw new Error('WebDAV 备份未启用');
  }
  validateWebDavBackupUpload(upload);

  const password = await getEndpointCredential('webdav-password', validatedConfig.serverUrl);
  if (!password) {
    throw new Error('WebDAV 备份未配置密码');
  }

  const authorization = `Basic ${Base64.encode(`${validatedConfig.username}:${password}`)}`;
  for (const directoryUrl of buildRemoteDirectoryUrls(validatedConfig)) {
    await ensureWebDavDirectory(directoryUrl, authorization);
  }
  await putWebDavFile(
    buildRemoteUrl(validatedConfig, upload.fileName),
    authorization,
    upload.payload,
    'application/octet-stream',
  );
}
