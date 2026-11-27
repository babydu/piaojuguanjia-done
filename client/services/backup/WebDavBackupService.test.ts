jest.mock('@/services/security/SecureCredentialStore', () => ({
  getCredential: jest.fn(),
  getEndpointCredential: jest.fn(),
}), { virtual: true });

jest.mock('js-base64', () => ({
  Base64: {
    encode: (value: string) => Buffer.from(value).toString('base64'),
  },
}), { virtual: true });

import {
  shouldAttemptAutoBackup,
  uploadWebDavBackup,
} from './WebDavBackupService';
import type { WebDavBackupConfig } from '@/services/local-storage/types';

const getCredential = jest.requireMock('@/services/security/SecureCredentialStore').getCredential as jest.Mock;
const getEndpointCredential = jest.requireMock('@/services/security/SecureCredentialStore').getEndpointCredential as jest.Mock;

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
    getCredential.mockResolvedValue('password');
    getEndpointCredential.mockResolvedValue('password');
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201 });
  });

  it('仅在配置的低频间隔到期后提示自动备份', () => {
    expect(shouldAttemptAutoBackup({ ...config, lastAttemptAt: '2026-08-05T00:00:00.000Z' }, new Date('2026-08-05T12:00:00.000Z'))).toBe(false);
    expect(shouldAttemptAutoBackup({ ...config, lastAttemptAt: '2026-08-05T00:00:00.000Z' }, new Date('2026-08-06T00:00:00.000Z'))).toBe(true);
  });

  it('上传加密备份和校验后的版本化清单', async () => {
    const payload = '{"format":"ticketkeeper-encrypted-backup"}';
    const fileName = 'ticket-backup-2026-08-06T12-00-00.ticketbackup';

    await uploadWebDavBackup(config, {
      fileName,
      payload: payload,
    });

    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch).toHaveBeenNthCalledWith(1, 'https://dav.example.test/base/ticketkeeper', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).toHaveBeenNthCalledWith(2, 'https://dav.example.test/base/ticketkeeper/backups', expect.objectContaining({ method: 'MKCOL' }));
    expect(global.fetch).toHaveBeenNthCalledWith(3, 'https://dav.example.test/base/ticketkeeper/backups/ticket-backup-2026-08-06T12-00-00.ticketbackup', expect.objectContaining({ method: 'PUT' }));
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
