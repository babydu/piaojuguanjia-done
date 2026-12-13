import { NativeModules, Platform } from 'react-native';
import type { PdfRenderPage } from './pdfTypes';
import type { ExportFormat } from './exportModel';

export interface ExportResult { id: string; count: number; pages: number; bytes: number; expiresAt: number }
export interface CleanupStatus { residual: number; recoveryLimited: number }
export interface SaveResult extends CleanupStatus { saved: number; failed: number; unprocessed: number; stopped: boolean; destinationReleased: boolean }
export interface ExportRegistration { id: string; sources: string[] }
export interface NativeExportRequest {
  id: string; pages: PdfRenderPage[];
}
export interface ExportSelection { ticketId: string; imageIds: string[]; updatedAt: string; metadata: { id: string; updatedAt: string; isPrivate: boolean; images: Array<{ id: string; localPath: string }> } }
export interface ExportBridge {
  openPrivacySession(): Promise<string>;
  closePrivacySession(): void;
  registerSelection(owner: string, selections: string, format: ExportFormat, configuration: string, session: string | null): Promise<ExportRegistration>;
  bindSources(id: string): Promise<void>;
  render(request: NativeExportRequest): Promise<ExportResult>;
  preview(id: string, index: number): Promise<string>;
  cancel(id: string): Promise<void>;
  pickDestination(id: string): Promise<string | null>;
  forgetDestination(token: string): Promise<CleanupStatus>;
  cleanupStatus(): Promise<CleanupStatus>;
  save(id: string, token: string): Promise<SaveResult>;
  share(id: string): Promise<'opened'>;
}
export function exportBridge(): ExportBridge {
  if (Platform.OS !== 'android' || !NativeModules.TicketKeeperExport) throw new Error('当前版本仅支持 Android 本地导出');
  return NativeModules.TicketKeeperExport as ExportBridge;
}
