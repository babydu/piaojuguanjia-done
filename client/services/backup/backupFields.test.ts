import { DEFAULT_LOCAL_SETTINGS, normalizeLocalSettings } from '@/services/local-storage/types';
import {
  MAX_FIELD_DEFINITIONS,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';
import {
  buildBackupData,
  buildSafeBackupSettings,
  mergeBackupFieldDefinitions,
  readBackupFieldDefinitions,
  sanitizeRestoredStructuredTicket,
  scopeBackupFieldDefinitions,
} from './backupFields';
import type { LocalTicket } from '@/services/local-storage/types';
import { validateBackup, type BackupData, type BackupManifest } from './backupValidation';
import { BACKUP_VERSION } from './backupValidation';

const baseTime = '2026-12-16T00:00:00.000Z';

function field(overrides: Partial<TicketFieldDefinition> = {}): TicketFieldDefinition {
  return {
    id: 'field-a',
    name: '商户',
    type: 'text',
    enabled: true,
    sortOrder: 0,
    createdAt: baseTime,
    updatedAt: baseTime,
    ...overrides,
  };
}

function ticket(overrides: Partial<LocalTicket> = {}): LocalTicket {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    title: '票据',
    isPrivate: false,
    createdAt: baseTime,
    updatedAt: baseTime,
    images: [],
    tags: [],
    isCloudSynced: false,
    ...overrides,
  };
}

