import { defaultExportOptions, effectiveContent, ExportRevision, groupsFromTickets, moveItem, normalizeGroups, renderWatermark, selectedImages, validateExport, WATERMARK_GAP } from './exportModel';
import { buildPdfPages } from './pdfLayout';
import type { LocalTicket } from '@/services/local-storage/types';

const ticket: LocalTicket = { id: 'ticket-a', title: '合成票据', isPrivate: false, isCloudSynced: false, createdAt: '', updatedAt: '', tags: [], images: [
  { id: 'back', fileName: 'same.jpg', localPath: 'back.jpg', sortOrder: 2 },
  { id: 'front', fileName: 'same.jpg', localPath: 'front.jpg', sortOrder: 1 },
] };

describe('export selection and defaults', () => {
  it('defaults to one-image-per-page, image-only PDF without watermark', () => {
    const options = defaultExportOptions();
    expect(options.format).toBe('pdf'); expect(options.layout).toBe('single');
    expect(options.content).toEqual({ images: true, basicInfo: false, ocrText: false, summary: false, notes: false });
    expect(options.watermark).toEqual({ enabled: false, text: '', transparency: 75, density: 'medium' });
    expect(defaultExportOptions('images').format).toBe('images');
  });
  it('selects current stable ID only, rejects foreign IDs, and never selects additions', () => {
    const groups = groupsFromTickets([ticket], 'back');
    expect(groups[0].imageIds).toEqual(['back']);
    expect(selectedImages(groups[0], { ...ticket, images: [...ticket.images, { ...ticket.images[0], id: 'new' }] }).map(image => image.id)).toEqual(['back']);
    expect(() => groupsFromTickets([ticket], 'missing')).toThrow();
    expect(() => selectedImages(groups[0], { ...ticket, id: 'other' })).toThrow();
    expect(() => selectedImages(groups[0], { ...ticket, images: [] })).toThrow();
  });
  it('deduplicates IDs not bytes, preserving group and within-group order', () => {
    expect(groupsFromTickets([ticket])[0].imageIds).toEqual(['front', 'back']);
    expect(normalizeGroups([{ ticketId: 'a', imageIds: ['back', 'back'] }, { ticketId: 'b', imageIds: ['front'] }, { ticketId: 'a', imageIds: ['front'] }])).toEqual([
      { ticketId: 'a', imageIds: ['back', 'front'] }, { ticketId: 'b', imageIds: ['front'] },
    ]);
    const original = [1, 2, 3]; expect(moveItem(original, 1, -1)).toEqual([2, 1, 3]); expect(original).toEqual([1, 2, 3]);
    expect(moveItem(original, 0, -1)).toEqual(original);
  });
  it('requires explicit front choice and exactly two images in each ID-card group', () => {
    const options = { ...defaultExportOptions(), layout: 'id-card' as const };
    expect(() => validateExport(groupsFromTickets([ticket]), options)).toThrow();
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: ['front', 'back'], frontImageId: 'back' }], options)).not.toThrow();
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: ['front'], frontImageId: 'front' }], options)).toThrow();
  });
  it('supports pure text PDF and ignores text switches for JPEG', () => {
    const options = defaultExportOptions(); options.content.images = false; options.content.notes = true;
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: [] }], options)).not.toThrow();
    expect(effectiveContent({ ...options, format: 'images' })).toEqual(defaultExportOptions().content);
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: [] }], { ...options, format: 'images' })).toThrow();
  });
  it('new layout is image-only, ordered, and does not mutate sources', () => {
    const before = JSON.stringify(ticket);
    const pages = buildPdfPages([{ ticket, imageUris: ['file:///back.jpg', 'file:///front.jpg'] }], { ...defaultExportOptions(), pageNumbers: false });
    expect(pages).toHaveLength(2);
    expect(pages.flatMap(page => page.elements).map(element => element.type)).toEqual(['image', 'image']);
    expect(pages[0].elements[0]).toMatchObject({ uri: 'file:///back.jpg' });
    expect(JSON.stringify(ticket)).toBe(before);
  });
});
describe('restored PDF capacity', () => {
  it.each([false, true])('six-page PDF retains capacity with watermark=%s', enabled => {
    const options = defaultExportOptions(); options.watermark = { ...options.watermark, enabled, text: '合成用途' };
    const images = Array.from({ length: 6 }, (_, i) => `handle-${i}`);
    expect(buildPdfPages([{ ticket, imageUris: images }], options)).toHaveLength(6);
  });
  it('six text-only tickets create six pages without loading images', () => {
    const options = defaultExportOptions(); options.content.images = false; options.content.notes = true;
    const sources = Array.from({ length: 6 }, (_, i) => ({ ticket: { ...ticket, id: `${i}`, notes: '合成文字' }, imageUris: [] }));
    expect(buildPdfPages(sources, options)).toHaveLength(6);
  });
  it('1000-image and 200-page/ticket boundaries are retained, not unlimited', () => {
    const options = defaultExportOptions();
    const ids = Array.from({ length: 1000 }, (_, i) => `${i}`);
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: ids }], options)).not.toThrow();
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: [...ids, 'overflow'] }], options)).toThrow();
    expect(() => validateExport([{ ticketId: ticket.id, imageIds: ids.slice(0, 51) }], defaultExportOptions('images'))).toThrow();
    const sources = Array.from({ length: 200 }, (_, i) => ({ ticket: { ...ticket, id: `${i}` }, imageUris: [`handle-${i}`] }));
    expect(buildPdfPages(sources, options)).toHaveLength(200);
    expect(() => buildPdfPages([...sources, sources[0]], options)).toThrow();
    expect(() => buildPdfPages([{ ticket, imageUris: ids.slice(0, 201) }], options)).toThrow();
  });
});
describe('watermark semantics and preview revisions', () => {
  it.each([0, 75, 90])('transparency %s means one minus transparency', transparency => {
    expect(renderWatermark({ enabled: true, text: ' 仅用于办理申请 ', transparency, density: 'medium' })).toEqual({ text: '仅用于办理申请', opacity: 1 - transparency / 100, gap: 120 });
  });
  it.each(['sparse', 'medium', 'dense'] as const)('uses documented %s repeat spacing', density => {
    expect(renderWatermark({ enabled: true, text: '繁體中文 ABC', transparency: 75, density })?.gap).toBe(WATERMARK_GAP[density]);
  });
  it.each(['', '   ', 'a\nb', 'a\u0000b', 'a\u200bb', '字'.repeat(61)])('rejects invalid text %#', text => {
    expect(() => renderWatermark({ enabled: true, text, transparency: 75, density: 'medium' })).toThrow();
  });
  it('off never adds a mark and invalid density/transparency fail closed', () => {
    expect(renderWatermark({ enabled: false, text: '', transparency: 75, density: 'medium' })).toBeNull();
    expect(() => renderWatermark({ enabled: true, text: '中文', transparency: NaN, density: 'medium' })).toThrow();
    expect(() => renderWatermark({ enabled: true, text: '中文', transparency: 75, density: 'toString' as never })).toThrow();
  });
  it('cannot accept stale asynchronous preview completion after edit or lock', () => {
    const revision = new ExportRevision(); const old = revision.current(); revision.invalidate();
    expect(revision.accepts(old)).toBe(false); expect(revision.accepts(revision.current())).toBe(true);
  });
});
