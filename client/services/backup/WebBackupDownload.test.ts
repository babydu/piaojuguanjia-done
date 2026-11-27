import { downloadBackupInBrowser } from './WebBackupDownload';

describe('WebBackupDownload', () => {
  const originalDocument = global.document;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    global.document = originalDocument;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    jest.useRealTimers();
  });

  it('通过浏览器下载 Blob，并在点击后清理锚点和 ObjectURL', () => {
    jest.useFakeTimers();
    const click = jest.fn();
    const remove = jest.fn();
    const appendChild = jest.fn();
    const anchor = { click, remove, style: { display: '' } } as unknown as HTMLAnchorElement;
    global.document = {
      createElement: jest.fn().mockReturnValue(anchor),
      body: { appendChild },
    } as unknown as Document;
    URL.createObjectURL = jest.fn().mockReturnValue('blob:ticket-backup');
    URL.revokeObjectURL = jest.fn();

    downloadBackupInBrowser('ticket-backup.ticketbackup', 'encrypted');

    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(anchor.href).toBe('blob:ticket-backup');
    expect(anchor.download).toBe('ticket-backup.ticketbackup');
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(click).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    jest.advanceTimersByTime(59_999);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:ticket-backup');
  });

  it('浏览器不支持 ObjectURL 时给出明确错误', () => {
    global.document = {} as Document;
    URL.createObjectURL = undefined as unknown as typeof URL.createObjectURL;

    expect(() => downloadBackupInBrowser('backup.ticketbackup', 'encrypted')).toThrow('当前浏览器不支持备份文件下载');
  });
});