describe('backup field definitions', () => {
  it('reads both optional locations, prefers newer duplicate IDs, and preserves same-name different IDs', () => {
    const older = field({ name: '旧名称', updatedAt: '2026-12-14T00:00:00.000Z' });
    const newer = field({ name: '新名称', updatedAt: '2026-12-15T00:00:00.000Z' });
    const sameNameOtherId = field({ id: 'field-b', sortOrder: 1 });
    const definitions = readBackupFieldDefinitions({
      fieldDefinitions: [older, newer, sameNameOtherId],
      settings: { ticketFieldDefinitions: [older] },
    });

    expect(definitions).toHaveLength(2);
    expect(definitions.find(item => item.id === 'field-a')?.name).toBe('新名称');
    expect(definitions.map(item => item.id).sort()).toEqual(['field-a', 'field-b']);
  });

  it('drops malformed definitions and bounds raw arrays without throwing', () => {
    const huge = Array.from({ length: 1000 }, (_, index) => index === 999
      ? field({ id: 'valid-last', name: '最后' })
      : field({ id: `bad id ${index}`, name: '坏定义' }));
    expect(readBackupFieldDefinitions({ fieldDefinitions: huge })).toEqual([]);
    expect(readBackupFieldDefinitions({
      fieldDefinitions: [null, 42, field({ id: 'bad id' }), field({ name: 'x'.repeat(31) })],
      settings: [],
    })).toEqual([]);
    expect(readBackupFieldDefinitions(null)).toEqual([]);
  });

  it('merges by ID with newer updatedAt, keeps local on equal time and preserves deleted definitions', () => {
    const localNewer = field({ name: '本地新名', updatedAt: '2026-12-16T01:00:00.000Z' });
    const incomingOlder = field({ name: '备份旧名', updatedAt: '2026-12-15T00:00:00.000Z' });
    const localEqual = field({ id: 'equal', name: '同时间本地', sortOrder: 1 });
    const incomingEqual = field({ id: 'equal', name: '同时间备份', sortOrder: 1 });
    const deletedIncoming = field({
      id: 'deleted',
      name: '已删除历史字段',
      enabled: false,
      deletedAt: baseTime,
      updatedAt: '2026-12-16T02:00:00.000Z',
      sortOrder: 2,
    });

    const result = mergeBackupFieldDefinitions(
      [localNewer, localEqual],
      [incomingOlder, incomingEqual, deletedIncoming],
    );

    expect(result.definitions.find(item => item.id === 'field-a')?.name).toBe('本地新名');
    expect(result.definitions.find(item => item.id === 'equal')?.name).toBe('同时间本地');
    expect(result.definitions.find(item => item.id === 'deleted')).toMatchObject({
      name: '已删除历史字段',
      enabled: false,
      deletedAt: baseTime,
    });
    expect(result.updated).toBe(0);
    expect(result.added).toBe(1);
  });

  it('deterministically renames only the later same-name different-ID definition and reruns identically', () => {
    const local = field({ id: 'local', name: '商户' });
    const incomingA = field({ id: 'remote-a', name: '商户', sortOrder: 1 });
    const incomingB = field({ id: 'remote-b', name: '商户', sortOrder: 2 });

    const first = mergeBackupFieldDefinitions([local], [incomingA, incomingB]);
    const second = mergeBackupFieldDefinitions([local], [incomingB, incomingA]);
    expect(first.definitions).toEqual(second.definitions);

    const names = first.definitions.map(item => item.name);
    expect(names[0]).toBe('商户');
    expect(new Set(names.map(name => name.toLocaleLowerCase())).size).toBe(3);
    expect(names.slice(1).every(name => name.startsWith('商户#'))).toBe(true);

    // 将合并结果作为下一次本地定义再恢复同一备份，不应继续随机改写名称。
    const rerun = mergeBackupFieldDefinitions(first.definitions, [incomingA, incomingB]);
    expect(rerun.definitions).toEqual(first.definitions);
    expect(rerun.changed).toBe(false);
  });

  it('preserves pre-existing local same-name different-ID definitions instead of letting settings drop one', () => {
    const localA = field({ id: 'local-a', name: '商户', sortOrder: 0 });
    const localB = field({ id: 'local-b', name: '商户', sortOrder: 1 });
    const result = mergeBackupFieldDefinitions([localA, localB], []);
    const names = result.definitions.map(item => item.name);

    expect(result.definitions.map(item => item.id).sort()).toEqual(['local-a', 'local-b']);
    expect(new Set(names.map(name => name.toLocaleLowerCase())).size).toBe(2);
    expect(names).toContain('商户');
    expect(names.some(name => name.startsWith('商户#'))).toBe(true);

    const rerun = mergeBackupFieldDefinitions(result.definitions, []);
    expect(rerun.definitions).toEqual(result.definitions);
    expect(rerun.changed).toBe(false);

    const persisted = normalizeLocalSettings({
      ...DEFAULT_LOCAL_SETTINGS,
      ticketFieldDefinitions: result.definitions,
    });
    expect(persisted.ticketFieldDefinitions).toHaveLength(2);
    expect(persisted.ticketFieldDefinitions.map(item => item.id).sort()).toEqual(['local-a', 'local-b']);
  });

  it('never resurrects a locally deleted ID from an older backup and preserves incoming deletion', () => {
    const deletedLocal = field({
      name: '历史商户',
      enabled: false,
      deletedAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    });
    const olderActive = field({ name: '历史商户', updatedAt: '2026-12-14T00:00:00.000Z' });
    const kept = mergeBackupFieldDefinitions([deletedLocal], [olderActive]);
    expect(kept.definitions[0]).toMatchObject({
      id: 'field-a',
      enabled: false,
      deletedAt: deletedLocal.deletedAt,
    });

    const newerLocalActive = field({ updatedAt: '2026-12-16T03:00:00.000Z' });
    const olderIncomingDeleted = field({
      enabled: false,
      deletedAt: '2026-12-15T00:00:00.000Z',
      updatedAt: '2026-12-15T00:00:00.000Z',
    });
    const merged = mergeBackupFieldDefinitions([newerLocalActive], [olderIncomingDeleted]);
    expect(merged.definitions[0]).toMatchObject({ enabled: false, deletedAt: olderIncomingDeleted.deletedAt });
  });

  it('caps total definitions at 50 while retaining local definitions and counting skipped entries', () => {
    const local = Array.from({ length: MAX_FIELD_DEFINITIONS }, (_, index) => field({
      id: `local-${index}`,
      name: `本地字段${index}`,
      sortOrder: index,
    }));
    const incoming = field({ id: 'extra', name: '额外' });
    const result = mergeBackupFieldDefinitions(local, [incoming]);
    expect(result.definitions).toHaveLength(MAX_FIELD_DEFINITIONS);
    expect(result.skipped).toBe(1);
    expect(result.definitions.some(item => item.id === 'extra')).toBe(false);
  });

  it('scopes definitions to referenced custom value IDs', () => {
    const definitions = [field(), field({ id: 'unused', name: '未使用', sortOrder: 1 })];
    const scoped = scopeBackupFieldDefinitions([
      ticket({ customFields: { 'field-a': '历史值' } }),
    ], definitions);
    expect(scoped.map(item => item.id)).toEqual(['field-a']);
  });

  it('sanitizes restored money and values using backup definition types without losing unknown history', () => {
    const definitions = [
      field({ id: 'number', name: '数量', type: 'number' }),
      field({ id: 'date', name: '日期', type: 'date' }),
    ];
    const restored = sanitizeRestoredStructuredTicket(ticket({
      amount: '-12',
      currency: 'CNY',
      customFields: {
        number: '12.3',
        date: '2026-02-30',
        unknown: '保留历史值',
        'bad id': '丢弃',
      },
    }), definitions);

    expect(restored.amount).toBeUndefined();
    expect(restored.currency).toBeUndefined();
    expect(restored.customFields).toEqual({ number: '12.30', unknown: '保留历史值' });
  });

  it('exports only the safe settings subset', () => {
    const definitions = [field()];
    expect(buildSafeBackupSettings({
      ticketFieldDefinitions: definitions,
      // 以下字段通过对象扩展模拟未来误传，也不能进入载荷。
      webdav: { serverUrl: 'https://secret.example', username: 'user', password: 'must-not-export' },
      llm: { baseUrl: 'https://key.example', apiKey: 'must-not-export' },
    } as never)).toEqual({ ticketFieldDefinitions: definitions });
  });

  it('builds one shared payload with matching definitions and no local image paths or secrets', () => {
    const definitions = [field({ id: 'same-a', name: '同名' }), field({ id: 'same-b', name: '同名', sortOrder: 1 })];
    const data = buildBackupData({
      tickets: [ticket({ localPath: '/private/ticket', amount: '12.3', currency: 'CNY' })],
      collections: [],
      tags: [],
      fieldDefinitions: definitions,
    });
    const serialized = JSON.stringify(data);

    expect(data.fieldDefinitions).toEqual(definitions);
    expect(data.settings?.ticketFieldDefinitions).toEqual(definitions);
    expect(data.tickets[0].localPath).toBeUndefined();
    expect(data.tickets[0].amount).toBe('12.3');
    expect(serialized).not.toContain('must-not-export');
    expect(Object.keys(data.settings ?? {})).toEqual(['ticketFieldDefinitions']);
  });
});

