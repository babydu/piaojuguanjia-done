import * as FileSystem from 'expo-file-system/legacy';
import { unifiedStorageService } from '@/services/local-storage';
import type { LocalTicket, LocalTicketMutationContext } from '@/services/local-storage';
import { getPrivacySessionDeadline, getPrivacySessionGeneration, subscribePrivacySession } from '@/services/security/PrivacySession';
import { buildPdfPages, type PdfTicketSource } from './pdfLayout';
import { effectiveContent, EXPORT_LIMITS, normalizeGroups, renderWatermark, selectedImages, validateExport, type ExportGroup, type ExportOptions } from './exportModel';
import { exportBridge, type ExportResult, type SaveResult } from './NativeExport';

export interface ExportSnapshot { id: string; updatedAt: string; isPrivate: boolean; encrypted: boolean }
export function exportSnapshots(tickets: readonly LocalTicket[]): ExportSnapshot[] {
  return tickets.map(ticket => ({ id: ticket.id, updatedAt: ticket.updatedAt, isPrivate: ticket.isPrivate, encrypted: ticket.images.some(image => image.localPath.endsWith('.enc')) }));
}

/** One render revision, never persisted. Destination authorization and source access are separate. */
export class ExportSession {
  id = '';
  readonly generation = getPrivacySessionGeneration();
  readonly groups: ExportGroup[];
  readonly options: ExportOptions;
  readonly containsPrivate: boolean;
  private cancelled = false;
  private busy = false;
  private result: ExportResult | null = null;
  private unsubscribe: () => void;
  constructor(readonly key: string, groups: readonly ExportGroup[], options: ExportOptions, private readonly snapshots: readonly ExportSnapshot[]) {
    this.groups = normalizeGroups(groups);
    this.options = { ...options, content: { ...options.content }, watermark: { ...options.watermark } };
    validateExport(this.groups, this.options);
    this.containsPrivate = snapshots.some(item => item.isPrivate || item.encrypted);
    this.unsubscribe = subscribePrivacySession(unlocked => {
      if (!unlocked && this.containsPrivate) { void this.cancel().catch(() => undefined); }
    });
  }
  private check(): void {
    if (this.cancelled) throw new Error('导出已取消，请重新预览');
    if (this.containsPrivate && (this.generation !== getPrivacySessionGeneration() || getPrivacySessionDeadline() <= Date.now())) throw new Error('隐私会话已失效，请重新解锁并预览');
    if (this.result && this.result.expiresAt <= Date.now()) throw new Error('预览已过期，请重新生成');
  }
  async cancel(): Promise<void> {
    this.cancelled = true;
    this.unsubscribe();
    if (this.id) await exportBridge().cancel(this.id);
  }
  private async read(mutation: LocalTicketMutationContext): Promise<LocalTicket[]> {
    this.check();
    const tickets: LocalTicket[] = [];
    for (const group of this.groups) {
      const ticket = await mutation.getTicketForExport(group.ticketId);
      this.check();
      const expected = this.snapshots.find(item => item.id === group.ticketId);
      if (!ticket || ticket.trashedAt || !expected || ticket.id !== expected.id || ticket.updatedAt !== expected.updatedAt || ticket.isPrivate !== expected.isPrivate || ticket.images.some(image => image.localPath.endsWith('.enc')) !== expected.encrypted) throw new Error('导出选择已失效，请重新选择');
      selectedImages(group, ticket);
      tickets.push(ticket);
    }
    return tickets;
  }
  async render(mutation: LocalTicketMutationContext): Promise<ExportResult> {
    if (this.busy || this.result) throw new Error('正在处理导出，请稍候');
    this.busy = true;
    let retained = false;
    try {
      const tickets = await this.read(mutation);
      // 旧版测试/兼容上下文可能没有设置读取能力；PDF 仍可导出票据正文。
      const settings = typeof mutation.getSettings === 'function'
        ? await mutation.getSettings().catch(() => null)
        : null;
      const content = effectiveContent(this.options);
      const sources: PdfTicketSource[] = [];
      let totalBytes = 0;
      const preflight = new Map<string, string>();
      const selectedGroups = this.groups.map((group, index) => ({ ...group, imageIds: content.images ? selectedImages(group, tickets[index]).map(image => image.id) : [] }));
      // Phase 1: check the WHOLE selection before any image decryption or cache lease.
      for (let i = 0; i < tickets.length; i += 1) {
        for (const image of selectedImages(selectedGroups[i], tickets[i])) {
          this.check();
          const source = unifiedStorageService.getTicketImageUri(tickets[i].id, image.localPath);
          const info = await FileSystem.getInfoAsync(source, { md5: true });
          this.check();
          if (!info.exists || info.isDirectory || !info.size || info.size > EXPORT_LIMITS.singleBytes) throw new Error('图片缺失或超出导出预算');
          totalBytes += info.size;
          if (totalBytes > EXPORT_LIMITS.totalBytes) throw new Error('图片缺失或超出导出预算');
          preflight.set(source, JSON.stringify(info));
        }
      }
      const registered = await mutation.registerExportSelection(selectedGroups, this.options.format, JSON.stringify({ ...this.options, watermark: renderWatermark(this.options.watermark) }));
      this.id = registered.id;
      this.check();
      const handles = new Map<string, string>();
      let handleIndex = 0;
      selectedGroups.forEach(group => group.imageIds.forEach(imageId => { handles.set(`${group.ticketId}/${imageId}`, registered.sources[handleIndex++]); }));
      if (this.containsPrivate) { unifiedStorageService.retainPrivateImageCache(); retained = true; }
      // Phase 2: recheck, resolve, then bind to the native preflight's content hashes.
      for (let i = 0; i < tickets.length; i += 1) {
        const ticket = tickets[i]; const group = this.groups[i];
        let images = content.images ? selectedImages(group, ticket) : [];
        if (this.options.layout === 'id-card' && this.options.format === 'pdf') images = [...images].sort((left, right) => left.id === group.frontImageId ? -1 : right.id === group.frontImageId ? 1 : 0);
        const imageUris: string[] = [];
        for (const image of images) {
          this.check();
          const source = unifiedStorageService.getTicketImageUri(ticket.id, image.localPath);
          const info = await FileSystem.getInfoAsync(source, { md5: true });
          this.check();
          if (JSON.stringify(info) !== preflight.get(source)) throw new Error('导出选择已失效，请重新选择');
          await unifiedStorageService.resolveTicketImageUri(ticket.id, image.localPath);
          this.check();
          const handle = handles.get(`${ticket.id}/${image.id}`);
          if (!handle) throw new Error('导出选择已失效，请重新选择');
          imageUris.push(handle);
        }
        sources.push({ ticket, imageUris });
      }
      const pages = this.options.format === 'pdf' ? buildPdfPages(sources, {
        ...this.options,
        pageNumbers: false,
        fieldDefinitions: settings?.ticketFieldDefinitions ?? [],
      }) : [];
      if (pages.length > EXPORT_LIMITS.pdfPages) throw new Error('PDF 最多1000张图片、200页、200张票据');
      this.check();
      await exportBridge().bindSources(this.id);
      this.check();
      const result = await exportBridge().render({ id: this.id, pages });
      this.check();
      this.result = result;
      return result;
    } catch (error) {
      await this.cancel().catch(() => undefined);
      throw error;
    } finally {
      if (retained) await unifiedStorageService.releasePrivateImageCache();
      this.busy = false;
    }
  }
  async preview(index: number): Promise<string> {
    this.check();
    if (!this.result) throw new Error('请先生成预览');
    const uri = await exportBridge().preview(this.id, index);
    this.check();
    return uri;
  }
  /** Caller must obtain fresh, explicit user confirmation before invoking this method. */
  async deliver(mutation: LocalTicketMutationContext, destination: string | null): Promise<SaveResult | 'opened'> {
    this.check();
    if (this.busy || !this.result) throw new Error('请先生成预览');
    this.busy = true;
    try {
      await this.read(mutation);
      this.check();
      // Native repeats the generation/lifecycle check immediately before any external write or share.
      return destination === null ? await exportBridge().share(this.id) : await exportBridge().save(this.id, destination);
    } finally { this.busy = false; }
  }
}
