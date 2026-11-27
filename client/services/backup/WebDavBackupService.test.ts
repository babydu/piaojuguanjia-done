jest.mock('@/services/security/SecureCredentialStore', () => ({
  getCredential: jest.fn(),
  getEndpointCredential: jest.fn(),
}), { virtual: true });

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
}), { virtual: true });

jest.mock('expo-file-system/legacy', () => ({
  FileSystemUploadType: { BINARY_CONTENT: 0 },
  createUploadTask: jest.fn(),
}), { virtual: true });

jest.mock('js-base64', () => ({
  Base64: {
    encode: (value: string) => Buffer.from(value).toString('base64'),
  },
}), { virtual: true });

import {
  shouldAttemptAutoBackup,
  uploadWebDavBackup,
  WebDavUploadStateUnknownError,
  type WebDavBackupUpload,
} from './WebDavBackupService';
import type { WebDavBackupConfig } from '@/services/local-storage/types';

const getCredential = jest.requireMock('@/services/security/SecureCredentialStore').getCredential as jest.Mock;
const getEndpointCredential = jest.requireMock('@/services/security/SecureCredentialStore').getEndpointCredential as jest.Mock;
const platform = jest.requireMock('react-native').Platform as { OS: string };
const createUploadTask = jest.requireMock('expo-file-system/legacy').createUploadTask as jest.Mock;
const fileName = 'ticket-backup-2026-08-06T12-00-00.ticketbackup';
const authorization = `Basic ${Buffer.from('alice:password').toString('base64')}`;
let uploadAsync: jest.Mock;
let cancelAsync: jest.Mock;

const config: WebDavBackupConfig = {
  enabled: true,
  serverUrl: 'https://dav.example.test/base',
  username: 'alice',
  remotePath: '/ticketkeeper/backups',
  autoBackupOnLaunch: true,
  autoBackupMinimumHours: 24,
};

