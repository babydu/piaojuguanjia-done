import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import type { WebDavBackupConfig } from '@/services/local-storage/types';
import { Base64 } from 'js-base64';
import { getEndpointCredential } from '@/services/security/SecureCredentialStore';

const MAX_AUTO_BACKUP_INTERVAL_HOURS = 24 * 30;
const UPLOAD_TIMEOUT_MS = 180_000;
const BACKUP_FILE_PATTERN = /^ticket-backup-[0-9T-]+\.ticketbackup$/;
const UPLOAD_STATE_UNKNOWN = Symbol('WebDAV upload state unknown');

type SettleableUploadTask = ReturnType<typeof FileSystem.createUploadTask> & {
  settleAsync?: () => Promise<unknown>;
};

export class WebDavUploadStateUnknownError extends Error {
  constructor() {
    super('WebDAV 上传状态未知，请确认远端文件后再重试');
    this.name = 'WebDavUploadStateUnknownError';
  }
}

/** 自动上传失败后保留待上传副本；未知状态必须禁用重试入口。 */
export function preserveWebDavUploadAfterFailure<T extends object>(
  upload: T,
  error: unknown,
): T & { stateUnknown?: boolean } {
  return error instanceof WebDavUploadStateUnknownError
    ? { ...upload, stateUnknown: true }
    : upload;
}

export type WebDavBackupUpload = {
  fileName: string;
} & (
  | { payload: string; fileUri?: never }
  | { payload?: never; fileUri: string }
);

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
  const hasPayload = upload.payload !== undefined;
  const hasFileUri = upload.fileUri !== undefined;
  if (
    !BACKUP_FILE_PATTERN.test(upload.fileName)
    || hasPayload === hasFileUri
    || (upload.payload !== undefined && upload.payload.length === 0)
    || (upload.fileUri !== undefined && !upload.fileUri.startsWith('file://'))
  ) {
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

function assertWebDavUploadResponse(response: unknown): void {
  if (!response || typeof response !== 'object' || !('status' in response) || typeof response.status !== 'number') {
    throw new WebDavUploadStateUnknownError();
  }
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 401 || response.status === 403) {
    throw new Error('WebDAV 身份验证失败');
  }
  throw new Error(`WebDAV 上传失败 (${response.status})`);
}

/** 兼容提供 settleAsync 的原生任务；旧版 Expo 没有该方法时安全返回空结果。 */
async function settleWebDavUploadTask(task: SettleableUploadTask): Promise<unknown> {
  return task.settleAsync?.();
}

async function putWebDavFileUri(
  url: string,
  fileUri: string,
  authorization: string,
): Promise<void> {
  let task: SettleableUploadTask | undefined;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let uploadStarted = false;
  try {
    task = FileSystem.createUploadTask(url, fileUri, {
      httpMethod: 'PUT',
      // 省略 uploadType 时 Expo 默认 BINARY_CONTENT，直接发送文件流。
      headers: {
        Authorization: authorization,
        'Content-Type': 'application/octet-stream',
      },
    });
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        // 超时即视为状态未知；取消成功也不能证明远端没有提交。
        void Promise.resolve().then(() => task!.cancelAsync()).then(
          () => reject(UPLOAD_STATE_UNKNOWN),
          () => reject(UPLOAD_STATE_UNKNOWN),
        );
      }, UPLOAD_TIMEOUT_MS);
    });
    uploadStarted = true;
    let response = await Promise.race([task.uploadAsync(), timeout]);
    if (!response) {
      // 取消可能让 uploadAsync 返回 null；必须结算原生任务，不能按连接失败重试。
      try {
        response = await settleWebDavUploadTask(task) as typeof response;
      } catch {
        throw new WebDavUploadStateUnknownError();
      }
      if (!response) throw new WebDavUploadStateUnknownError();
    }
    assertWebDavUploadResponse(response);
  } catch (error) {
    if (error === UPLOAD_STATE_UNKNOWN) throw new WebDavUploadStateUnknownError();
    if (error instanceof WebDavUploadStateUnknownError) throw error;
    if (error instanceof Error && (error.message === 'WebDAV 身份验证失败' || error.message.startsWith('WebDAV 上传失败'))) {
      throw error;
    }
    if (!task || !uploadStarted) throw new Error('WebDAV 连接失败');
    // 请求可能已被远端接收；取消并结算后仍无确定响应时禁止盲目重试。
    try {
      await task.cancelAsync();
    } catch {
      // 取消失败也保持未知状态，后续结算只用于识别确定响应。
    }
    let settled: unknown;
    try {
      settled = await settleWebDavUploadTask(task);
    } catch {
      throw new WebDavUploadStateUnknownError();
    }
    if (settled) assertWebDavUploadResponse(settled);
    throw new WebDavUploadStateUnknownError();
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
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
      // Basic 凭据不得跟随重定向转发到其他主机。
      redirect: 'error',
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
    // PUT 已发起后，超时、abort 或网络中断都无法证明远端未提交。
    throw new WebDavUploadStateUnknownError();
  } finally {
    clearTimeout(timeoutId);
  }
}

async function ensureWebDavDirectory(url: string, authorization: string): Promise<void> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    // 原生上传任务无法关闭重定向，因此先以拒绝跳转的 MKCOL 作为凭据外泄门禁。
    const response = await fetch(url, {
      method: 'MKCOL',
      headers: { Authorization: authorization },
      signal: controller.signal,
      redirect: 'error',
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
    if (controller.signal.aborted) throw new WebDavUploadStateUnknownError();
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
  if (upload.fileUri !== undefined && Platform.OS === 'web') {
    throw new Error('Web 端不支持从本地文件 URI 上传备份');
  }

  const password = await getEndpointCredential('webdav-password', validatedConfig.serverUrl);
  if (!password) {
    throw new Error('WebDAV 备份未配置密码');
  }

  const authorization = `Basic ${Base64.encode(`${validatedConfig.username}:${password}`)}`;
  for (const directoryUrl of buildRemoteDirectoryUrls(validatedConfig)) {
    await ensureWebDavDirectory(directoryUrl, authorization);
  }
  const url = buildRemoteUrl(validatedConfig, upload.fileName);
  if (upload.fileUri !== undefined) {
    await putWebDavFileUri(url, upload.fileUri, authorization);
    return;
  }
  await putWebDavFile(url, authorization, upload.payload, 'application/octet-stream');
}
