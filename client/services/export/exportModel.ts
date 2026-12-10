import type { LocalTicket } from '@/services/local-storage/types';
import type { PdfContentOptions, PdfLayoutOptions } from './pdfLayout';

export const EXPORT_LIMITS = { pdfPages: 200, pdfImages: 1000, images: 50, singleBytes: 32 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, pixels: 16_000_000 };
export const EXPORT_TTL_MS = 5 * 60 * 1000;
export type ExportFormat = 'images' | 'pdf';
export type WatermarkDensity = 'sparse' | 'medium' | 'dense';
export const WATERMARK_GAP = { sparse: 180, medium: 120, dense: 72 } as const;
export interface WatermarkOptions { enabled: boolean; text: string; transparency: number; density: WatermarkDensity }
export interface RenderWatermark { text: string; opacity: number; gap: number }
export interface ExportGroup { ticketId: string; imageIds: string[]; frontImageId?: string }
export interface ExportOptions extends Omit<PdfLayoutOptions, 'layout'> {
  format: ExportFormat;
  layout: PdfLayoutOptions['layout'] | 'single';
  watermark: WatermarkOptions;
}
export function defaultExportOptions(format: ExportFormat = 'pdf'): ExportOptions {
  return { format, layout: 'single', margin: 'standard', content: { images: true, basicInfo: false, ocrText: false, summary: false, notes: false }, watermark: { enabled: false, text: '', transparency: 75, density: 'medium' } };
}
export function renderWatermark(options: WatermarkOptions): RenderWatermark | null {
  if (!options.enabled) return null;
  const text = options.text.trim();
  if (!text || Array.from(text).length > 60 || /[\p{Cc}\p{Cf}]/u.test(options.text)) throw new Error('水印请输入1至60字，不含控制字符');
  if (!Number.isFinite(options.transparency) || options.transparency < 0 || options.transparency > 90 || !Object.prototype.hasOwnProperty.call(WATERMARK_GAP, options.density)) throw new Error('水印参数无效');
  return { text, opacity: 1 - options.transparency / 100, gap: WATERMARK_GAP[options.density] };
}
export function moveItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const result = [...items]; const next = index + direction;
  if (index >= 0 && index < result.length && next >= 0 && next < result.length) [result[index], result[next]] = [result[next], result[index]];
  return result;
}
/** Never select newly added images when re-reading. IDs, not image bytes, define membership. */
export function normalizeGroups(groups: readonly ExportGroup[]): ExportGroup[] {
  const result: ExportGroup[] = [];
  for (const group of groups) {
    if (!group.ticketId || !Array.isArray(group.imageIds) || group.imageIds.some(id => !id)) throw new Error('导出选择已失效，请重新选择');
    const existing = result.find(item => item.ticketId === group.ticketId);
    if (existing) {
      if (existing.frontImageId && group.frontImageId && existing.frontImageId !== group.frontImageId) throw new Error('证件正面选择冲突');
      existing.imageIds = [...new Set([...existing.imageIds, ...group.imageIds])];
      existing.frontImageId ??= group.frontImageId;
    }
    else result.push({ ...group, imageIds: [...new Set(group.imageIds)] });
  }
  return result;
}
export function groupsFromTickets(tickets: readonly LocalTicket[], imageId?: string): ExportGroup[] {
  if (imageId && (tickets.length !== 1 || !tickets[0].images.some(image => image.id === imageId))) throw new Error('导出选择已失效，请重新选择');
  return tickets.map(ticket => ({ ticketId: ticket.id, imageIds: imageId ? [imageId] : [...ticket.images].sort((a, b) => a.sortOrder - b.sortOrder).map(image => image.id) }));
}
export function selectedImages(group: ExportGroup, ticket: LocalTicket) {
  if (group.ticketId !== ticket.id) throw new Error('导出选择已失效，请重新选择');
  return group.imageIds.map(id => {
    const image = ticket.images.find(candidate => candidate.id === id);
    if (!image || ticket.images.filter(candidate => candidate.id === id).length !== 1) throw new Error('导出选择已失效，请重新选择');
    return image;
  });
}
export function validateExport(groups: readonly ExportGroup[], options: ExportOptions): void {
  if (!groups.length || groups.length > 200) throw new Error('导出选择已失效，请重新选择');
  const count = groups.reduce((total, group) => total + group.imageIds.length, 0);
  if (effectiveContent(options).images && count > (options.format === 'pdf' ? EXPORT_LIMITS.pdfImages : EXPORT_LIMITS.images)) throw new Error(options.format === 'pdf' ? 'PDF 最多1000张图片、200页、200张票据' : '单次最多50张图片，单图32MB及1600万像素，总计256MB');
  if (options.format === 'images' ? count === 0 : !Object.values(options.content).some(Boolean)) throw new Error('请至少选择一项导出内容');
  if (options.format === 'pdf' && options.content.images && count === 0 && !Object.entries(options.content).some(([key, value]) => key !== 'images' && value)) throw new Error('请至少选择一项导出内容');
  if (options.format === 'pdf' && options.layout === 'id-card' && (!options.content.images || groups.some(group => group.imageIds.length !== 2 || !group.frontImageId || !group.imageIds.includes(group.frontImageId)))) throw new Error('证件模式需每票选择两图并明确指定正面');
  renderWatermark(options.watermark);
}
export function effectiveContent(options: ExportOptions): PdfContentOptions {
  return options.format === 'images' ? { images: true, basicInfo: false, ocrText: false, summary: false, notes: false } : options.content;
}
/** Memory-only revision guard. A stale completion cannot restore an invalid preview. */
export class ExportRevision {
  private value = 0;
  invalidate(): number { return ++this.value; }
  current(): number { return this.value; }
  accepts(revision: number): boolean { return this.value === revision; }
}