describe('validateBackup optional structured fields', () => {
  function data(overrides: Partial<BackupData> = {}): BackupData {
    return { tickets: [], collections: [], tags: [], ...overrides };
  }

  function manifest(backupData: BackupData): BackupManifest {
    return {
      version: BACKUP_VERSION,
      appName: '测试',
      exportedAt: baseTime,
      ticketCount: backupData.tickets.length,
      imageCount: 0,
      platform: 'android',
      backupSource: 'local',
      backupTimeRange: 'all',
    };
  }

  it('accepts old backups without fieldDefinitions/settings', () => {
    const oldData = data();
    expect(() => validateBackup(manifest(oldData), oldData)).not.toThrow();
  });

  it('accepts new optional keys and tolerates malformed entries through sanitization', () => {
    const next = data({
      fieldDefinitions: [field(), null as unknown as TicketFieldDefinition],
      settings: { ticketFieldDefinitions: [field({ id: 'field-b', name: '另一字段' })] },
    });
    expect(() => validateBackup(manifest(next), next)).not.toThrow();
  });

  it('rejects wrong container types for the new optional keys', () => {
    expect(() => validateBackup(manifest(data({ fieldDefinitions: {} as never })), data({ fieldDefinitions: {} as never }))).toThrow('字段定义');
    expect(() => validateBackup(manifest(data({ settings: [] as never })), data({ settings: [] as never }))).toThrow('备份设置');
    const badSettings = data({ settings: { ticketFieldDefinitions: 'no' } as never });
    expect(() => validateBackup(manifest(badSettings), badSettings)).toThrow('字段定义');
  });
});
