import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ScrollView,
  View,
  ActivityIndicator,
  Platform,
  Alert,
  TextInput,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import JSZip from 'jszip';
import { useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { Spacing, BorderRadius } from '@/constants/theme';
import {
  unifiedStorageService,
  LocalTicket,
  LocalCollection,
  LocalTag,
} from '@/services/local-storage';
import { localTicketService, StagedRestoreRollbackError, type LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { decryptBackupPayload, encryptBackupPayload, wrapPlainBackupPayload, isEncryptedBackupEnvelope, isPlainBackupEnvelope, MIN_BACKUP_PASSWORD_LENGTH, MAX_BACKUP_PASSWORD_LENGTH, MIN_IMPORT_BACKUP_PASSWORD_LENGTH, type EncryptedBackupEnvelope } from '@/services/backup/BackupCryptoService';
import { BackupReaderReleaseRegistry, createBackupWriter, openBackupFile, BackupStreamReader } from '@/services/backup/BackupStreamService';
import { NativeBackupFileAdapter } from '@/services/backup/NativeBackupFileAdapter';
import { downloadBackupInBrowser } from '@/services/backup/WebBackupDownload';
import { encryptFile } from '@/services/security/PrivateStorageCryptoService';
import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { normalizeTagNames } from '@/services/local-storage/tag-utils';
import {
  validateBackupExportSourceSize,
  validateBackupArchiveSize,
  validateBackupImportFileSize,
  validateBackupExportCounts,
  validateBackupExportEntrySize,
  validateBackupExportMetadataSize,
  readRestoredLegacyCloudFields,
  readRestoredLegacyImageFields,
  readRestoredLegacyTicketFields,
  MAX_BACKUP_TICKETS,
  MAX_BACKUP_IMAGES,
} from '@/services/backup/BackupRestoreValidation';
import {
  preserveWebDavUploadAfterFailure,
  shouldAttemptAutoBackup,
  uploadWebDavBackup,
  WebDavUploadStateUnknownError,
} from '@/services/backup/WebDavBackupService';
import { buildExistingTicketTimestampMap, parseSelectedBackupTicketIds, scopeBackupMetadata, selectTicketsForBackup, type BackupTimeRange } from '@/services/backup/BackupSelection';
import { createStyles } from './styles';
import { MotionModal, PressableScale } from '@/components/Motion';

const EncodingType = FileSystem.EncodingType;
const cacheDirectory = FileSystem.cacheDirectory;
const nativeBackupFileAdapter = new NativeBackupFileAdapter();

// 备份文件版本（升级版本号以支持备份范围标识）
const BACKUP_VERSION = 2;
const BACKUP_FILE_EXTENSION = '.ticketbackup';

type BackupSource = 'local';

interface BackupManifest {
  version: number;
  appName: string;
  exportedAt: string;
  ticketCount: number;
  imageCount: number;
  platform: string;
  backupSource: BackupSource;
  backupTimeRange: BackupTimeRange;
}

interface BackupData {
  tickets: LocalTicket[];
  collections: LocalCollection[];
  tags: LocalTag[];
}

type PendingWebDavUpload = {
  fileName: string;
  ticketCount: number;
  imageCount: number;
  directoryUri?: string;
  stateUnknown?: boolean;
} & ({ fileUri: string; payload?: never } | { payload: string; fileUri?: never });

interface PendingImportFile {
  uri: string;
  name?: string;
  size?: number | null;
  stream: boolean;
}

type PendingRestoreConfirmation = {
  backupData: BackupData;
  archive: JSZip | BackupStreamReader;
  manifest: BackupManifest;
  isPlain: boolean;
  sourceUri?: string;
};

const BACKUP_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BACKUP_COLLECTIONS = 10_000;
const MAX_BACKUP_TAGS = 20_000;

const yieldToUi = () => new Promise<void>(resolve => {
  setTimeout(resolve, 0);
});

/** 仅接受合法且不晚于当前时间的 ISO 时间，未来时间视为伪造。 */
function safeTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed > Date.now()) return null;
  return new Date(parsed).toISOString();
}

/**
 * 增量恢复的基准时间：只接受合法且不晚于当前时间的 updatedAt / createdAt。
 * 两者都不可信时返回 null，调用方据此跳过对已有票据的覆盖，避免伪造时间改写本地数据。
 */
function resolveBackupTimestamp(ticket: LocalTicket): number | null {
  const updated = safeTimestamp(ticket.updatedAt);
  if (updated) return Date.parse(updated);
  const created = safeTimestamp(ticket.createdAt);
  if (created) return Date.parse(created);
  return null;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getWebDavFailureDetails(
  error: unknown,
  fileName: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (error instanceof WebDavUploadStateUnknownError) {
    return t("远端备份文件: {name}。上传状态未知，请先在 WebDAV 服务端确认该文件是否已存在，再决定是否重试，避免重复上传。本地副本已保留，请重启应用后再操作。", { name: fileName });
  }
  return t("远端备份文件: {name}。可稍后重试上传。", { name: fileName });
}

function getExpectedImagePath(ticket: LocalTicket, imageIndex: number): string {
  return `images/local/${ticket.id}/${imageIndex}.jpg`;
}

function validateBackup(manifest: unknown, data: unknown): asserts manifest is BackupManifest & { version: number } & Record<string, unknown> {
  if (!manifest || typeof manifest !== 'object' || !data || typeof data !== 'object') {
    throw new Error('备份文件内容无效');
  }

  const typedManifest = manifest as Record<string, unknown>;
  const typedData = data as Partial<BackupData>;
  if (typedManifest.version !== BACKUP_VERSION || typedManifest.backupSource !== 'local') {
    throw new Error('备份版本或来源不受支持');
  }
  if (!Array.isArray(typedData.tickets) || !Array.isArray(typedData.collections) || !Array.isArray(typedData.tags)) {
    throw new Error('备份数据结构无效');
  }
  if (
    typedData.tickets.length > MAX_BACKUP_TICKETS ||
    typedData.collections.length > MAX_BACKUP_COLLECTIONS ||
    typedData.tags.length > MAX_BACKUP_TAGS ||
    !Number.isInteger(typedManifest.imageCount) || Number(typedManifest.imageCount) > MAX_BACKUP_IMAGES
  ) {
    throw new Error('备份文件超出容量限制');
  }
  if (typedData.tickets.length !== typedManifest.ticketCount) {
    throw new Error('备份票据数量与清单不一致');
  }
  if (typedData.tickets.some(ticket => !ticket || !BACKUP_ID_PATTERN.test(ticket.id) || typeof ticket.title !== 'string' || ticket.title.length > 500 || !Array.isArray(ticket.images) || !Array.isArray(ticket.tags))) {
    throw new Error('备份包含无效票据');
  }
  const ticketIds = new Set<string>();
  for (const ticket of typedData.tickets) {
    if (ticketIds.has(ticket.id)) throw new Error('备份包含重复票据');
    ticketIds.add(ticket.id);
    if (ticket.tags.some(tag => typeof tag !== 'string' || tag.length > 200)) {
      throw new Error('备份包含无效标签');
    }
  }
  if (typedData.collections.some(collection => !collection || typeof collection.name !== 'string' || !collection.name.trim() || collection.name.length > 200)) {
    throw new Error('备份包含无效合集');
  }
  if (typedData.tags.some(tag => !tag || typeof tag.name !== 'string' || !tag.name.trim() || tag.name.length > 200)) {
    throw new Error('备份包含无效标签');
  }
  const imageCount = typedData.tickets.reduce((total, ticket) => total + ticket.images.length, 0);
  if (imageCount !== typedManifest.imageCount) {
    throw new Error('备份图片数量与清单不一致');
  }
}

function expectedBackupPaths(data: BackupData): Set<string> {
  const expectedPaths = new Set(['manifest.json', 'data.json']);
  for (const ticket of data.tickets) {
    ticket.images.forEach((_, imageIndex) => expectedPaths.add(getExpectedImagePath(ticket, imageIndex)));
  }
  return expectedPaths;
}

function validateBackupArchive(zip: JSZip, data: BackupData): void {
  const expectedPaths = expectedBackupPaths(data);
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (!expectedPaths.has(path) || path.includes('..') || path.startsWith('/')) {
      throw new Error('备份包含未声明的文件');
    }
  }
  validateBackupArchiveSize(zip.files);
  for (const path of expectedPaths) {
    if (!zip.file(path)) throw new Error('备份缺少声明的图片文件');
  }
}