describe('WebDavBackupService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    platform.OS = 'ios';
    getCredential.mockResolvedValue('password');
    getEndpointCredential.mockResolvedValue('password');
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201 });
    uploadAsync = jest.fn().mockResolvedValue({ status: 201, body: '', headers: {}, mimeType: null });
    cancelAsync = jest.fn().mockResolvedValue(undefined);
    createUploadTask.mockReturnValue({ uploadAsync, cancelAsync });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('仅在配置的低频间隔到期后提示自动备份', () => {
    expect(shouldAttemptAutoBackup({ ...config, lastAttemptAt: '2026-08-05T00:00:00.000Z' }, new Date('2026-08-05T12:00:00.000Z'))).toBe(false);
    expect(shouldAttemptAutoBackup({ ...config, lastAttemptAt: '2026-08-05T00:00:00.000Z' }, new Date('2026-08-06T00:00:00.000Z'))).toBe(true);
  });

  it('上传加密备份和校验后的版本化清单', async () => {
    const payload = '{"format":"ticketkeeper-encrypted-backup"}';

    await uploadWebDavBackup(config, { fileName, payload });

    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenNthCalledWith(1, 'https://dav.example.test/base/ticketkeeper', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).toHaveBeenNthCalledWith(2, 'https://dav.example.test/base/ticketkeeper/backups', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).toHaveBeenNthCalledWith(3, `https://dav.example.test/base/ticketkeeper/backups/${fileName}`, expect.objectContaining({
      method: 'PUT',
      body: payload,
      headers: { Authorization: authorization, 'Content-Type': 'application/octet-stream' },
    }));
    expect(createUploadTask).not.toHaveBeenCalled();
  });

  it('移动端通过 legacy 原生可恢复任务上传 fileUri，不将文件读入 JS', async () => {
    const fileUri = 'file:///cache/ticket-backup.ticketbackup';

    await uploadWebDavBackup(config, { fileName, fileUri });

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch).toHaveBeenNthCalledWith(1, 'https://dav.example.test/base/ticketkeeper', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).toHaveBeenNthCalledWith(2, 'https://dav.example.test/base/ticketkeeper/backups', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).not.toHaveBeenCalledWith(fileUri, expect.anything());
    expect(createUploadTask).toHaveBeenCalledTimes(1);
    expect(createUploadTask).toHaveBeenCalledWith(
      `https://dav.example.test/base/ticketkeeper/backups/${fileName}`,
      fileUri,
      {
        httpMethod: 'PUT',
        headers: { Authorization: authorization, 'Content-Type': 'application/octet-stream' },
      },
    );
    expect(uploadAsync).toHaveBeenCalledTimes(1);
    expect(cancelAsync).not.toHaveBeenCalled();
  });

  it.each([200, 201, 204, 299])('接受 fileUri 上传的 %i 成功响应', async status => {
    uploadAsync.mockResolvedValue({ status });

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).resolves.toBeUndefined();
    expect(cancelAsync).not.toHaveBeenCalled();
  });

  it.each([401, 403])('将 fileUri 上传的 %i 响应分类为认证失败', async status => {
    uploadAsync.mockResolvedValue({ status });

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toThrow('WebDAV 身份验证失败');
    expect(cancelAsync).not.toHaveBeenCalled();
  });

  it.each([400, 404, 409, 500, 503])('将 fileUri 上传的 %i 响应分类为 WebDAV 上传失败', async status => {
    uploadAsync.mockResolvedValue({ status });

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toThrow(`WebDAV 上传失败 (${status})`);
    expect(cancelAsync).not.toHaveBeenCalled();
  });

  it.each([
    ['同时提供 payload 和 fileUri', { fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup', payload: 'encrypted', fileUri: 'file:///backup.ticketbackup' }],
    ['payload 和 fileUri 均未提供', { fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup' }],
    ['fileUri 不是 file:// 地址', { fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup', fileUri: 'https://example.test/backup.ticketbackup' }],
  ])('拒绝无效上传来源：%s', async (_name, upload) => {
    await expect(uploadWebDavBackup(config, upload as WebDavBackupUpload)).rejects.toThrow('备份清单无效');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(createUploadTask).not.toHaveBeenCalled();
    expect(getEndpointCredential).not.toHaveBeenCalled();
  });

  it('Web 端明确拒绝 fileUri 上传', async () => {
    platform.OS = 'web';

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toThrow('Web 端不支持从本地文件 URI 上传备份');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(createUploadTask).not.toHaveBeenCalled();
    expect(getEndpointCredential).not.toHaveBeenCalled();
  });

  it.each(['network unavailable', 'file unavailable'])('原生 fileUri 上传失败时统一为连接错误：%s', async message => {
    uploadAsync.mockRejectedValue(new Error(message));

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toThrow('WebDAV 连接失败');
    expect(cancelAsync).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('普通上传失败后的取消失败也报告未知状态', async () => {
    uploadAsync.mockRejectedValue(new Error('network unavailable'));
    cancelAsync.mockRejectedValue(new Error('cancel unavailable'));

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toBeInstanceOf(WebDavUploadStateUnknownError);
    expect(cancelAsync).toHaveBeenCalledTimes(1);
  });

  it('创建原生上传任务失败时统一为连接错误', async () => {
    createUploadTask.mockImplementation(() => {
      throw new Error('file unavailable');
    });

    await expect(uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    })).rejects.toThrow('WebDAV 连接失败');
    expect(uploadAsync).not.toHaveBeenCalled();
  });

  it('fileUri 上传超时时先取消原生任务再返回连接错误', async () => {
    jest.useFakeTimers();
    const events: string[] = [];
    uploadAsync.mockReturnValue(new Promise(() => undefined));
    cancelAsync.mockImplementation(async () => {
      events.push('cancel');
    });

    const result = uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    });
    const rejection = expect(result).rejects.toThrow('WebDAV 连接失败');
    result.catch(() => events.push('reject'));
    await jest.advanceTimersByTimeAsync(180_000);
    await rejection;

    expect(cancelAsync).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['cancel', 'reject']);
  });

  it('取消失败时明确报告上传状态未知，避免无条件重试', async () => {
    jest.useFakeTimers();
    uploadAsync.mockReturnValue(new Promise(() => undefined));
    cancelAsync.mockRejectedValue(new Error('cancel unavailable'));

    const result = uploadWebDavBackup({ ...config, remotePath: '/' }, {
      fileName,
      fileUri: 'file:///backup.ticketbackup',
    });
    const rejection = expect(result).rejects.toBeInstanceOf(WebDavUploadStateUnknownError);
    const messageRejection = expect(result).rejects.toThrow('WebDAV 上传状态未知');
    await jest.advanceTimersByTimeAsync(180_000);
    await rejection;
    await messageRejection;

    expect(cancelAsync).toHaveBeenCalledTimes(1);
  });

  it('拒绝无效的上传文件名', async () => {
    await expect(uploadWebDavBackup(config, {
      fileName: 'backup.zip',
      payload: 'encrypted',
    })).rejects.toThrow('备份清单无效');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('在身份验证失败时中止上传并返回明确错误', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 });
    const payload = 'encrypted';

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).rejects.toThrow('WebDAV 身份验证失败');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('在网络失败时中止上传并返回连接错误', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network unavailable'));
    const payload = 'encrypted';

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).rejects.toThrow('WebDAV 连接失败');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('接受已存在目录的 MKCOL 405 响应', async () => {
    const payload = 'encrypted';
    global.fetch = jest.fn()
      .mockResolvedValueOnce({ ok: false, status: 405 })
      .mockResolvedValueOnce({ ok: false, status: 405 })
      .mockResolvedValueOnce({ ok: true, status: 201 });

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).resolves.toBeUndefined();
  });

  it('在目录创建失败时返回状态码', async () => {
    const payload = 'encrypted';
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).rejects.toThrow('WebDAV 目录创建失败 (404)');
  });

  it('在缺少 WebDAV 密码时阻止网络请求', async () => {
    getEndpointCredential.mockResolvedValue(undefined);
    const payload = 'encrypted';

    await expect(uploadWebDavBackup(config, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).rejects.toThrow('WebDAV 备份未配置密码');
    expect(global.fetch).not.toHaveBeenCalled();
    expect(createUploadTask).not.toHaveBeenCalled();
  });

  it('拒绝带 query 或 hash 的 WebDAV 地址', async () => {
    const payload = 'encrypted';

    await expect(uploadWebDavBackup({ ...config, serverUrl: 'https://dav.example.test/base?token=secret' }, {
      fileName: 'ticket-backup-2026-08-06T12-00-00.ticketbackup',
      payload: payload,
    })).rejects.toThrow('不含凭据的 HTTPS 地址');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
