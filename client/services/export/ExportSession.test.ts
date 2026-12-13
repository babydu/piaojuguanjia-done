import type { LocalTicket, LocalTicketMutationContext } from '@/services/local-storage';
jest.mock('expo-crypto', () => ({ randomUUID: () => '11111111-1111-4111-8111-111111111111' }));
jest.mock('expo-file-system/legacy', () => ({ getInfoAsync: jest.fn(async () => ({ exists: true, size: 1024 })) }));
jest.mock('@/services/local-storage', () => ({ unifiedStorageService: {
  getTicketImageUri: jest.fn((_id: string, path: string) => `file:///source/${path}`),
  resolveTicketImageUri: jest.fn(async (_id: string, path: string) => `file:///source/${path}`),
  retainPrivateImageCache: jest.fn(), releasePrivateImageCache: jest.fn(async () => undefined),
} }));
let mockGeneration = 1;
let mockDeadline = Date.now() + 300000;
let mockListener: ((unlocked: boolean) => void) | undefined;
jest.mock('@/services/security/PrivacySession', () => ({
  getPrivacySessionGeneration: () => mockGeneration,
  getPrivacySessionDeadline: () => mockDeadline,
  subscribePrivacySession: (listener: (value: boolean) => void) => { mockListener = listener; return jest.fn(); },
}));
const mockBridge = { bindSources: jest.fn(async () => undefined), render: jest.fn(), preview: jest.fn(), cancel: jest.fn(async () => undefined), save: jest.fn(), share: jest.fn() };
jest.mock('./NativeExport', () => ({ exportBridge: () => mockBridge }));
import { ExportSession, exportSnapshots } from './ExportSession';
import { defaultExportOptions } from './exportModel';
import { unifiedStorageService } from '@/services/local-storage';
import * as FileSystem from 'expo-file-system/legacy';

