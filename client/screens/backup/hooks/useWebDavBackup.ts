import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import * as FileSystem from 'expo-file-system/legacy';
import { useI18n } from '@/contexts/I18nProvider';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { unifiedStorageService } from '@/services/local-storage';
import type { LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import {
  uploadWebDavBackup,
  WebDavUploadStateUnknownError,
} from '@/services/backup/WebDavBackupService';
import { yieldToUi, type BackupProgressState } from '@/services/backup/backupExport';

export type PendingWebDavUpload = {
  fileName: string;
  ticketCount: number;
  imageCount: number;
  directoryUri?: string;
  stateUnknown?: boolean;
} & ({ fileUri: string; payload?: never } | { payload: string; fileUri?: never });

export function getWebDavFailureDetails(
  error: unknown,
  fileName: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (error instanceof WebDavUploadStateUnknownError) {
    return t("远端备份文件: {name}。上传状态未知，请先在 WebDAV 服务端确认该文件是否已存在，再决定是否重试，避免重复上传。本地副本已保留，请重启应用后再操作。", { name: fileName });
  }
  return t("远端备份文件: {name}。可稍后重试上传。", { name: fileName });
}

export function useWebDavBackup(options: {
  setProgress: Dispatch<SetStateAction<BackupProgressState>>;
}) {
  const { t } = useI18n();
  const { runExclusive } = useAppOperation();
  const { setProgress } = options;
  const [pendingUpload, setPendingUpload] = useState<PendingWebDavUpload | null>(null);
  const pendingRef = useRef<PendingWebDavUpload | null>(null);
  const activeUploadRef = useRef<Promise<void> | null>(null);
  const submissionRef = useRef(false);
  const retainedFilesRef = useRef(new Set<string>());

  const updatePendingUpload = useCallback((upload: PendingWebDavUpload | null) => {
    pendingRef.current = upload;
    setPendingUpload(upload);
  }, []);

  const updateSyncStatus = useCallback(async (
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

  const uploadBackup = useCallback(async (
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
        await updateSyncStatus(mutation, message, webdav.lastSuccessAt, attemptAt).catch(statusError => {
          console.error('[Backup] 保存 WebDAV 失败状态失败:', statusError);
        });
        if (error instanceof WebDavUploadStateUnknownError) throw error;
        throw new Error(message);
      }

      // 远端已确认成功；本地清理或状态保存失败不能把它误报成可重试的上传失败。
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
      await updateSyncStatus(mutation, undefined, new Date().toISOString(), attemptAt).catch(error => {
        console.error('[Backup] 保存 WebDAV 成功状态失败:', error);
      });
    };

    const operation = exclusiveMutation
      ? performUpload(exclusiveMutation)
      : runExclusive(t("上传备份"), performUpload);
    activeUploadRef.current = operation;
    try {
      await operation;
    } finally {
      if (activeUploadRef.current === operation) activeUploadRef.current = null;
    }
  }, [runExclusive, setProgress, t, updateSyncStatus]);

  const discardPendingUpload = useCallback(async () => {
    const activeUpload = activeUploadRef.current;
    if (activeUpload) await activeUpload.catch(() => undefined);
    const pending = pendingRef.current;
    pendingRef.current = null;
    setPendingUpload(null);
    const cleanupPath = pending?.directoryUri ?? pending?.fileUri;
    if (cleanupPath && !pending?.stateUnknown) {
      await FileSystem.deleteAsync(cleanupPath, { idempotent: true }).catch(error => {
        console.error('[Backup] 清理待上传备份失败:', error);
      });
    } else if (cleanupPath) {
      retainedFilesRef.current.add(cleanupPath);
    }
  }, []);

  useEffect(() => () => {
    void discardPendingUpload();
  }, [discardPendingUpload]);

  return {
    pendingUpload,
    uploadSubmissionRef: submissionRef,
    retainedWebDavFilesRef: retainedFilesRef,
    updatePendingUpload,
    uploadBackup,
    discardPendingUpload,
  };
}
