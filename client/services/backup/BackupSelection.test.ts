import type { LocalCollection, LocalTag, LocalTicket, TicketIndex } from '@/services/local-storage';
import { buildExistingTicketTimestampMap, parseSelectedBackupTicketIds, scopeBackupMetadata, selectTicketsForBackup } from './BackupSelection';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';
const ticket = (id: string, tags: string[], collectionId?: string): LocalTicket => ({
  id,
  title: id,
  tags,
  collectionId,
  images: [],
  isPrivate: false,
  isCloudSynced: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const collection = (id: string, name: string): LocalCollection => ({
  id,
  name,
  isCloudSynced: false,
  createdAt: '2026-01-01T00:00:00.000Z',
});
const tag = (id: string, name: string): LocalTag => ({ id, name, count: 1, isCloudSynced: false });

describe('批量备份范围选择', () => {
  it('去重并保持明确 ID 顺序，格式无效时不退化为全量备份', () => {
    expect(parseSelectedBackupTicketIds(`${ID_B}, ${ID_A},${ID_B}`)).toEqual([ID_B, ID_A]);
    expect(parseSelectedBackupTicketIds([`${ID_A},${ID_B}`])).toEqual([ID_A, ID_B]);
    expect(parseSelectedBackupTicketIds([ID_A, ID_B, ID_A])).toEqual([ID_A, ID_B]);
    expect(parseSelectedBackupTicketIds('ticket-1')).toBeNull();
    expect(parseSelectedBackupTicketIds(`${ID_A},ticket-1`)).toBeNull();
    expect(parseSelectedBackupTicketIds(' , ')).toBeNull();
  });

  it('只返回所选票据且缺票时明确失败', () => {
    const tickets = [ticket(ID_A, ['已选标签']), ticket(ID_B, ['未选标签'])];
    expect(selectTicketsForBackup(tickets, [ID_B, ID_A]).map(item => item.id)).toEqual([ID_B, ID_A]);
    expect(() => selectTicketsForBackup(tickets, [ID_C])).toThrow(`无法读取所选票据: ${ID_C}`);
    expect(() => selectTicketsForBackup(tickets, null)).toThrow('所选票据已失效');
  });

  it('恢复范围内公开票也读取真实元数据，范围外锁定私密票不阻断', async () => {
    const index: TicketIndex = {
      version: 1,
      lastUpdated: '2026-01-01T00:00:00.000Z',
      tickets: [
        { id: ID_A, title: '公开票', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', isPrivate: false, isCloudSynced: false, imageCount: 0 },
        { id: ID_B, title: '私密票据', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', isPrivate: true, isCloudSynced: false, imageCount: 0 },
      ],
    };
    const getTicket = jest.fn().mockResolvedValue({ updatedAt: '2026-01-03T00:00:00.000Z' });
    const timestamps = await buildExistingTicketTimestampMap(index, [ID_A], getTicket);
    expect(getTicket).toHaveBeenCalledTimes(1);
    expect(getTicket).toHaveBeenCalledWith(ID_A);
    expect(timestamps.get(ID_A)?.updatedAt).toBe('2026-01-03T00:00:00.000Z');
    expect(timestamps.get(ID_B)?.updatedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it.each([false, true])('恢复范围内元数据不可读时拒绝覆盖（isPrivate=%s）', async isPrivate => {
    const index: TicketIndex = {
      version: 1,
      lastUpdated: '2026-01-01T00:00:00.000Z',
      tickets: [
        { id: ID_A, title: '现有票', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', isPrivate, isCloudSynced: false, imageCount: 0 },
      ],
    };
    await expect(buildExistingTicketTimestampMap(index, [ID_A], jest.fn().mockResolvedValue(null)))
      .rejects.toThrow(isPrivate ? '无法读取现有私密票据' : '无法读取现有票据');
  });

  it('元数据不包含范围外私密合集或标签名称', () => {
    const tickets = [ticket(ID_A, ['已选标签'], 'selected-collection')];
    const scoped = scopeBackupMetadata(
      tickets,
      [collection('selected-collection', '已选合集'), collection('private-collection', '范围外私密合集')],
      [tag('selected-tag', '已选标签'), tag('private-tag', '范围外私密标签')],
    );
    expect(scoped.collections.map(item => item.name)).toEqual(['已选合集']);
    expect(scoped.tags.map(item => item.name)).toEqual(['已选标签']);
    expect(JSON.stringify(scoped)).not.toContain('范围外私密');
  });
});
