import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';
import { Platform } from 'react-native';
import Toast from 'react-native-toast-message';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { useI18n } from '@/contexts/I18nProvider';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { localTicketService } from '@/services/local-storage/LocalTicketService';
import { NativeBackupFileAdapter } from '@/services/backup/NativeBackupFileAdapter';
import {
  encryptBackupPayload,
  wrapPlainBackupPayload,
  MAX_BACKUP_PASSWORD_LENGTH,
  MIN_BACKUP_PASSWORD_LENGTH,
} from '@/services/backup/BackupCryptoService';
import { downloadBackupInBrowser } from '@/services/backup/WebBackupDownload';
import {
  validateBackupExportCounts,
  validateBackupImportFileSize,
} from '@/services/backup/BackupRestoreValidation';
import { preserveWebDavUploadAfterFailure, WebDavUploadStateUnknownError } from '@/services/backup/WebDavBackupService';
import type { BackupTimeRange } from '@/services/backup/BackupSelection';
import {
  createNativeBackupArchive,
  createWebBackupArchive,
  gatherBackupData,
  yieldToUi,
  type BackupProgressState,
} from '@/services/backup/backupExport';
import type { PendingWebDavUpload, useWebDavBackup } from './useWebDavBackup';
import { getWebDavFailureDetails } from './useWebDavBackup';
import type { BackupResultData } from '../components/BackupResultModal';

const cacheDirectory = FileSystem.cacheDirectory;
const nativeBackupFileAdapter = new NativeBackupFileAdapter();

/**
 * 备份导出流程：范围选择、原生分享 / Web 下载、WebDAV 自动上传与手动补传。
 * 只管理导出相关的 UI 状态，结果弹窗与全局进度由页面提供。
 */
export function useBackupExport(options: {
  ticketCount: number;
  selectedTicketIds: string[] | null;
  invalidTicketSelection: boolean;
  setProgress: Dispatch<SetStateAction<BackupProgressState>>;
  webDav: ReturnType<typeof useWebDavBackup>;
  onResult: (data: BackupResultData) => void;
  onDismissResult: () => void;
}) {
  const { t } = useI18n();
  const { runExclusive } = useAppOperation();
  const {
    ticketCount,
    selectedTicketIds,
    invalidTicketSelection,
    setProgress,
    webDav,
    onResult,
    onDismissResult,
  } = options;
  const [exporting, setExporting] = useState(false);
  const [backupPassword, setBackupPassword] = useState('');
  const [showScopeModal, setShowScopeModal] = useState(false);
  const [selectedTimeRange, setSelectedTimeRange] = useState<BackupTimeRange>(
    selectedTicketIds ? 'selected' : 'all',
  );

  const {
    pendingUpload: pendingWebDavUpload,
    uploadSubmissionRef: webDavUploadSubmissionRef,
    updatePendingUpload: updatePendingWebDavUpload,
    uploadBackup: uploadBackupToWebDav,
    discardPendingUpload: discardPendingWebDavUpload,
  } = webDav;

  /** 处理备份按钮点击 - 显示范围选择弹窗 */
  const handleExportPress = useCallback(() => {
    if (exporting) return;

    if (ticketCount === 0) {
      Toast.show({ type: 'info', text1: t("暂无数据"), text2: t("没有票据可以备份") });
      return;
    }

    setShowScopeModal(true);
  }, [exporting, t, ticketCount]);

  /** 根据选择的范围执行备份 */
  const handleExportWithScope = async (
    _source: 'local',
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
      const totalImages = tickets.reduce((sum, item) => sum + item.images.length, 0);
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
              onResult({ success: true, title: t("备份并上传成功"), message: t("已备份 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: t("本地文件和 WebDAV 远端文件均已生成：{name}", { name: fileName }) });
            } catch (error) {
              updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(upload, error));
              onResult({ success: true, title: t("本地备份成功"), message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: t("{message}。{details}", { message: error instanceof Error ? t(error.message) : t("WebDAV 上传失败"), details: getWebDavFailureDetails(error, upload.fileName, t) }) });
            }
          } else {
            if (webdav?.enabled) {
              updatePendingWebDavUpload(upload);
            } else {
              await FileSystem.deleteAsync(tempDirectory, { idempotent: true }).catch(error => {
                console.error('[Backup] 清理本地备份缓存失败:', error);
              });
            }
            onResult({ success: true, title: t("备份成功"), message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }), details: webdav?.enabled ? t("备份文件: {name}。如需远端冗余保存，可继续上传到 WebDAV。", { name: fileName }) : t("备份文件: {name}", { name: fileName }) });
          }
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
           onResult({
             success: true,
             title: t("备份并上传成功"),
             message: t("已备份 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
             details: t("本地文件和 WebDAV 远端文件均已生成：{name}", { name: fileName }),
           });
         } catch (error) {
           updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(upload, error));
           onResult({
             success: true,
             title: t("本地备份成功"),
             message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
             details: t("{message}。{details}", { message: error instanceof Error ? t(error.message) : t("WebDAV 上传失败"), details: getWebDavFailureDetails(error, upload.fileName, t) }),
           });
         }
       } else {
         if (webdav?.enabled) updatePendingWebDavUpload(upload);
         onResult({
           success: true,
           title: t("备份成功"),
           message: t("已导出 {count} 张票据，{total} 张图片", { count: totalTickets, total: processedImages }),
           details: webdav?.enabled
             ? t("备份文件: {name}。如需远端冗余保存，可继续上传到 WebDAV。", { name: fileName })
             : t("备份文件: {name}", { name: fileName }),
         });
       }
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
    onDismissResult();
    setExporting(true);
    try {
      await uploadBackupToWebDav(pendingWebDavUpload);
      updatePendingWebDavUpload(null);
      onResult({
        success: true,
        title: t("WebDAV 上传成功"),
        message: t("已上传 {count} 张票据，{total} 张图片", { count: pendingWebDavUpload.ticketCount, total: pendingWebDavUpload.imageCount }),
        details: t("远端备份文件: {name}", { name: pendingWebDavUpload.fileName }),
      });
    } catch (error) {
      if (error instanceof WebDavUploadStateUnknownError) {
        updatePendingWebDavUpload(preserveWebDavUploadAfterFailure(pendingWebDavUpload, error));
      }
      const message = error instanceof Error ? t(error.message) : t("未知错误");
      onResult({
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
    } finally {
      webDavUploadSubmissionRef.current = false;
      setExporting(false);
      setProgress({ current: 0, total: 0, stage: '' });
    }
  };

  return {
    exporting,
    backupPassword,
    setBackupPassword,
    showScopeModal,
    setShowScopeModal,
    selectedTimeRange,
    setSelectedTimeRange,
    handleExportPress,
    handleExportWithScope,
    handleUploadPendingWebDav,
  };
}
