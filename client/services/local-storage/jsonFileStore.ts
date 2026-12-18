import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { INDEX_FILE, TICKETS_DIR, type StagedRestoreJournal } from './storagePaths';

/**
 * 读取 JSON 文件。文件不存在时返回默认值；已存在但读取/解析失败必须抛错，
 * 不能把损坏数据静默当成空数据，否则会造成设置重置或票据“消失”。
 */
export async function readLocalJsonFile<T>(filePath: string, defaultValue: T): Promise<T> {
  if (Platform.OS === 'web') {
    return JSON.parse(JSON.stringify(defaultValue)) as T;
  }

  const fileInfo = await FileSystem.getInfoAsync(filePath);
  if (!fileInfo.exists) {
    return JSON.parse(JSON.stringify(defaultValue)) as T;
  }

  try {
    const content = await FileSystem.readAsStringAsync(filePath);
    return JSON.parse(content) as T;
  } catch {
    // Parser errors may echo decrypted OCR/text; never log file paths or exception payloads.
    console.error('[LocalStorage] JSON 文件读取失败');
    throw new Error('本地数据文件损坏');
  }
}

/**
 * 所有 JSON 文件统一使用临时文件 + 备份文件 + rename 的原子替换流程。
 * compact 只控制格式，不再决定是否具备崩溃一致性。
 */
export async function writeLocalJsonFile<T>(
  filePath: string,
  data: T,
  compact: boolean = false,
): Promise<void> {
  if (Platform.OS === 'web') return;

  const temporaryPath = `${filePath}.tmp`;
  const backupPath = `${filePath}.bak`;
  const payload = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);

  try {
    await FileSystem.writeAsStringAsync(temporaryPath, payload);
    const existing = await FileSystem.getInfoAsync(filePath);
    await FileSystem.deleteAsync(backupPath, { idempotent: true });
    if (existing.exists) {
      await FileSystem.moveAsync({ from: filePath, to: backupPath });
    }
    try {
      await FileSystem.moveAsync({ from: temporaryPath, to: filePath });
    } catch (error) {
      if (existing.exists) {
        await FileSystem.moveAsync({ from: backupPath, to: filePath }).catch(() => undefined);
      }
      throw error;
    }
    await FileSystem.deleteAsync(backupPath, { idempotent: true });
  } catch (error) {
    console.error(`[LocalStorage] 写入文件失败 ${filePath}:`, error);
    throw error;
  }
}

/** 恢复任意原子 JSON 写入中断后留下的 .tmp/.bak 文件。 */
export async function recoverAtomicFile(filePath: string): Promise<void> {
  const temporaryPath = `${filePath}.tmp`;
  const backupPath = `${filePath}.bak`;
  const [fileInfo, temporaryInfo, backupInfo] = await Promise.all([
    FileSystem.getInfoAsync(filePath),
    FileSystem.getInfoAsync(temporaryPath),
    FileSystem.getInfoAsync(backupPath),
  ]);

  if (fileInfo.exists) {
    if (temporaryInfo.exists) await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
    if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
    return;
  }
  if (temporaryInfo.exists) {
    await FileSystem.moveAsync({ from: temporaryPath, to: filePath });
    if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
    return;
  }
  if (backupInfo.exists) {
    await FileSystem.moveAsync({ from: backupPath, to: filePath });
  }
}

/**
 * 恢复索引写入中断留下的中间态。
 * 原子替换过程中崩溃可能只留下 .tmp（新内容）或 .bak（旧内容）而正式文件缺失：
 * 优先用 .tmp（更接近最新），其次回退 .bak；正式文件在位时清理残留副本。
 */
export async function recoverIndexFile(baseDir: string): Promise<void> {
  const indexPath = `${baseDir}/${TICKETS_DIR}/${INDEX_FILE}`;
  const temporaryPath = `${indexPath}.tmp`;
  const backupPath = `${indexPath}.bak`;
  const [indexInfo, temporaryInfo, backupInfo] = await Promise.all([
    FileSystem.getInfoAsync(indexPath),
    FileSystem.getInfoAsync(temporaryPath),
    FileSystem.getInfoAsync(backupPath),
  ]);

  if (indexInfo.exists) {
    if (temporaryInfo.exists) await FileSystem.deleteAsync(temporaryPath, { idempotent: true });
    if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
    return;
  }

  if (temporaryInfo.exists) {
    console.warn('[LocalStorage] 检测到索引写入中断，从临时文件恢复');
    await FileSystem.moveAsync({ from: temporaryPath, to: indexPath });
    if (backupInfo.exists) await FileSystem.deleteAsync(backupPath, { idempotent: true });
    return;
  }

  if (backupInfo.exists) {
    console.warn('[LocalStorage] 检测到索引文件缺失，从备份文件恢复');
    await FileSystem.moveAsync({ from: backupPath, to: indexPath });
  }
}

export function isStagedRestoreJournal(value: unknown): value is StagedRestoreJournal {
  if (!value || typeof value !== 'object') return false;
  const journal = value as Partial<StagedRestoreJournal>;
  return journal.version === 1
    && (journal.phase === 'staging' || journal.phase === 'publishing')
    && typeof journal.stagingRoot === 'string'
    && Array.isArray(journal.tickets)
    && Array.isArray(journal.createdCollectionIds)
    && Array.isArray(journal.createdTagIds);
}