const ticket: LocalTicket = { id: 'a', title: '仅合成内容', isPrivate: false, isCloudSynced: false, createdAt: '1', updatedAt: '1', tags: [], images: [
  { id: 'front', fileName: 'front.jpg', localPath: 'front.jpg', sortOrder: 1 },
  { id: 'back', fileName: 'back.jpg', localPath: 'back.jpg', sortOrder: 2 },
] };
const mutation = (value: LocalTicket | null) => ({ getTicketForExport: jest.fn(async () => value), registerExportSelection: jest.fn(async (groups: Array<{ imageIds: string[] }>) => ({ id: 'native-task', sources: groups.flatMap(group => group.imageIds.map(id => `handle-${id}`)) })) }) as unknown as LocalTicketMutationContext;
const make = (value = ticket) => new ExportSession('revision-key', [{ ticketId: value.id, imageIds: ['back'] }], defaultExportOptions(), exportSnapshots([value]));
beforeEach(() => {
  jest.clearAllMocks(); mockGeneration = 1; mockDeadline = Date.now() + 300000;
  jest.mocked(FileSystem.getInfoAsync).mockReset().mockResolvedValue({ exists: true, isDirectory: false, size: 1024, uri: 'synthetic', modificationTime: 1 });
  mockBridge.render.mockImplementation(async (request: { id: string }) => ({ id: request.id, count: 1, pages: 1, bytes: 1234, expiresAt: Date.now() + 300000 }));
  mockBridge.preview.mockResolvedValue('file:///preview.jpg'); mockBridge.share.mockResolvedValue('opened');
  mockBridge.save.mockResolvedValue({ saved: 1, failed: 0, unprocessed: 0, stopped: false });
});
it('passes only selected original URI and identical PDF model to native; never writes source metadata', async () => {
  const original = JSON.stringify(ticket); const job = make();
  await job.render(mutation(ticket));
  const request = mockBridge.render.mock.calls[0][0];
  expect(Object.keys(request).sort()).toEqual(['id', 'pages']);
  expect(request.pages[0].elements).toHaveLength(1); expect(request.pages[0].elements[0].uri).toBe('handle-back');
  await job.preview(0); expect(mockBridge.preview).toHaveBeenCalledWith(job.id, 0);
  expect(JSON.stringify(ticket)).toBe(original);
});
it.each([null, { ...ticket, isPrivate: true }, { ...ticket, updatedAt: '2' }, { ...ticket, images: [] }])('rejects missing/moved/changed selection %# rather than expanding it', async value => {
  await expect(make().render(mutation(value))).rejects.toThrow(); expect(mockBridge.render).not.toHaveBeenCalled();
});
it('revalidates source version before external delivery', async () => {
  const job = make(); await job.render(mutation(ticket));
  await expect(job.deliver(mutation({ ...ticket, updatedAt: '2' }), null)).rejects.toThrow();
  expect(mockBridge.share).not.toHaveBeenCalled();
});
it('private generation replacement during reread prevents rendering', async () => {
  const value = { ...ticket, isPrivate: true }; const job = make(value);
  const read = { getTicketForExport: async () => { mockGeneration += 2; return value; } } as unknown as LocalTicketMutationContext;
  await expect(job.render(read)).rejects.toThrow('隐私会话'); expect(mockBridge.render).not.toHaveBeenCalled();
});
it('lock invalidates preview and delivery; only explicit new session can use a new generation', async () => {
  const value = { ...ticket, isPrivate: true }; const job = make(value); await job.render(mutation(value));
  mockListener?.(false); mockGeneration += 2;
  await expect(job.preview(0)).rejects.toThrow(); await expect(job.deliver(mutation(value), 'chosen-directory')).rejects.toThrow();
  expect(mockBridge.cancel).toHaveBeenCalledWith('native-task'); expect(mockBridge.save).not.toHaveBeenCalled();
  expect(unifiedStorageService.releasePrivateImageCache).toHaveBeenCalledTimes(1);
  const fresh = make(value); await fresh.render(mutation(value));
  expect(mockBridge.save).not.toHaveBeenCalled(); // Regeneration is not external authorization.
  await fresh.deliver(mutation(value), 'chosen-directory'); expect(mockBridge.save).toHaveBeenCalledTimes(1);
});
it('cancel while native renders discards late output and releases source lease', async () => {
  const value = { ...ticket, isPrivate: true }; const job = make(value);
  let resolve!: (value: unknown) => void;
  mockBridge.render.mockImplementation(() => new Promise(done => { resolve = done; }));
  const pending = job.render(mutation(value));
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  expect(mockBridge.render).toHaveBeenCalledTimes(1);
  await job.cancel(); resolve({ id: job.id, count: 1, pages: 1, bytes: 1, expiresAt: Date.now() + 300000 });
  await expect(pending).rejects.toThrow('取消');
  expect(unifiedStorageService.releasePrivateImageCache).toHaveBeenCalledTimes(1); expect(mockBridge.share).not.toHaveBeenCalled();
});
it('double rendering and double delivery cannot cross the bridge twice', async () => {
  const job = make(); const first = job.render(mutation(ticket));
  await expect(job.render(mutation(ticket))).rejects.toThrow(); await first;
  const share = job.deliver(mutation(ticket), null);
  await expect(job.deliver(mutation(ticket), null)).rejects.toThrow(); await share;
  expect(mockBridge.share).toHaveBeenCalledTimes(1);
});
it('reports actual partial save counts without treating picker/share opening as sending', async () => {
  const job = make(); await job.render(mutation(ticket));
  mockBridge.save.mockResolvedValue({ saved: 0, failed: 1, unprocessed: 0, stopped: false });
  expect(await job.deliver(mutation(ticket), 'destination')).toEqual({ saved: 0, failed: 1, unprocessed: 0, stopped: false });
  expect(await job.deliver(mutation(ticket), null)).toBe('opened');
});
it.each(['total', 'last-missing', 'lock'])('preflight %s failure decrypts nothing and retains no lease', async mode => {
  const value = { ...ticket, isPrivate: true, images: Array.from({ length: 9 }, (_, i) => ({ id: `${i}`, fileName: `${i}.jpg`, localPath: `${i}.jpg.enc`, sortOrder: i })) };
  let calls = 0;
  jest.mocked(FileSystem.getInfoAsync).mockImplementation(async () => {
    calls += 1;
    if (mode === 'last-missing' && calls === 9) return { exists: false, isDirectory: false, uri: 'synthetic' };
    if (mode === 'lock' && calls === 8) mockGeneration += 1;
    return { exists: true, isDirectory: false, size: mode === 'total' ? 32 * 1024 * 1024 : 1024, modificationTime: 1, uri: 'synthetic' };
  });
  const job = new ExportSession('draft', [{ ticketId: value.id, imageIds: value.images.map(image => image.id) }], defaultExportOptions('images'), exportSnapshots([value]));
  await expect(job.render(mutation(value))).rejects.toThrow();
  expect(unifiedStorageService.resolveTicketImageUri).not.toHaveBeenCalled();
  expect(unifiedStorageService.retainPrivateImageCache).not.toHaveBeenCalled();
  expect(mockBridge.render).not.toHaveBeenCalled();
});
it('accepts exact 256MiB preflight boundary and rechecks every source before use', async () => {
  const value = { ...ticket, images: Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, fileName: `${i}.jpg`, localPath: `${i}.jpg`, sortOrder: i })) };
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({ exists: true, isDirectory: false, size: 32 * 1024 * 1024, modificationTime: 1, uri: 'synthetic' });
  const job = new ExportSession('draft', [{ ticketId: value.id, imageIds: value.images.map(image => image.id) }], defaultExportOptions(), exportSnapshots([value]));
  await job.render(mutation(value));
  expect(FileSystem.getInfoAsync).toHaveBeenCalledTimes(16);
  expect(unifiedStorageService.resolveTicketImageUri).toHaveBeenCalledTimes(8);
});
it('source changed after preflight cannot be decrypted or rendered', async () => {
  jest.mocked(FileSystem.getInfoAsync).mockResolvedValueOnce({ exists: true, isDirectory: false, size: 1024, modificationTime: 1, uri: 'synthetic' }).mockResolvedValue({ exists: true, isDirectory: false, size: 1024, modificationTime: 2, uri: 'synthetic' });
  await expect(make().render(mutation(ticket))).rejects.toThrow('选择已失效');
  expect(unifiedStorageService.resolveTicketImageUri).not.toHaveBeenCalled();
});
it.each([6, 51])('renders %i-image PDF with native source handles and no caller authorization fields', async count => {
  const value = { ...ticket, images: Array.from({ length: count }, (_, i) => ({ id: `${i}`, fileName: `${i}.jpg`, localPath: `${i}.jpg`, sortOrder: i })) };
  const job = new ExportSession('draft', [{ ticketId: value.id, imageIds: value.images.map(image => image.id) }], defaultExportOptions(), exportSnapshots([value]));
  await job.render(mutation(value)); expect(mockBridge.render.mock.calls[0][0].pages).toHaveLength(count);
});
it('deadline expiry prevents delivery', async () => {
  const job = make(); mockBridge.render.mockImplementation(async () => ({ id: job.id, count: 1, pages: 1, bytes: 1, expiresAt: Date.now() - 1 }));
  await job.render(mutation(ticket)); await expect(job.deliver(mutation(ticket), null)).rejects.toThrow('过期');
  expect(mockBridge.share).not.toHaveBeenCalled();
});
