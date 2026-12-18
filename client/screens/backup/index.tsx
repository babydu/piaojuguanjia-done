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
import { unifiedStorageService } from '@/services/local-storage';
import { localTicketService, type LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import { decryptBackupPayload, encryptBackupPayload, wrapPlainBackupPayload, isEncryptedBackupEnvelope, isPlainBackupEnvelope, MIN_BACKUP_PASSWORD_LENGTH, MAX_BACKUP_PASSWORD_LENGTH, MIN_IMPORT_BACKUP_PASSWORD_LENGTH, type EncryptedBackupEnvelope } from '@/services/backup/BackupCryptoService';
import { BackupReaderReleaseRegistry, openBackupFile, BackupStreamReader } from '@/services/backup/BackupStreamService';
import { NativeBackupFileAdapter } from '@/services/backup/NativeBackupFileAdapter';
import { downloadBackupInBrowser } from '@/services/backup/WebBackupDownload';
import {
  validateBackupArchiveSize,
  validateBackupImportFileSize,
  validateBackupExportCounts,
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
import {
  preserveWebDavUploadAfterFailure,
  shouldAttemptAutoBackup,
  WebDavUploadStateUnknownError,
} from '@/services/backup/WebDavBackupService';
import {
  getWebDavFailureDetails,
  useWebDavBackup,
  type PendingWebDavUpload,
} from './hooks/useWebDavBackup';
import { parseSelectedBackupTicketIds, type BackupTimeRange } from '@/services/backup/BackupSelection';
import {
  createNativeBackupArchive,
  createWebBackupArchive,
  gatherBackupData,
  yieldToUi,
} from '@/services/backup/backupExport';
import { createStyles } from './styles';
import { PressableScale } from '@/components/Motion';
import {
  BackupPasswordField,
  BackupResultModal,
  BackupScopeModal,
  ImportPasswordModal,
  RestoreConfirmationModal,
  type BackupResultData,
} from './components/BackupModals';

const EncodingType = FileSystem.EncodingType;
const cacheDirectory = FileSystem.cacheDirectory;
const nativeBackupFileAdapter = new NativeBackupFileAdapter();

const BACKUP_FILE_EXTENSION = '.ticketbackup';

type BackupSource = 'local';

interface PendingImportFile {
  uri: string;
  name?: string;
  size?: number | null;
  stream: boolean;
}

type PendingRestoreConfirmation = {
  backupData: BackupData;
  archive: BackupArchive;
  manifest: BackupManifest;
  isPlain: boolean;
  sourceUri?: string;
};

export default function BackupScreen() {
  const { t } = useI18n();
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
  const pendingImportFileRef = useRef<PendingImportFile | null>(null);
  const restoreConfirmationRef = useRef<PendingRestoreConfirmation | null>(null);
  const mountedRef = useRef(true);

  // 备份进度
  const [progress, setProgress] = useState({ current: 0, total: 0, stage: '' });
  const {
    pendingUpload: pendingWebDavUpload,
    uploadSubmissionRef: webDavUploadSubmissionRef,
    updatePendingUpload: updatePendingWebDavUpload,
    uploadBackup: uploadBackupToWebDav,
    discardPendingUpload: discardPendingWebDavUpload,
  } = useWebDavBackup({ setProgress });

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
  const [resultData, setResultData] = useState<BackupResultData | null>(null);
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
      // 1. 获取数据；字段定义只含展示/类型信息，安全设置白名单不包含任何凭据。
      const { tickets, collections, tags, fieldDefinitions } = await gatherBackupData(
        timeRange,
        selectedTicketIds,
        mutation,
        t,
      );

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
      if (Platform.OS !== 'web') {
          const nativeExport = await createNativeBackupArchive({
            data: { tickets, collections, tags, fieldDefinitions },
            timeRange,
            password: backupPassword,
            cacheDirectory: cacheDirectory!,
            adapter: nativeBackupFileAdapter,
            t,
            setProgress,
          });
          const { fileName, tempDirectory, tempPath } = nativeExport;
          processedImages = nativeExport.processedImages;
          try {
            if (!(await Sharing.isAvailableAsync())) throw new Error(t("分享功能不可用"));
            setProgress({ current: 0, total: 0, stage: t("准备本地备份文件...") });
            await Sharing.shareAsync(tempPath, { mimeType: 'application/octet-stream', dialogTitle: t("保存备份文件"), UTI: 'public.data' });
          } catch (error) {
            console.error('[Backup] 备份已校验，后续保存或分享失败，保留缓存文件:', tempPath, error);
            throw new Error(t("备份文件已通过完整性校验，但保存或分享未完成；已保留缓存副本，请重试导出"));
          }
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
      }

      const webExport = await createWebBackupArchive({
        data: { tickets, collections, tags, fieldDefinitions },
        timeRange,
        t,
        setProgress,
      });
      const { zipContent, fileName } = webExport;
      processedImages = webExport.processedImages;

       // 8. 加密整个备份包： ChaCha20-Poly1305 + 异步 PBKDF2-SHA-256（210000 次）。
       setProgress({ current: 0, total: 0, stage: backupPassword.length > 0 ? t("正在加密备份...") : t("正在生成备份文件...") });
       await yieldToUi();
       const envelopePayload = backupPassword.length > 0
         ? JSON.stringify(await encryptBackupPayload(zipContent, backupPassword))
         : JSON.stringify(wrapPlainBackupPayload(zipContent));
       validateBackupImportFileSize(new TextEncoder().encode(envelopePayload).byteLength);

       // Web 端通过浏览器 Blob 下载，不能使用 legacy FileSystem 或 file:// 分享。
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
      setResultData({
        success: true,
        title: t("增量恢复完成"),
        message: resultDetails || t("没有需要恢复的数据"),
        details: t("原有数据已保留，仅补充和更新了差异部分"),
      });
      setShowResult(true);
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

        <BackupPasswordField
          password={backupPassword}
          onChangePassword={setBackupPassword}
          theme={theme}
          styles={styles}
        />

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

      <BackupScopeModal
        visible={showScopeModal}
        onClose={() => setShowScopeModal(false)}
        selectedTimeRange={selectedTimeRange}
        onSelectTimeRange={setSelectedTimeRange}
        selectedTicketIds={selectedTicketIds}
        invalidTicketSelection={invalidTicketSelection}
        totalImages={totalImages}
        onConfirm={() => void handleExportWithScope(selectedSource, selectedTimeRange)}
        theme={theme}
        styles={styles}
      />

      <BackupResultModal
        visible={showResult}
        result={resultData}
        canUpload={Boolean(pendingWebDavUpload && !pendingWebDavUpload.stateUnknown)}
        onClose={closeResultModal}
        onUpload={() => void handleUploadPendingWebDav()}
        theme={theme}
        styles={styles}
      />

      <RestoreConfirmationModal
        visible={restoreConfirmation !== null}
        ticketCount={restoreConfirmation?.backupData.tickets.length ?? 0}
        imageCount={restoreConfirmation?.manifest.imageCount ?? 0}
        isPlain={restoreConfirmation?.isPlain ?? false}
        onCancel={cancelRestoreConfirmation}
        onConfirm={submitRestoreConfirmation}
        theme={theme}
        styles={styles}
      />

      <ImportPasswordModal
        visible={showImportPasswordModal}
        fileName={pendingImportFile?.name}
        password={importPassword}
        submitting={importSubmitting}
        onChangePassword={setImportPassword}
        onCancel={cancelPendingImport}
        onConfirm={() => void handleConfirmImportPassword()}
        theme={theme}
        styles={styles}
      />
    </Screen>
  );
}
