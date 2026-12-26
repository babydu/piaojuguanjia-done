import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform } from 'react-native';
import Toast from 'react-native-toast-message';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import JSZip from 'jszip';
import { useI18n } from '@/contexts/I18nProvider';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { unifiedStorageService } from '@/services/local-storage';
import type { LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import {
  decryptBackupPayload,
  isEncryptedBackupEnvelope,
  isPlainBackupEnvelope,
  MIN_IMPORT_BACKUP_PASSWORD_LENGTH,
  type EncryptedBackupEnvelope,
} from '@/services/backup/BackupCryptoService';
import { BackupReaderReleaseRegistry, openBackupFile, BackupStreamReader } from '@/services/backup/BackupStreamService';
import { NativeBackupFileAdapter } from '@/services/backup/NativeBackupFileAdapter';
import {
  validateBackupArchiveSize,
  validateBackupImportFileSize,
} from '@/services/backup/BackupRestoreValidation';
import {
  BackupData,
  BackupManifest,
  validateBackup,
} from '@/services/backup/backupValidation';
import {
  mergeBackupFieldDefinitions,
  readBackupFieldDefinitions,
} from '@/services/backup/backupFields';
import {
  BackupRestoreFailedError,
  formatRestoreSummary,
  restoreBackupIncrementally,
  validateBackupArchive,
  validateStreamArchive,
  type BackupArchive,
} from '@/services/backup/backupRestore';
import type { BackupResultData } from '../components/BackupResultModal';

const EncodingType = FileSystem.EncodingType;
const cacheDirectory = FileSystem.cacheDirectory;
const nativeBackupFileAdapter = new NativeBackupFileAdapter();

const BACKUP_FILE_EXTENSION = '.ticketbackup';

interface PendingImportFile {
  uri: string;
  name?: string;
  size?: number | null;
  stream: boolean;
}

export type PendingRestoreConfirmation = {
  backupData: BackupData;
  archive: BackupArchive;
  manifest: BackupManifest;
  isPlain: boolean;
  sourceUri?: string;
};

/**
 * 备份导入与增量恢复：选文件、密码校验、归档校验、确认与恢复执行。
 * 所有缓存副本的释放都在这里收口，页面只负责渲染弹窗。
 */
export function useBackupRestore(options: {
  loadStats: () => Promise<void>;
  onResult: (data: BackupResultData) => void;
}) {
  const { loadStats, onResult } = options;
  const { t } = useI18n();
  const { runExclusive } = useAppOperation();
  const [importing, setImporting] = useState(false);
  const [showImportPasswordModal, setShowImportPasswordModal] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState<PendingImportFile | null>(null);
  const [importPassword, setImportPassword] = useState('');
  const [importSubmitting, setImportSubmitting] = useState(false);
  const [restoreConfirmation, setRestoreConfirmation] = useState<PendingRestoreConfirmation | null>(null);
  const pendingImportFileRef = useRef<PendingImportFile | null>(null);
  const restoreConfirmationRef = useRef<PendingRestoreConfirmation | null>(null);
  const mountedRef = useRef(true);
  const importSubmissionRef = useRef(false);
  const restoreSubmissionRef = useRef(false);
  const retainedBackupFilesRef = useRef(new Set<string>());
  const backupReaderReleaseRegistryRef = useRef(new BackupReaderReleaseRegistry());

  const updatePendingImportFile = useCallback((pending: PendingImportFile | null) => {
    pendingImportFileRef.current = pending;
    setPendingImportFile(pending);
  }, []);

  const updateRestoreConfirmation = useCallback((pending: PendingRestoreConfirmation | null) => {
    restoreConfirmationRef.current = pending;
    setRestoreConfirmation(pending);
  }, []);

  const deleteBackupCacheFile = useCallback(async (sourceUri: string) => {
    retainedBackupFilesRef.current.delete(sourceUri);
    await FileSystem.deleteAsync(sourceUri, { idempotent: true }).catch(error => {
      console.error('[Backup] 清理备份缓存失败:', error);
    });
  }, []);

  const releaseRestoreArchive = useCallback(async (archive: BackupArchive, sourceUri?: string): Promise<boolean> => {
    if (archive instanceof BackupStreamReader) {
      const released = await backupReaderReleaseRegistryRef.current.release(archive, sourceUri);
      if (!released) {
        if (sourceUri) retainedBackupFilesRef.current.add(sourceUri);
        Toast.show({ type: 'error', text1: t("备份文件关闭失败"), text2: t("已保留缓存副本，请稍后重启应用让系统清理") });
        return false;
      }
    }
    if (sourceUri) await deleteBackupCacheFile(sourceUri);
    return true;
  }, [deleteBackupCacheFile, t]);

  const cleanupIdleRestoreResources = useCallback(async () => {
    // 已提交的导入/恢复由任务 finally 负责释放；这里只清理空闲态残留资源。
    if (importSubmissionRef.current || restoreSubmissionRef.current) return;
    for (const released of await backupReaderReleaseRegistryRef.current.retry()) {
      if (released.sourceUri) await deleteBackupCacheFile(released.sourceUri);
    }
    const pendingRestore = restoreConfirmationRef.current;
    restoreConfirmationRef.current = null;
    if (pendingRestore) await releaseRestoreArchive(pendingRestore.archive, pendingRestore.sourceUri);

    const pendingImport = pendingImportFileRef.current;
    pendingImportFileRef.current = null;
    if (pendingImport && !retainedBackupFilesRef.current.has(pendingImport.uri)) {
      await FileSystem.deleteAsync(pendingImport.uri, { idempotent: true }).catch(error => {
        console.error('[Backup] 清理待导入备份失败:', error);
      });
    }
  }, [deleteBackupCacheFile, releaseRestoreArchive]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void cleanupIdleRestoreResources();
    };
  }, [cleanupIdleRestoreResources]);

  const confirmRestore = (
    backupData: BackupData,
    archive: BackupArchive,
    manifest: BackupManifest,
    isPlain: boolean,
    sourceUri?: string,
  ) => {
    updateRestoreConfirmation({ backupData, archive, manifest, isPlain, sourceUri });
  };

  const cancelRestoreConfirmation = () => {
    if (restoreSubmissionRef.current || !restoreConfirmation) return;
    const pending = restoreConfirmation;
    updateRestoreConfirmation(null);
    setImporting(false);
    void releaseRestoreArchive(pending.archive, pending.sourceUri);
  };

  const submitRestoreConfirmation = () => {
    if (restoreSubmissionRef.current || !restoreConfirmation) return;
    restoreSubmissionRef.current = true;
    const pending = restoreConfirmation;
    updateRestoreConfirmation(null);
    void performRestore(pending.backupData, pending.archive, pending.manifest, pending.sourceUri)
      .finally(async () => {
        restoreSubmissionRef.current = false;
        if (!mountedRef.current) await cleanupIdleRestoreResources();
      });
  };

  const prepareStreamRestore = async (uri: string, password?: string, isPlain = false) => {
    const archive = await openBackupFile(nativeBackupFileAdapter, uri, password);
    try {
      const manifest: BackupManifest = JSON.parse(await archive.readText('manifest.json'));
      const backupData: BackupData = JSON.parse(await archive.readText('data.json'));
      validateBackup(manifest, backupData);
      validateStreamArchive(archive, backupData);
      confirmRestore(backupData, archive, manifest, isPlain, uri);
    } catch (error) {
      await releaseRestoreArchive(archive, uri);
      throw error;
    }
  };

  /** 旧版 JSON + Base64 ZIP 信封仍可读取；只有这条兼容路径保留全量内存。 */
  const restoreFromBase64Content = async (base64Content: string, isPlain: boolean, sourceUri?: string) => {
    Toast.show({ type: 'info', text1: t("正在读取备份文件..."), position: 'top' });
    const zip = await JSZip.loadAsync(base64Content, { base64: true, checkCRC32: true });
    validateBackupArchiveSize(zip.files);
    const manifest: BackupManifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    const backupData: BackupData = JSON.parse(await zip.file('data.json')!.async('string'));
    validateBackup(manifest, backupData);
    validateBackupArchive(zip, backupData);
    confirmRestore(backupData, zip, manifest, isPlain, sourceUri);
  };

  /** 导入备份 */
  const handleImport = async () => {
    if (Platform.OS === 'web') {
      Toast.show({ type: 'info', text1: t("请在移动端恢复"), text2: t("Web 端没有持久化本地票据仓库") });
      return;
    }
    if (importing || importSubmissionRef.current) return;
    importSubmissionRef.current = true;

    let ownedUri = '';
    let pickerUri = '';
    let keepOwnedFile = false;
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ['application/zip', 'application/octet-stream', '*/*'], copyToCacheDirectory: true });
      if (result.canceled || !result.assets || result.assets.length === 0) return;
      const file = result.assets[0];
      pickerUri = file.uri;
      setImporting(true);
      await runExclusive(t("读取备份数据"), async () => {
        try {
          if (!file.name?.endsWith(BACKUP_FILE_EXTENSION)) throw new Error(t("请选择 .ticketbackup 文件"));
          validateBackupImportFileSize(file.size);
          // DocumentPicker 的副本随时可能被系统回收，立即复制到应用自有缓存。
          ownedUri = `${cacheDirectory}import-${Crypto.randomUUID()}${BACKUP_FILE_EXTENSION}`;
          await FileSystem.copyAsync({ from: file.uri, to: ownedUri });
          const probeHandle = await nativeBackupFileAdapter.openFile(ownedUri);
          let streamFormat: string | undefined;
          let probeError: unknown;
          let probeReadFailed = false;
          try {
            const prefix = await probeHandle.readAt(0, 8);
            if (new TextDecoder().decode(prefix.subarray(0, 4)) === 'TKB3') {
              const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
              const headerLength = view.getUint32(4, true);
              if (headerLength < 1 || headerLength > 64 * 1024) throw new Error(t("备份文件内容无效"));
              const headerBytes = await probeHandle.readAt(8, headerLength);
              const format = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(headerBytes)) as { format?: unknown }).format;
              if (typeof format === 'string') streamFormat = format;
            }
          } catch (error) {
            probeReadFailed = true;
            probeError = error;
          }
          try {
            await probeHandle.close();
          } catch {
            try {
              await probeHandle.close();
            } catch (closeError) {
              retainedBackupFilesRef.current.add(ownedUri);
              console.error('[Backup] 格式探测句柄关闭失败:', closeError);
              Toast.show({ type: 'error', text1: t("备份文件关闭失败"), text2: t("已保留缓存副本，请稍后重启应用让系统清理") });
              throw closeError;
            }
          }
          if (probeReadFailed) throw probeError;

          if (streamFormat === 'ticketkeeper-encrypted-stream') {
            updatePendingImportFile({ uri: ownedUri, name: file.name, size: file.size, stream: true });
            setShowImportPasswordModal(true);
            keepOwnedFile = true;
          } else if (streamFormat === 'ticketkeeper-plain-stream') {
            await prepareStreamRestore(ownedUri, undefined, true);
            keepOwnedFile = true;
          } else if (streamFormat === undefined) {
            const content = await FileSystem.readAsStringAsync(ownedUri, { encoding: EncodingType.UTF8 });
            validateBackupImportFileSize(new TextEncoder().encode(content).length);
            const envelope: unknown = JSON.parse(content);
            if (isEncryptedBackupEnvelope(envelope)) {
              updatePendingImportFile({ uri: ownedUri, name: file.name, size: file.size, stream: false });
              setShowImportPasswordModal(true);
              keepOwnedFile = true;
            } else if (isPlainBackupEnvelope(envelope)) {
              await restoreFromBase64Content(envelope.payload, true, ownedUri);
              keepOwnedFile = true;
            } else {
              throw new Error(t("该文件不是有效的备份文件"));
            }
          } else {
            throw new Error(t("该文件不是有效的备份文件"));
          }
        } finally {
          await FileSystem.deleteAsync(file.uri, { idempotent: true }).catch(() => undefined);
        }
      });
    } catch (error) {
      setImporting(false);
      console.error('选择备份文件失败:', error);
      Toast.show({ type: 'error', text1: t("选择文件失败"), text2: error instanceof Error ? t(error.message) : t("未知错误") });
    } finally {
      importSubmissionRef.current = false;
      if (pickerUri) await FileSystem.deleteAsync(pickerUri, { idempotent: true }).catch(() => undefined);
      if (!keepOwnedFile && !retainedBackupFilesRef.current.has(ownedUri)) {
        await FileSystem.deleteAsync(ownedUri, { idempotent: true }).catch(() => undefined);
      }
      if (!mountedRef.current) await cleanupIdleRestoreResources();
    }
  };

  const cancelPendingImport = () => {
    if (importSubmissionRef.current) return;
    const pending = pendingImportFile;
    setShowImportPasswordModal(false);
    updatePendingImportFile(null);
    setImportPassword('');
    setImporting(false);
    if (pending) void FileSystem.deleteAsync(pending.uri, { idempotent: true });
  };

  const handleConfirmImportPassword = async () => {
    const pending = pendingImportFile;
    if (!pending || importSubmissionRef.current) return;
    if (importPassword.length < MIN_IMPORT_BACKUP_PASSWORD_LENGTH) {
      Toast.show({ type: 'error', text1: t("请输入备份密码"), text2: t("恢复加密备份需要输入正确的备份密码") });
      return;
    }

    importSubmissionRef.current = true;
    setImportSubmitting(true);
    let handedOff = false;
    try {
      setShowImportPasswordModal(false);
      setImporting(true);
      Toast.show({ type: 'info', text1: t("正在读取备份文件..."), position: 'top' });
      await runExclusive(t("读取备份数据"), async () => {
        if (pending.stream) {
          await prepareStreamRestore(pending.uri, importPassword);
        } else {
          const encryptedContent = await FileSystem.readAsStringAsync(pending.uri, { encoding: EncodingType.UTF8 });
          validateBackupImportFileSize(new TextEncoder().encode(encryptedContent).length);
          const encryptedEnvelope = JSON.parse(encryptedContent) as EncryptedBackupEnvelope;
          const base64Content = await decryptBackupPayload(encryptedEnvelope, importPassword);
          await restoreFromBase64Content(base64Content, false, pending.uri);
        }
      });
      handedOff = true;
      setImportPassword('');
      updatePendingImportFile(null);
    } catch (error) {
      console.error('导入备份失败:', error);
      Toast.show({ type: 'error', text1: t("导入失败"), text2: error instanceof Error ? t(error.message) : t("未知错误") });
      setImporting(false);
      setImportPassword('');
      updatePendingImportFile(null);
    } finally {
      importSubmissionRef.current = false;
      setImportSubmitting(false);
      if (!handedOff && !retainedBackupFilesRef.current.has(pending.uri)) {
        await FileSystem.deleteAsync(pending.uri, { idempotent: true }).catch(() => undefined);
      }
      if (!mountedRef.current) await cleanupIdleRestoreResources();
    }
  };

  /** 执行增量恢复操作 */
  const performRestore = async (backupData: BackupData, archive: BackupArchive, manifest: BackupManifest, sourceUri?: string) => {
    try {
      await runExclusive(t("恢复数据"), mutation => performRestoreInternal(backupData, archive, manifest, mutation, sourceUri));
      // 公共读接口必须等独占屏障释放后再调用，否则会等待自身造成死锁。
      await unifiedStorageService.initialize();
      await loadStats();
    } catch (error) {
      // 锁获取失败与隐私前置检查也走这里，确保状态和归档资源一定释放。
      console.error('恢复数据失败:', error);
      Toast.show({ type: 'error', text1: t("恢复失败"), text2: error instanceof Error ? t(error.message) : t("未知错误") });
    } finally {
      setImporting(false);
      await releaseRestoreArchive(archive, sourceUri);
    }
  };

  const performRestoreInternal = async (
    backupData: BackupData,
    archive: BackupArchive,
    _manifest: BackupManifest,
    mutation: LocalTicketMutationContext,
    _sourceUri?: string,
  ) => {
    try {
      const currentSettings = await mutation.getSettings();
      const backupDefinitions = readBackupFieldDefinitions(backupData);
      const fieldDefinitionMerge = mergeBackupFieldDefinitions(
        currentSettings.ticketFieldDefinitions,
        backupDefinitions,
      );
      // 清洗值时优先使用合并后的类型；旧备份/本地定义作为同 ID 的兜底。
      const ticketDefinitions = [
        ...fieldDefinitionMerge.definitions,
        ...backupDefinitions,
        ...(currentSettings.ticketFieldDefinitions ?? []),
      ];

      const summary = await restoreBackupIncrementally({
        backupData,
        archive,
        mutation,
        fieldDefinitions: ticketDefinitions,
        t,
        onAnalyzing: () => Toast.show({ type: 'info', text1: t("正在分析数据..."), position: 'top' }),
        saveMergedFieldDefinitions: fieldDefinitionMerge.changed
          ? async () => {
              // 必须在首张票据写入前保存，且复用当前独占 mutation，禁止嵌套入队。
              await unifiedStorageService.updateSettingsWithinMutation({
                ticketFieldDefinitions: fieldDefinitionMerge.definitions,
              }, mutation);
            }
          : undefined,
      });

      const resultDetails = formatRestoreSummary(summary, t);
      onResult({
        success: true,
        title: t("增量恢复完成"),
        message: resultDetails || t("没有需要恢复的数据"),
        details: t("原有数据已保留，仅补充和更新了差异部分"),
      });
    } catch (error) {
      const restoreError = error instanceof BackupRestoreFailedError
        ? error
        : new BackupRestoreFailedError(error, false);
      console.error('恢复数据失败:', restoreError.originalError);
      if (restoreError.preserveRestoreSite) {
        Alert.alert(
          t("需要保留恢复现场"),
          t("自动回滚未完成。系统已保留原始恢复副本，请勿清理应用数据、卸载应用或覆盖备份，并尽快联系支持人员。"),
        );
      }
      Toast.show({
        type: 'error',
        text1: t("恢复失败"),
        text2: restoreError.originalError instanceof Error
          ? t(restoreError.originalError.message)
          : t("未知错误"),
      });
    }
  };

  return {
    importing,
    showImportPasswordModal,
    pendingImportFileName: pendingImportFile?.name,
    importPassword,
    setImportPassword,
    importSubmitting,
    restoreConfirmation,
    handleImport,
    cancelPendingImport,
    handleConfirmImportPassword,
    cancelRestoreConfirmation,
    submitRestoreConfirmation,
  };
}