function validateStreamArchive(archive: BackupStreamReader, data: BackupData): void {
  const expectedPaths = expectedBackupPaths(data);
  const actualPaths = archive.listEntryNames();
  if (actualPaths.length !== expectedPaths.size || actualPaths.some(path => !expectedPaths.has(path))) {
    throw new Error('备份包含未声明的文件');
  }
  for (const path of expectedPaths) {
    if (!actualPaths.includes(path)) throw new Error('备份缺少声明的图片文件');
  }
}

export default function BackupScreen() {
  const { t } = useI18n();
  const TIME_RANGE_OPTIONS: { key: BackupTimeRange; name: string; days: number }[] = [
    { key: 'all', name: t("全部"), days: 0 },
    { key: 'week', name: t("最近1周"), days: 7 },
    { key: 'month', name: t("最近1个月"), days: 30 },
    { key: 'quarter', name: t("最近3个月"), days: 90 },
    { key: 'halfyear', name: t("最近半年"), days: 180 },
  ];
  const { theme, isDark } = useTheme();
  const { runExclusive, updateOperationProgress } = useAppOperation();
  const { ticketIds: ticketIdsParam } = useSafeSearchParams<{ ticketIds?: string | string[] }>();
  const selectedTicketIds = useMemo(() => parseSelectedBackupTicketIds(ticketIdsParam), [ticketIdsParam]);
  const invalidTicketSelection = Boolean(ticketIdsParam) && selectedTicketIds === null;
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [backupPassword, setBackupPassword] = useState('');
  const autoBackupPromptedRef = useRef(false);

  // 统计数据
  const [stats, setStats] = useState({
    ticketCount: 0,
    imageCount: 0,
  });

  // 备份范围选择弹窗
  const [showScopeModal, setShowScopeModal] = useState(false);
  const selectedSource: BackupSource = 'local';
  const [selectedTimeRange, setSelectedTimeRange] = useState<BackupTimeRange>(
    selectedTicketIds ? 'selected' : 'all',
  );
  const [showImportPasswordModal, setShowImportPasswordModal] = useState(false);
  const [pendingImportFile, setPendingImportFile] = useState<PendingImportFile | null>(null);
  const [importPassword, setImportPassword] = useState('');
  const [importSubmitting, setImportSubmitting] = useState(false);
  const [restoreConfirmation, setRestoreConfirmation] = useState<PendingRestoreConfirmation | null>(null);
  const [pendingWebDavUpload, setPendingWebDavUpload] = useState<PendingWebDavUpload | null>(null);
  const pendingImportFileRef = useRef<PendingImportFile | null>(null);
  const restoreConfirmationRef = useRef<PendingRestoreConfirmation | null>(null);
  const mountedRef = useRef(true);

  // 备份进度
  const [progress, setProgress] = useState({ current: 0, total: 0, stage: '' });

  // 独占遮罩会盖住本页，把阶段与进度同步过去，用户才能看到备份进行到哪一步。
  useEffect(() => {
    if (!exporting) {
      updateOperationProgress(null);
      return;
    }
    updateOperationProgress(progress);
  }, [exporting, progress, updateOperationProgress]);

  // 备份结果弹窗
  const [showResult, setShowResult] = useState(false);
  const [resultData, setResultData] = useState<{
    success: boolean;
    title: string;
    message: string;
    details?: string;
  } | null>(null);
  const pendingWebDavUploadRef = useRef<PendingWebDavUpload | null>(null);
  const activeWebDavUploadRef = useRef<Promise<void> | null>(null);
  const webDavUploadSubmissionRef = useRef(false);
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
  const updatePendingWebDavUpload = useCallback((upload: PendingWebDavUpload | null) => {
    pendingWebDavUploadRef.current = upload;
    setPendingWebDavUpload(upload);
  }, []);
  const discardPendingWebDavUpload = useCallback(async () => {
    const activeUpload = activeWebDavUploadRef.current;
    if (activeUpload) await activeUpload.catch(() => undefined);
    const pending = pendingWebDavUploadRef.current;
    pendingWebDavUploadRef.current = null;
    setPendingWebDavUpload(null);
    const cleanupPath = pending?.directoryUri ?? pending?.fileUri;
    if (cleanupPath && !pending?.stateUnknown) {
      await FileSystem.deleteAsync(cleanupPath, { idempotent: true }).catch(error => {
        console.error('[Backup] 清理待上传备份失败:', error);
      });
    } else if (cleanupPath) {
      retainedBackupFilesRef.current.add(cleanupPath);
    }
  }, []);
  const closeResultModal = useCallback(() => {
    void discardPendingWebDavUpload();
    setShowResult(false);
  }, [discardPendingWebDavUpload]);

  // 加载统计数据
  const loadStats = useCallback(async () => {
    try {
      setLoading(true);

      // 获取本地统计
      const storageStats = await unifiedStorageService.getStorageStats();
      const localTicketCount = storageStats.ticketCount;
      const localImageCount = storageStats.totalImages;

      setStats({
        ticketCount: localTicketCount,
        imageCount: localImageCount,
      });
    } catch (error) {
      console.error('加载统计数据失败:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadStats();
      void (async () => {
        if (autoBackupPromptedRef.current) return;
        const settings = await unifiedStorageService.getSettings();
        if (settings.webdav && shouldAttemptAutoBackup(settings.webdav)) {
          autoBackupPromptedRef.current = true;
          Alert.alert(
            t("WebDAV 备份待执行"),
            settings.webdav.uploadAfterLocalBackup
              ? t("已达到设置的备份间隔。完成本地备份后，应用会自动上传同一份加密备份到 WebDAV。")
              : t("已达到设置的备份间隔。完成本地备份后，您可以在结果弹窗中选择是否上传到 WebDAV。"),
          );
        }
      })().catch(() => undefined);
    }, [loadStats, t])
  );

  /**
   * 处理备份按钮点击 - 显示范围选择弹窗
   */
  const handleExportPress = () => {
    if (exporting) return;

    const totalTickets = stats.ticketCount;
    if (totalTickets === 0) {
      Toast.show({ type: 'info', text1: t("暂无数据"), text2: t("没有票据可以备份") });
      return;
    }

    setShowScopeModal(true);
  };

  const updateWebDavSyncStatus = useCallback(async (
    mutation: LocalTicketMutationContext,
    lastError?: string,
    lastSuccessAt?: string,
    lastAttemptAt: string = new Date().toISOString(),
  ) => {
    const settings = await mutation.getSettings();
    if (!settings.webdav) return;
    await unifiedStorageService.updateSettingsWithinMutation({
      webdav: {
        ...settings.webdav,
        lastAttemptAt,
        lastSuccessAt,
        lastError,
      },
    }, mutation);
  }, []);

  const uploadBackupToWebDav = useCallback(async (
    upload: PendingWebDavUpload,
    exclusiveMutation?: LocalTicketMutationContext,
  ) => {
    const performUpload = async (mutation: LocalTicketMutationContext) => {
      const settings = exclusiveMutation
        ? await exclusiveMutation.getSettings()
        : await unifiedStorageService.getSettings();
      const webdav = settings.webdav;
      if (!webdav?.enabled) {
        throw new Error(t("请先在设置中启用并配置 WebDAV 备份"));
      }
      const attemptAt = new Date().toISOString();
      try {
        setProgress({ current: 0, total: 0, stage: t("上传加密备份...") });
        await yieldToUi();
        await uploadWebDavBackup(webdav, upload.fileUri !== undefined
          ? { fileName: upload.fileName, fileUri: upload.fileUri }
          : { fileName: upload.fileName, payload: upload.payload });
      } catch (error) {
        const message = error instanceof Error ? t(error.message) : t("上传失败，请检查连接与 WebDAV 配置");
        await updateWebDavSyncStatus(mutation, message, webdav.lastSuccessAt, attemptAt).catch(statusError => {
          console.error('[Backup] 保存 WebDAV 失败状态失败:', statusError);
        });
        if (error instanceof WebDavUploadStateUnknownError) throw error;
        throw new Error(message);
      }

      // 远端已经确认成功；本地清理和状态保存失败不能把它误报成可重试的上传失败。
      if (upload.fileUri) {
        await FileSystem.deleteAsync(upload.fileUri, { idempotent: true }).catch(error => {
          console.error('[Backup] 清理已上传备份失败:', error);
        });
      }
      if (upload.directoryUri) {
        await FileSystem.deleteAsync(upload.directoryUri, { idempotent: true }).catch(error => {
          console.error('[Backup] 清理已上传备份目录失败:', error);
        });
      }
      await updateWebDavSyncStatus(mutation, undefined, new Date().toISOString(), attemptAt).catch(error => {
        console.error('[Backup] 保存 WebDAV 成功状态失败:', error);
      });
    };

    const operation = exclusiveMutation
      ? performUpload(exclusiveMutation)
      : runExclusive(t("上传备份"), performUpload);
    activeWebDavUploadRef.current = operation;
    try {
      await operation;
    } finally {
      if (activeWebDavUploadRef.current === operation) activeWebDavUploadRef.current = null;
    }
  }, [runExclusive, t, updateWebDavSyncStatus]);

  /**
   * 根据选择的范围执行备份
   */
  const handleExportWithScope = async (
    _source: BackupSource,
    timeRange: BackupTimeRange,
  ) => {
    setShowScopeModal(false);

    if (exporting) return;
    if (invalidTicketSelection) {
      Toast.show({ type: 'error', text1: t("所选票据无效"), text2: t("请返回首页重新选择") });
      return;
    }
    if (backupPassword.length > 0 && (backupPassword.length < MIN_BACKUP_PASSWORD_LENGTH || backupPassword.length > MAX_BACKUP_PASSWORD_LENGTH)) {
      Toast.show({ type: 'error', text1: t("备份密码长度无效"), text2: t("备份密码需为 {min} 至 {max} 个字符，留空则不加密", { min: MIN_BACKUP_PASSWORD_LENGTH, max: MAX_BACKUP_PASSWORD_LENGTH }) });
      return;
    }

    setExporting(true);
    setProgress({ current: 0, total: 0, stage: t("准备数据...") });

    try {
      await runExclusive(t("备份数据"), async mutation => {
      // 待上传副本清理也必须处于全局独占遮罩内，避免锁前其他页面继续写入。
      await discardPendingWebDavUpload();
      const settings = await mutation.getSettings();
      const webdav = settings.webdav;
      const shouldAutoUpload = Boolean(webdav?.enabled && webdav.uploadAfterLocalBackup);
      // 1. 获取数据
      const { tickets, collections, tags } = await gatherBackupData(timeRange, mutation);

      const totalTickets = tickets.length;
      const totalImages = tickets.reduce((sum, t) => sum + t.images.length, 0);
      validateBackupExportCounts(totalTickets, totalImages);
      if (tickets.some(ticket => ticket.isPrivate) && (backupPassword.length < MIN_BACKUP_PASSWORD_LENGTH || backupPassword.length > MAX_BACKUP_PASSWORD_LENGTH)) {
        Toast.show({
          type: 'error',
          text1: t("私密票据必须加密备份"),
          text2: t("请设置 {min} 至 {max} 个字符的备份密码", { min: MIN_BACKUP_PASSWORD_LENGTH, max: MAX_BACKUP_PASSWORD_LENGTH }),
        });
        setExporting(false);
        return;
      }

      if (totalTickets === 0) {
        Toast.show({ type: 'info', text1: t("暂无数据"), text2: t("所选范围内没有票据") });
        setExporting(false);
        return;
      }

      setProgress({ current: 0, total: totalImages, stage: t("打包票据数据...") });

      // 原生端使用随机访问文件：图片按 256 KiB 复制，ZIP 与密文都不经过整包 Base64/React state。
      let processedImages = 0;
      let sourceImageBytes = 0;
      if (Platform.OS !== 'web') {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fileName = `ticket-backup-${timestamp}${BACKUP_FILE_EXTENSION}`;
        const tempDirectory = `${cacheDirectory}ticketkeeper-${Crypto.randomUUID()}/`;
        const tempPath = `${tempDirectory}${fileName}`;
        await FileSystem.makeDirectoryAsync(tempDirectory, { intermediates: true });
        let writer: Awaited<ReturnType<typeof createBackupWriter>> | undefined;
        let archiveVerified = false;
        try {
          const manifest: BackupManifest = {
            version: BACKUP_VERSION,
            appName: t("票夹管家"),
            exportedAt: new Date().toISOString(),
            ticketCount: totalTickets,
            imageCount: totalImages,
            platform: Platform.OS,
            backupSource: 'local',
            backupTimeRange: timeRange,
          };
          const backupData: BackupData = {
            tickets: tickets.map(ticket => ({ ...ticket, localPath: undefined })),
            collections,
            tags,
          };
          const manifestJson = JSON.stringify(manifest, null, 2);
          const backupDataJson = JSON.stringify(backupData, null, 2);
          validateBackupExportMetadataSize(backupDataJson);
          validateBackup(manifest, backupData);
          writer = await createBackupWriter(nativeBackupFileAdapter, tempPath, backupPassword || undefined, {
            onProgress: item => {
              const percent = item.totalBytes ? Math.round(item.completedBytes / item.totalBytes * 100) : 0;
              const stage = item.phase === 'verifying' ? t("校验备份完整性 {percent}%", { percent: percent })
                : item.phase === 'writing' && item.entryName?.startsWith('images/') ? t("打包图片 {percent}%", { percent: percent })
                  : item.phase === 'writing' ? t("生成备份文件 {percent}%", { percent: percent }) : t("正在加密备份...");
              setProgress({ current: 0, total: 0, stage });
            },
          });
          await writer.addText('manifest.json', manifestJson);
          await writer.addText('data.json', backupDataJson);
          for (const ticket of tickets) {
            for (let index = 0; index < ticket.images.length; index++) {
              const image = ticket.images[index];
              setProgress({ current: processedImages + 1, total: totalImages, stage: t("读取图片 {current}/{total}", { current: processedImages + 1, total: totalImages }) });
              await yieldToUi();
              const imageUri = await withTimeout(localTicketService.resolveTicketImageUri(ticket.id, image.localPath), 30000, t("读取图片路径超时 {id}/{path}", { id: ticket.id, path: image.localPath }));
              const info = await withTimeout(FileSystem.getInfoAsync(imageUri), 30000, t("检查图片信息超时 {id}/{path}", { id: ticket.id, path: image.localPath }));
              if (!info.exists || typeof info.size !== 'number') throw new Error(t("备份图片不存在或大小未知"));
              sourceImageBytes += info.size;
              validateBackupExportSourceSize(sourceImageBytes);
              validateBackupExportEntrySize(info.size);
              await writer.addFileFromPath(getExpectedImagePath(ticket, index), imageUri, info.size);
              processedImages++;
              await yieldToUi();
            }
          }
          await writer.closeAndVerify();
          archiveVerified = true;
          writer = undefined;
          const outputInfo = await FileSystem.getInfoAsync(tempPath);
          if (!outputInfo.exists) throw new Error(t("备份文件写入失败"));
          validateBackupImportFileSize(outputInfo.size);
          if (!(await Sharing.isAvailableAsync())) throw new Error(t("分享功能不可用"));
          setProgress({ current: 0, total: 0, stage: t("准备本地备份文件...") });
          await Sharing.shareAsync(tempPath, { mimeType: 'application/octet-stream', dialogTitle: t("保存备份文件"), UTI: 'public.data' });
          const upload = { fileName, fileUri: tempPath, directoryUri: tempDirectory, ticketCount: totalTickets, imageCount: processedImages } satisfies PendingWebDavUpload;
          if (shouldAutoUpload) {
            try {
              await uploadBackupToWebDav(upload, mutation);
              setResultData({ success: true, title: t("备份并上传成功"), message: t("已备份 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: t("本地文件和 WebDAV 远端文件均已生成：{name}", { name: fileName }) });
            } catch (error) {
              updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(upload, error));
              setResultData({ success: true, title: t("本地备份成功"), message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: t("{message}。{details}", { message: error instanceof Error ? t(error.message) : t("WebDAV 上传失败"), details: getWebDavFailureDetails(error, upload.fileName, t) }) });
            }
          } else {
            if (webdav?.enabled) {
              updatePendingWebDavUpload(upload);
            } else {
              await FileSystem.deleteAsync(tempDirectory, { idempotent: true }).catch(error => {
                console.error('[Backup] 清理本地备份缓存失败:', error);
              });
            }
            setResultData({ success: true, title: t("备份成功"), message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: webdav?.enabled ? t("备份文件: {name}。如需远端冗余保存，可继续上传到 WebDAV。", { name: fileName }) : t("备份文件: {name}", { name: fileName }) });
          }
          setShowResult(true);
          return;
        } catch (error) {
          const verified = archiveVerified || writer?.isVerified === true;
          await writer?.close().catch(() => undefined);
          if (verified) {
            console.error('[Backup] 备份已校验，后续保存或分享失败，保留缓存文件:', tempPath, error);
            throw new Error(t("备份文件已通过完整性校验，但保存或分享未完成；已保留缓存副本，请重试导出"));
          }
          await FileSystem.deleteAsync(tempDirectory, { idempotent: true }).catch(() => undefined);
          throw error;
        }
      }

      // 2. 创建 Zip 文件（Web 端保留浏览器下载路径）
      const zip = new JSZip();

      // 3. 添加 manifest
      const manifest: BackupManifest = {
        version: BACKUP_VERSION,
        appName: t("票夹管家"),
        exportedAt: new Date().toISOString(),
        ticketCount: totalTickets,
        imageCount: totalImages,
        platform: Platform.OS,
        backupSource: 'local',
        backupTimeRange: timeRange,
      };
      zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });

      // 4. 添加票据数据
      const backupData: BackupData = {
        tickets: tickets.map(t => ({
          ...t,
          localPath: undefined,
        })),
        collections,
        tags,
      };
      const backupDataJson = JSON.stringify(backupData, null, 2);
      validateBackupExportMetadataSize(backupDataJson);
      zip.file('data.json', backupDataJson, { compression: 'DEFLATE' });

      // 5. 添加本地图片
      const imagesFolder = zip.folder('images');

      // 本地票据图片
      for (const ticket of tickets) {
        if (ticket.images.length === 0) continue;

        const ticketFolder = imagesFolder?.folder(`local/${ticket.id}`);
        for (let i = 0; i < ticket.images.length; i++) {
          const image = ticket.images[i];
          try {
            setProgress({
              current: processedImages + 1,
              total: totalImages,
              stage: t("读取图片 {current}/{total}", { current: processedImages + 1, total: totalImages })
            });
            await yieldToUi();

            const imageUri = await withTimeout(
              localTicketService.resolveTicketImageUri(ticket.id, image.localPath),
              30000,
              t("读取图片路径超时 {id}/{path}", { id: ticket.id, path: image.localPath }),
            );

            setProgress({
              current: processedImages + 1,
              total: totalImages,
              stage: t("检查图片 {current}/{total}", { current: processedImages + 1, total: totalImages })
            });
            await yieldToUi();

            const imageInfo = await withTimeout(
              FileSystem.getInfoAsync(imageUri),
              30000,
              t("检查图片信息超时 {id}/{path}", { id: ticket.id, path: image.localPath }),
            );
            if (!imageInfo.exists || typeof imageInfo.size !== 'number') {
              throw new Error(t("备份图片不存在或大小未知"));
            }
            sourceImageBytes += imageInfo.size;
            validateBackupExportSourceSize(sourceImageBytes);
            validateBackupExportEntrySize(imageInfo.size);
            setProgress({
              current: processedImages + 1,
              total: totalImages,
              stage: t("打包图片 {current}/{total}", { current: processedImages + 1, total: totalImages })
            });
            await yieldToUi();

            const base64 = await withTimeout(
              FileSystem.readAsStringAsync(imageUri, {
                encoding: EncodingType.Base64,
              }),
              60000,
              t("读取图片内容超时 {id}/{path}", { id: ticket.id, path: image.localPath }),
            );
            ticketFolder?.file(`${i}.jpg`, base64, { base64: true, compression: 'STORE' });
            processedImages++;
            await yieldToUi();
          } catch (error) {
            throw new Error(error instanceof Error ? t(error.message) : t("无法读取备份图片 {id}/{path}", { id: ticket.id, path: image.localPath }));
          }
        }
      }

      setProgress({ current: 0, total: totalImages, stage: t("生成备份文件...") });
      await yieldToUi();

      // 7. 生成 zip 文件 — JPEG 图片已用 STORE 逐文件标记，这里整体默认 KEEP_STORE 跳过无意义的 DEFLATE 重压缩。
      const zipContent = await zip.generateAsync({
        type: 'base64',
        compression: 'STORE',
      }, metadata => {
        const percent = Math.max(0, Math.min(100, Math.round(metadata.percent || 0)));
        setProgress({
          current: Math.min(totalImages, Math.round((percent / 100) * totalImages)),
          total: totalImages,
          stage: t("生成备份文件 {percent}%", { percent: percent }),
        });
      });

      // 导出后立即用导入侧的同一组规则做 round-trip 校验，并检查 ZIP CRC。
      setProgress({ current: 0, total: 0, stage: t("校验备份完整性...") });
      await yieldToUi();
      const verificationZip = await JSZip.loadAsync(zipContent, { base64: true, checkCRC32: true });
      validateBackupArchiveSize(verificationZip.files);
      const verificationManifest = JSON.parse(await verificationZip.file('manifest.json')!.async('string'));
      const verificationData = JSON.parse(await verificationZip.file('data.json')!.async('string'));
      validateBackup(verificationManifest, verificationData);
      validateBackupArchive(verificationZip, verificationData);

       // 8. 加密整个备份包： ChaCha20-Poly1305 + 异步 PBKDF2-SHA-256（210000 次）。
       setProgress({ current: 0, total: 0, stage: backupPassword.length > 0 ? t("正在加密备份...") : t("正在生成备份文件...") });
       await yieldToUi();
       const envelopePayload = backupPassword.length > 0
         ? JSON.stringify(await encryptBackupPayload(zipContent, backupPassword))
         : JSON.stringify(wrapPlainBackupPayload(zipContent));
       validateBackupImportFileSize(new TextEncoder().encode(envelopePayload).byteLength);

       // 9. 生成版本化文件名，并按用户确认的目标保存或上传。
       const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
       const fileName = `ticket-backup-${timestamp}${BACKUP_FILE_EXTENSION}`;

       // 10. Web 端通过浏览器 Blob 下载，不能使用 legacy FileSystem 或 file:// 分享。
       setProgress({ current: 0, total: 0, stage: t("准备本地备份文件...") });
       await yieldToUi();
       downloadBackupInBrowser(fileName, envelopePayload);

       const upload = {
         fileName,
         payload: envelopePayload,
         ticketCount: totalTickets,
         imageCount: processedImages,
       } satisfies PendingWebDavUpload;

       if (shouldAutoUpload) {
         try {
           await uploadBackupToWebDav(upload, mutation);
           setResultData({
             success: true,
             title: t("备份并上传成功"),
             message: t("已备份 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
             details: t("本地文件和 WebDAV 远端文件均已生成：{name}", { name: fileName }),
           });
         } catch (error) {
           updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(upload, error));
           setResultData({
             success: true,
             title: t("本地备份成功"),
             message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
             details: t("{message}。{details}", { message: error instanceof Error ? t(error.message) : t("WebDAV 上传失败"), details: getWebDavFailureDetails(error, upload.fileName, t) }),
           });
         }
       } else {
         if (webdav?.enabled) updatePendingWebDavUpload(upload);
         setResultData({
           success: true,
           title: t("备份成功"),
           message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
           details: webdav?.enabled
             ? t("备份文件: {name}。如需远端冗余保存，可继续上传到 WebDAV。", { name: fileName })
             : t("备份文件: {name}", { name: fileName }),
         });
       }
       setShowResult(true);
      });
    } catch (error) {
      console.error('导出备份失败:', error);
      Toast.show({
        type: 'error',
        text1: t("备份失败"),
        text2: error instanceof Error ? t(error.message) : t("未知错误")
      });
    } finally {
      setBackupPassword('');
      setExporting(false);
      setProgress({ current: 0, total: 0, stage: '' });
      await localTicketService.clearPrivateImageCache();
    }
  };

  /**
   * 根据范围收集备份数据
   */
  const gatherBackupData = async (timeRange: BackupTimeRange, mutation: LocalTicketMutationContext): Promise<{
    tickets: LocalTicket[];
    collections: LocalCollection[];
    tags: LocalTag[];
  }> => {
    const tickets: LocalTicket[] = [];

    // 获取合集和标签
    const collections = await mutation.getCollections();
    const tags = await mutation.getTags();

    // 计算时间范围过滤的开始时间
    const getStartTime = (range: BackupTimeRange): Date | null => {
      const now = new Date();
      switch (range) {
        case 'week':
          return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        case 'month':
          return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        case 'quarter':
          return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        case 'halfyear':
          return new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
        default:
          return null;
      }
    };

    const startTime = getStartTime(timeRange);

    // 过滤票据的时间范围
    const filterByTime = <T extends { createdAt: string }>(items: T[]): T[] => {
      if (!startTime) return items;
      return items.filter(item => new Date(item.createdAt) >= startTime);
    };

    const index = await mutation.getTicketIndex();
    const privacyUnlocked = isPrivacySessionUnlocked();
    // 全量/时间范围备份包含私密票时必须解锁；选定 ID 备份只检查选中的票据。
    if (!privacyUnlocked && timeRange !== 'selected' && index.tickets.some(item => item.isPrivate)) {
      throw new Error(t("本地包含私密票据，请先在隐私箱解锁后再备份"));
    }
    const allItems = privacyUnlocked ? await mutation.getTickets() : index.tickets;
    let scopedItems: typeof allItems;
    if (timeRange === 'selected') {
      scopedItems = selectTicketsForBackup(allItems, selectedTicketIds);
    } else {
      scopedItems = filterByTime(allItems);
    }

    for (const item of scopedItems) {
      const ticket = await mutation.getTicket(item.id);
      if (!ticket) throw new Error(t("无法读取待备份票据: {id}", { id: item.id }));
      tickets.push(ticket);
    }

    // 只打包所选票据实际引用的元数据，避免范围外私密票据的合集/标签名称进入明文备份。
    const { collections: scopedCollections, tags: scopedTags } = scopeBackupMetadata(tickets, collections, tags);

    return { tickets, collections: scopedCollections, tags: scopedTags };
  };

  const handleUploadPendingWebDav = async () => {
    if (!pendingWebDavUpload || pendingWebDavUpload.stateUnknown || exporting || webDavUploadSubmissionRef.current) return;
    webDavUploadSubmissionRef.current = true;
    setShowResult(false);
    setExporting(true);
    try {
      await uploadBackupToWebDav(pendingWebDavUpload);
      updatePendingWebDavUpload(null);
      setResultData({
        success: true,
        title: t("WebDAV 上传成功"),
        message: t("已上传 {count} 张票据，{total} 张图片", { count: pendingWebDavUpload.ticketCount, total: pendingWebDavUpload.imageCount }),
        details: t("远端备份文件: {name}", { name: pendingWebDavUpload.fileName }),
      });
      setShowResult(true);
    } catch (error) {
      if (error instanceof WebDavUploadStateUnknownError) {
        updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(pendingWebDavUpload, error));
      }
      const message = error instanceof Error ? t(error.message) : t("未知错误");
      setResultData({
        success: false,
        title: t("WebDAV 上传失败"),
        message,
        details: getWebDavFailureDetails(error, pendingWebDavUpload.fileName, t),
      });
      Toast.show({
        type: 'error',
        text1: t("WebDAV 上传失败"),
        text2: message,
      });
      setShowResult(true);
    } finally {
      webDavUploadSubmissionRef.current = false;
      setExporting(false);
      setProgress({ current: 0, total: 0, stage: '' });
    }
  };

  const deleteBackupCacheFile = useCallback(async (sourceUri: string) => {
    retainedBackupFilesRef.current.delete(sourceUri);
    await FileSystem.deleteAsync(sourceUri, { idempotent: true }).catch(error => {
      console.error('[Backup] 清理备份缓存失败:', error);
    });
  }, []);

  const releaseRestoreArchive = useCallback(async (archive: JSZip | BackupStreamReader, sourceUri?: string): Promise<boolean> => {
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
      const cleanup = async () => {
        const pendingUpload = pendingWebDavUploadRef.current;
        const uploadPath = pendingUpload?.directoryUri ?? pendingUpload?.fileUri;
        if (uploadPath && !pendingUpload?.stateUnknown) {
          await FileSystem.deleteAsync(uploadPath, { idempotent: true }).catch(error => {
            console.error('[Backup] 卸载时清理待上传备份失败:', error);
          });
        }
        await cleanupIdleRestoreResources();
      };
      const activeUpload = activeWebDavUploadRef.current;
      // 原生上传可能仍在读取文件；必须等任务结算后才能清理，避免制造状态未知。
      if (activeUpload) void activeUpload.catch(() => undefined).finally(cleanup);
      else void cleanup();
    };
  }, [cleanupIdleRestoreResources]);

  const confirmRestore = (
    backupData: BackupData,
    archive: JSZip | BackupStreamReader,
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

  /**
   * 导入备份
   */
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

  /**
   * 执行增量恢复操作
   */
  const performRestore = async (backupData: BackupData, archive: JSZip | BackupStreamReader, manifest: BackupManifest, sourceUri?: string) => {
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
    archive: JSZip | BackupStreamReader,
    manifest: BackupManifest,
    mutation: LocalTicketMutationContext,
    sourceUri?: string,
  ) => {
    if (backupData.tickets.some(ticket => ticket.isPrivate) && !isPrivacySessionUnlocked()) {
      throw new Error(t("恢复私密票据前请先解锁隐私箱"));
    }
    let published = false;
    let stagingRoot: string | null = null;

    try {
      Toast.show({ type: 'info', text1: t("正在分析数据..."), position: 'top' });
      stagingRoot = await mutation.beginStagedRestore();

      // 统计恢复结果
      let addedTickets = 0;
      let updatedTickets = 0;
      let skippedTickets = 0;
      let addedImages = 0;
      let addedCollections = 0;
      let addedTags = 0;
      const stagedTicketIds: string[] = [];

      // 1. 获取现有票据的更新时间映射
      const existingIndex = await mutation.getTicketIndex();
      const existingTicketMap = await buildExistingTicketTimestampMap(
        existingIndex,
        backupData.tickets.map(ticket => ticket.id),
        id => mutation.getTicket(id),
      );

      // 2. 获取现有合集和标签
      const existingCollections = await mutation.getCollections();
      const existingCollectionsByName = new Map(existingCollections.map(c => [c.name, c]));
      const collectionIdMap = new Map<string, string>();

      try {
        // 3. 增量恢复合集
        for (const collection of backupData.collections) {
          const existingCollection = existingCollectionsByName.get(collection.name);
          if (existingCollection) {
            collectionIdMap.set(collection.id, existingCollection.id);
          } else {
            const createdCollection = await mutation.createCollection(
              collection.name,
              readRestoredLegacyCloudFields(collection),
              stagingRoot,
              Crypto.randomUUID(),
            );
            existingCollectionsByName.set(createdCollection.name, { ...createdCollection, ticketCount: 0 });
            collectionIdMap.set(collection.id, createdCollection.id);
            addedCollections++;
          }
        }

        // 4. 先增量恢复标签，确保票据元数据迁移时能复用本地稳定标签 ID。
        for (const tag of backupData.tags) {
          const { created } = await mutation.ensureTagForRestore(
            tag.name,
            readRestoredLegacyCloudFields(tag),
            stagingRoot,
            Crypto.randomUUID(),
          );
          if (created) {
            addedTags++;
          }
        }

        // 5. 增量恢复票据，解压到暂存目录，验证完成后再统一发布
        for (const ticket of backupData.tickets) {
          const backupUpdatedAt = resolveBackupTimestamp(ticket);
          const existing = existingTicketMap.get(ticket.id);
          const ticketDirectory = `${localTicketService.getBaseDir()}/tickets/${ticket.id}`;
          const ticketDirectoryInfo = await FileSystem.getInfoAsync(ticketDirectory);

          const restoredTicket = ticket.collectionId
            ? {
                ...ticket,
                collectionId: collectionIdMap.get(ticket.collectionId),
                collectionName: existingCollectionsByName.get(backupData.collections.find(c => c.id === ticket.collectionId)?.name || '')?.name,
              }
            : ticket;
          if (ticket.collectionId && !restoredTicket.collectionId) {
            throw new Error(t("备份票据合集引用无效: {id}", { id: ticket.id }));
          }

          if (!existing) {
            if (ticketDirectoryInfo.exists) throw new Error(t("本地票据目录冲突: {id}", { id: ticket.id }));
            await restoreTicket(restoredTicket, archive, stagingRoot, mutation);
            stagedTicketIds.push(ticket.id);
            addedTickets++;
            addedImages += ticket.images.length;
          } else {
            const existingUpdatedAt = new Date(existing.updatedAt).getTime();
            if (backupUpdatedAt !== null && backupUpdatedAt > existingUpdatedAt) {
              if (!ticketDirectoryInfo.exists) throw new Error(t("本地票据目录缺失: {id}", { id: ticket.id }));
              await restoreTicket(restoredTicket, archive, stagingRoot, mutation);
              stagedTicketIds.push(ticket.id);
              updatedTickets++;
              addedImages += ticket.images.length;
            } else {
              skippedTickets++;
            }
          }
        }

        // 7. 发布暂存的票据
        await mutation.publishStagedRestores(stagingRoot, stagedTicketIds);
        published = true;
        try {
          await FileSystem.deleteAsync(stagingRoot, { idempotent: true });
        } catch (cleanupError) {
          console.error('[Backup] 恢复已完成，但暂存目录清理失败:', cleanupError);
        }
      } catch (error) {
        // 暂存目录、恢复日志和新建元数据统一由外层回滚；发布回滚失败时必须保留现场。
        if (error instanceof StagedRestoreRollbackError) {
          console.error('[Backup] 保留恢复现场:', error.stagingRoot, error.rollbackErrors);
        }
        throw error;
      }

      // 9. 显示结果
      const resultDetails = [];
      if (addedTickets > 0) resultDetails.push(t("新增 {count} 张票据", { count: addedTickets }));
      if (updatedTickets > 0) resultDetails.push(t("更新 {count} 张票据", { count: updatedTickets }));
      if (skippedTickets > 0) resultDetails.push(t("跳过 {count} 张票据", { count: skippedTickets }));
      if (addedCollections > 0) resultDetails.push(t("新增 {count} 个合集", { count: addedCollections }));
      if (addedTags > 0) resultDetails.push(t("新增 {count} 个标签", { count: addedTags }));
      if (addedImages > 0) resultDetails.push(t("{count} 张图片", { count: addedImages }));

      setResultData({
        success: true,
        title: t("增量恢复完成"),
        message: resultDetails.length > 0 ? resultDetails.join('，') : t("没有需要恢复的数据"),
        details: t("原有数据已保留，仅补充和更新了差异部分"),
      });
      setShowResult(true);
    } catch (error) {
      let preserveRestoreSite = error instanceof StagedRestoreRollbackError;
      if (!published && !preserveRestoreSite && stagingRoot) {
        try {
          await mutation.rollbackStagedRestore(stagingRoot);
        } catch (rollbackError) {
          preserveRestoreSite = true;
          console.error('[Backup] 回滚恢复暂存数据失败，保留现场:', rollbackError);
        }
      }
      console.error('恢复数据失败:', error);
      if (preserveRestoreSite) {
        Alert.alert(
          t("需要保留恢复现场"),
          t("自动回滚未完成。系统已保留原始恢复副本，请勿清理应用数据、卸载应用或覆盖备份，并尽快联系支持人员。"),
        );
      }
      Toast.show({
        type: 'error',
        text1: t("恢复失败"),
        text2: error instanceof Error ? t(error.message) : t("未知错误"),
      });
    }
  };

  /**
   * 恢复单个本地票据
   */
  const restoreTicket = async (
    ticket: LocalTicket,
    archive: JSZip | BackupStreamReader,
    destinationRoot: string,
    mutation: LocalTicketMutationContext,
  ) => {
    const isPrivate = ticket.isPrivate === true;
    const sourceImages = Array.isArray(ticket.images) ? ticket.images : [];
    const ticketDir = `${destinationRoot}/${ticket.id}`;
    const imagesDir = `${ticketDir}/images`;
    await FileSystem.makeDirectoryAsync(imagesDir, { intermediates: true });

    // 恢复图片
    for (let idx = 0; idx < sourceImages.length; idx++) {
      const expectedFileName = `${idx}.jpg`;
      const expectedPath = getExpectedImagePath(ticket, idx);
      const plainPath = `${imagesDir}/.${Crypto.randomUUID()}.plain`;
      try {
        if (archive instanceof BackupStreamReader) {
          await archive.extractEntryToFile(expectedPath, plainPath);
        } else {
          const imageFile = archive.file(expectedPath);
          if (!imageFile) throw new Error(t("备份缺少声明的图片文件: {name}", { name: expectedPath }));
          const base64Data = await imageFile.async('base64');
          await FileSystem.writeAsStringAsync(plainPath, base64Data, { encoding: EncodingType.Base64 });
        }
        const localPath = isPrivate ? `${imagesDir}/${expectedFileName}.enc` : `${imagesDir}/${expectedFileName}`;
        if (isPrivate) {
          await encryptFile(plainPath, localPath);
        } else {
          await FileSystem.moveAsync({ from: plainPath, to: localPath });
        }
        const imageInfo = await FileSystem.getInfoAsync(localPath);
        if (!imageInfo.exists) throw new Error(t("恢复图片写入失败: {name}", { name: expectedPath }));
      } finally {
        await FileSystem.deleteAsync(plainPath, { idempotent: true });
      }
    }

    // 保存票据元数据：只接受已知字段，外部时间与未知字段一律丢弃，
    // 防止伪造的 updatedAt 或超大字段污染本地数据
    const nowIso = new Date().toISOString();
    const createdAt = safeTimestamp(ticket.createdAt) ?? nowIso;
    const updatedAt = safeTimestamp(ticket.updatedAt) ?? createdAt;
    const ticketData: LocalTicket = {
      id: ticket.id,
      title: typeof ticket.title === 'string' ? ticket.title : '',
      summary: asOptionalString(ticket.summary),
      ocrText: asOptionalString(ticket.ocrText),
      collectionId: asOptionalString(ticket.collectionId),
      collectionName: ticket.collectionId ? asOptionalString(ticket.collectionName) : undefined,
      location: asOptionalString(ticket.location),
      ticketDate: asOptionalString(ticket.ticketDate),
      expiryDate: asOptionalString(ticket.expiryDate),
      notes: asOptionalString(ticket.notes),
      isPrivate,
      allowLlmProcessing: isPrivate ? ticket.allowLlmProcessing === true : undefined,
      createdAt,
      updatedAt,
      images: sourceImages.map((img, idx) => ({
        id: `img_${idx}`,
        fileName: `${idx}.jpg`,
        localPath: isPrivate ? `images/${idx}.jpg.enc` : `images/${idx}.jpg`,
        thumbnailPath: undefined,
        sortOrder: idx,
        ...readRestoredLegacyImageFields(img),
      })),
      tags: normalizeTagNames(ticket.tags),
      ...readRestoredLegacyTicketFields(ticket),
      localPath: ticketDir,
    };
    await mutation.writeRestoredTicketMetadata(ticketDir, ticketData, destinationRoot);
  };

  // 计算总数据量
  const totalTickets = stats.ticketCount;
  const totalImages = stats.imageCount;

  if (loading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("数据备份")} />
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator size="large" color={theme.accent} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("数据备份")} />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* 功能说明 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("数据备份")}</ThemedText>
          <View style={[styles.card, { paddingVertical: Spacing.md }]}>
            <ThemedText variant="small" color={theme.textMuted} style={{ lineHeight: 20 }}>
               {t("将本机票据数据和图片打包导出为备份文件，可保存到手机或个人云盘中并在需要时恢复。")}</ThemedText>
          </View>
        </View>

        {/* 数据统计 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("当前数据")}</ThemedText>
          <View style={styles.card}>
            <View style={styles.infoRow}>
              <ThemedText variant="body" color={theme.textSecondary}>
                {t("本地票据")}</ThemedText>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("{count} 张 ({total} 张图片)", { count: stats.ticketCount, total: stats.imageCount })}</ThemedText>
            </View>
            <View style={[styles.infoRow, styles.infoRowLast]}>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("合计")}</ThemedText>
              <ThemedText variant="bodyMedium" color={theme.accent}>
                {t("{count} 张票据 ({total} 张图片)", { count: totalTickets, total: totalImages })}</ThemedText>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("备份密码")}</ThemedText>
          <View style={styles.card}>
            <TextInput
              value={backupPassword}
              onChangeText={setBackupPassword}
              placeholder={t("{min} 至 {max} 个字符；无私密票时可留空", { min: MIN_BACKUP_PASSWORD_LENGTH, max: MAX_BACKUP_PASSWORD_LENGTH })}
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              maxLength={MAX_BACKUP_PASSWORD_LENGTH}
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.passwordInput}
            />
            <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: Spacing.xs }}>
              {t("含私密票据时必须加密。密码无法找回，请妥善保管。")}</ThemedText>
          </View>
        </View>

        {/* 操作按钮 */}
        <View style={styles.section}>
          <PressableScale
            style={[styles.actionButton, (exporting || totalTickets === 0) && styles.actionButtonDisabled]}
            onPress={handleExportPress}
            disabled={exporting || totalTickets === 0}
            accessibilityRole="button"
            accessibilityLabel={t("立即备份")}
            accessibilityState={{ disabled: exporting || totalTickets === 0, busy: exporting }}
          >
            {exporting ? (
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <ActivityIndicator size="small" color={theme.onAccent} />
                <ThemedText variant="bodyMedium" style={[styles.actionButtonText, { marginLeft: Spacing.sm }]}>
                  {progress.stage || t("备份中...")}
                </ThemedText>
              </View>
            ) : (
              <>
                <FontAwesome6 name="file-export" size={18} color={theme.onAccent} />
                <ThemedText variant="bodyMedium" style={styles.actionButtonText}>
                  {t("立即备份")}</ThemedText>
              </>
            )}
          </PressableScale>

          {Platform.OS !== 'web' && <PressableScale
            style={[styles.actionButton, styles.secondaryButton, importing && styles.actionButtonDisabled]}
            onPress={handleImport}
            disabled={importing}
          >
            {importing ? (
              <ActivityIndicator size="small" color={theme.textPrimary} />
            ) : (
              <>
                <FontAwesome6 name="file-import" size={18} color={theme.textPrimary} />
                <ThemedText
                  variant="bodyMedium"
                  style={[styles.actionButtonText, styles.secondaryButtonText]}
                >
                  {t("恢复备份")}</ThemedText>
              </>
            )}
          </PressableScale>}
        </View>

        {/* 注意事项 */}
        <View style={styles.section}>
          <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("注意事项")}</ThemedText>
          <View style={[styles.card, styles.warningCard]}>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("恢复备份会按备份内容增量更新本地数据")}</ThemedText>
            </View>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                 {t("备份文件包含当前设备中的票据和图片")}</ThemedText>
            </View>
            <View style={styles.warningItem}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("数据较多时备份时间会较长，请耐心等待")}</ThemedText>
            </View>
            <View style={[styles.warningItem, { borderBottomWidth: 0 }]}>
              <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.warningText}>
                {t("建议定期备份并保存到多个位置")}</ThemedText>
            </View>
          </View>
        </View>

        {/* Web端提示 */}
        {Platform.OS === 'web' && (
          <View style={[styles.card, { backgroundColor: theme.accentSoft }]}>
            <ThemedText variant="small" color={theme.textSecondary}>
              {t("Web端备份文件将下载到浏览器默认下载目录")}</ThemedText>
          </View>
        )}
      </ScrollView>

      {/* 备份范围选择弹窗 */}
      <MotionModal
        visible={showScopeModal}
        onRequestClose={() => setShowScopeModal(false)}
        panelStyle={styles.modalPanel}
      >
            {/* 弹窗标题 */}
            <View style={{
              paddingVertical: Spacing.lg,
              paddingHorizontal: Spacing.xl,
              borderBottomWidth: 1,
              borderBottomColor: theme.borderLight,
            }}>
              <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
                {t("选择备份范围")}</ThemedText>
            </View>

            <ScrollView style={styles.scopeList}>
              <View style={{ padding: Spacing.lg }}>
                {selectedTicketIds && (
                  <PressableScale
                    style={{
                      paddingHorizontal: Spacing.md,
                      paddingVertical: Spacing.sm,
                      borderRadius: BorderRadius.lg,
                      backgroundColor: selectedTimeRange === 'selected' ? theme.accent : theme.backgroundTertiary,
                      borderWidth: selectedTimeRange === 'selected' ? 0 : 1,
                      borderColor: theme.border,
                    }}
                    onPress={() => setSelectedTimeRange('selected')}
                  >
                    <ThemedText
                      variant="smallMedium"
                      color={selectedTimeRange === 'selected' ? theme.onAccent : theme.textSecondary}
                    >
                      {t("已选票据（{count}）", { count: selectedTicketIds.length })}
                    </ThemedText>
                  </PressableScale>
                )}

                {/* 时间范围选择 */}
                <ThemedText variant="smallMedium" color={theme.textSecondary} style={{ marginBottom: Spacing.sm }}>
                  {t("时间范围")}</ThemedText>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm }}>
                  {TIME_RANGE_OPTIONS.map((option) => (
                    <PressableScale
                      key={option.key}
                      style={{
                        paddingHorizontal: Spacing.md,
                        paddingVertical: Spacing.sm,
                        borderRadius: BorderRadius.lg,
                        backgroundColor: selectedTimeRange === option.key
                          ? theme.accent
                          : theme.backgroundTertiary,
                        borderWidth: selectedTimeRange === option.key ? 0 : 1,
                        borderColor: theme.border,
                      }}
                      onPress={() => setSelectedTimeRange(option.key)}
                    >
                      <ThemedText
                        variant="smallMedium"
                        color={selectedTimeRange === option.key
                          ? theme.onAccent
                          : theme.textSecondary}
                      >
                        {option.name}
                      </ThemedText>
                    </PressableScale>
                  ))}
                </View>

                <View style={{ marginTop: Spacing.lg }}>
                  <ThemedText variant="smallMedium" color={theme.textSecondary} style={{ marginBottom: Spacing.sm }}>
                    {t("备份方式")}</ThemedText>
                  <ThemedText variant="small" color={theme.textMuted}>
                    {t("当前流程会先生成本地备份文件。若已启用 WebDAV，可在完成后手动上传，或在设置中开启“本地备份后自动上传”。未设置备份密码时文件不加密。")}</ThemedText>
                </View>
              </View>
            </ScrollView>

            {/* 提示信息 */}
            <View style={{
              paddingHorizontal: Spacing.lg,
              paddingBottom: Spacing.md,
            }}>
              <View style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                backgroundColor: theme.accentSoft,
                padding: Spacing.md,
                borderRadius: BorderRadius.md,
              }}>
                <FontAwesome6 name="lightbulb" size={14} color={theme.accent} style={{ marginRight: Spacing.sm, marginTop: 2 }} />
                <ThemedText variant="small" color={theme.textSecondary} style={{ flex: 1 }}>
                  {invalidTicketSelection
                    ? t("所选票据参数无效，请返回首页重新选择")
                    : selectedTimeRange === 'selected'
                      ? t("仅备份首页选中的 {count} 张票据", { count: selectedTicketIds?.length ?? 0 })
                      : selectedTimeRange !== 'all'
                        ? t("仅备份{name}内创建的票据", { name: TIME_RANGE_OPTIONS.find(o => o.key === selectedTimeRange)?.name ?? '' })
                        : totalImages > 50
                          ? t("图片数量较多，备份可能需要较长时间")
                          : t("选择\"全部\"可确保所有票据完整备份")}
                </ThemedText>
              </View>

              <View style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                marginTop: Spacing.sm,
                padding: Spacing.md,
                borderRadius: BorderRadius.md,
                backgroundColor: theme.textMuted + '10',
              }}>
                <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} style={{ marginRight: Spacing.sm, marginTop: 2 }} />
                <ThemedText variant="small" color={theme.textMuted} style={{ flex: 1 }}>
                  {t("回收站中的票据不包含在备份范围内，请先恢复需要保留的票据后再备份。")}</ThemedText>
              </View>
            </View>

            {/* 操作按钮 */}
            <View style={{
              flexDirection: 'row',
              borderTopWidth: 1,
              borderTopColor: theme.borderLight
            }}>
              <PressableScale
                style={{
                  flex: 1,
                  paddingVertical: Spacing.md,
                  alignItems: 'center',
                  borderRightWidth: 1,
                  borderRightColor: theme.borderLight,
                }}
                onPress={() => setShowScopeModal(false)}
              >
                <ThemedText variant="body" color={theme.textMuted}>
                  {t("取消")}</ThemedText>
              </PressableScale>
              <PressableScale
                style={{
                  flex: 1,
                  paddingVertical: Spacing.md,
                  alignItems: 'center',
                  backgroundColor: invalidTicketSelection ? theme.textMuted : theme.accent,
                  opacity: invalidTicketSelection ? 0.5 : 1,
                }}
                disabled={invalidTicketSelection}
                onPress={() => handleExportWithScope(selectedSource, selectedTimeRange)}
              >
                <ThemedText variant="bodyMedium" color={theme.onAccent}>
                  {t("开始备份")}</ThemedText>
              </PressableScale>
            </View>
      </MotionModal>

      {/* 结果弹窗 */}
      <MotionModal
        visible={showResult}
        onRequestClose={closeResultModal}
        panelStyle={styles.modalPanel}
      >
            {/* 弹窗标题 */}
            <View style={{
              paddingVertical: Spacing.lg,
              paddingHorizontal: Spacing.xl,
              borderBottomWidth: 1,
              borderBottomColor: theme.borderLight,
              alignItems: 'center',
            }}>
              <View style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: resultData?.success ? theme.success + '20' : theme.error + '20',
                justifyContent: 'center',
                alignItems: 'center',
                marginBottom: Spacing.sm,
              }}>
                <FontAwesome6
                  name={resultData?.success ? 'check' : 'xmark'}
                  size={24}
                  color={resultData?.success ? theme.success : theme.error}
                />
              </View>
              <ThemedText variant="h4" color={theme.textPrimary}>
                {resultData?.title}
              </ThemedText>
            </View>

            {/* 结果详情 */}
            <View style={{ padding: Spacing.lg }}>
              <ThemedText variant="body" color={theme.textPrimary} style={{ textAlign: 'center' }}>
                {resultData?.message}
              </ThemedText>
              {resultData?.details && (
                <ThemedText variant="small" color={theme.textMuted} style={{ textAlign: 'center', marginTop: Spacing.sm }}>
                  {resultData.details}
                </ThemedText>
              )}
            </View>

            {/* 确认按钮 */}
            <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
              {pendingWebDavUpload && !pendingWebDavUpload.stateUnknown ? (
                <PressableScale
                  style={{
                    flex: 1,
                    paddingVertical: Spacing.lg,
                    alignItems: 'center',
                    borderRightWidth: 1,
                    borderRightColor: theme.borderLight,
                  }}
                  onPress={handleUploadPendingWebDav}
                >
                  <ThemedText variant="bodyMedium" color={theme.accent}>
                    {t("上传到 WebDAV")}</ThemedText>
                </PressableScale>
              ) : null}
              <PressableScale
                style={{
                  flex: 1,
                  paddingVertical: Spacing.lg,
                  alignItems: 'center',
                  backgroundColor: theme.accent,
                }}
                onPress={closeResultModal}
              >
                <ThemedText variant="bodyMedium" color={theme.onAccent}>
                  {t("我知道了")}</ThemedText>
              </PressableScale>
            </View>
      </MotionModal>

      <MotionModal
        visible={restoreConfirmation !== null}
        onRequestClose={cancelRestoreConfirmation}
        panelStyle={styles.modalPanel}
      >
            <View style={{ paddingVertical: Spacing.lg, paddingHorizontal: Spacing.xl, borderBottomWidth: 1, borderBottomColor: theme.borderLight }}>
              <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
                {t("增量恢复确认")}</ThemedText>
            </View>
            <View style={{ padding: Spacing.lg, gap: Spacing.sm }}>
              <ThemedText variant="body" color={theme.textPrimary}>
                {t("检测到 {count} 张票据和 {total} 张图片。", {
                  count: restoreConfirmation?.backupData.tickets.length ?? 0,
                  total: restoreConfirmation?.manifest.imageCount ?? 0,
                })}</ThemedText>
              <ThemedText variant="small" color={theme.textMuted}>
                {t("将进行增量恢复：新增缺失数据，更新较旧数据，保留现有数据。")}</ThemedText>
              {restoreConfirmation?.isPlain && (
                <ThemedText variant="small" color={theme.warning}>
                  {t("注意：此备份未加密，请确认来源可信后再恢复。")}</ThemedText>
              )}
            </View>
            <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
              <PressableScale
                style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
                onPress={cancelRestoreConfirmation}
              >
                <ThemedText variant="body" color={theme.textMuted}>{t("取消")}</ThemedText>
              </PressableScale>
              <PressableScale
                style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', backgroundColor: theme.accent }}
                onPress={submitRestoreConfirmation}
              >
                <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("确认恢复")}</ThemedText>
              </PressableScale>
            </View>
      </MotionModal>

      <MotionModal
        visible={showImportPasswordModal}
        onRequestClose={cancelPendingImport}
        panelStyle={styles.modalPanel}
      >
            <View style={{ paddingVertical: Spacing.lg, paddingHorizontal: Spacing.xl, borderBottomWidth: 1, borderBottomColor: theme.borderLight }}>
              <ThemedText variant="h4" color={theme.textPrimary} style={{ textAlign: 'center' }}>
                {t("输入备份密码")}</ThemedText>
            </View>
            <View style={{ padding: Spacing.lg, gap: Spacing.sm }}>
              <ThemedText variant="small" color={theme.textMuted}>
                {t("已选择文件：{name}", { name: pendingImportFile?.name || t("未命名备份文件") })}
              </ThemedText>
              <TextInput
                value={importPassword}
                onChangeText={setImportPassword}
                placeholder={t("至少 {size} 个字符", { size: MIN_IMPORT_BACKUP_PASSWORD_LENGTH })}
                placeholderTextColor={theme.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                style={styles.passwordInput}
              />
            </View>
            <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: theme.borderLight }}>
              <PressableScale
                style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', borderRightWidth: 1, borderRightColor: theme.borderLight }}
                onPress={cancelPendingImport}
              >
                <ThemedText variant="body" color={theme.textMuted}>{t("取消")}</ThemedText>
              </PressableScale>
              <PressableScale
                style={{ flex: 1, paddingVertical: Spacing.lg, alignItems: 'center', backgroundColor: theme.accent, opacity: importSubmitting ? 0.5 : 1 }}
                disabled={importSubmitting}
                onPress={() => void handleConfirmImportPassword()}
              >
                <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("开始恢复")}</ThemedText>
              </PressableScale>
            </View>
      </MotionModal>
    </Screen>
  );
}
