import type { LocalTicket, TicketFieldDefinition } from '@/services/local-storage/types';
import { formatTicketAmount, getDisplayTicketFields } from '@/services/ticket-fields/ticketFields';
import { translate, type AppLanguage } from '@/i18n';
import type { PdfRenderElement, PdfRenderPage, PdfTextElement } from './pdfTypes';

export const PDF_A4_WIDTH = 595;
export const PDF_A4_HEIGHT = 842;
export const PDF_MAX_PAGES = 200;
export const PDF_MAX_TEXT_CHARS = 100_000;
export const PDF_MAX_TOTAL_TEXT_CHARS = 500_000;
export const PDF_MAX_IMAGES = 1000;
export const PDF_MAX_SINGLE_IMAGE_BYTES = 32 * 1024 * 1024;
export const PDF_MAX_TOTAL_IMAGE_BYTES = 256 * 1024 * 1024;

export type PdfMarginPreset = 'compact' | 'standard' | 'loose';
export type PdfLayoutMode = 'auto' | 'id-card' | 'single';

export interface PdfContentOptions {
  images: boolean;
  basicInfo: boolean;
  ocrText: boolean;
  summary: boolean;
  notes: boolean;
}

export interface PdfLayoutOptions {
  content: PdfContentOptions;
  margin: PdfMarginPreset;
  layout: PdfLayoutMode;
  pageNumbers?: boolean;
  fieldDefinitions?: TicketFieldDefinition[];
  /** 导出文案语言；缺省为简体中文，保持旧调用方行为。 */
  language?: AppLanguage;
}

export interface PdfTicketSource {
  ticket: LocalTicket;
  imageUris: string[];
}

export const DEFAULT_PDF_CONTENT: PdfContentOptions = {
  images: true,
  basicInfo: true,
  ocrText: false,
  summary: false,
  notes: false,
};

export const PDF_MARGINS: Record<PdfMarginPreset, number> = {
  compact: 28,
  standard: 40,
  loose: 56,
};

/** 在解析图片和换行前限制累计输入，避免 200 张票据的文本或图片集合无界膨胀。 */
export function validatePdfSourceBudget(
  sources: readonly PdfTicketSource[],
  content: PdfContentOptions,
): void {
  let textChars = 0;
  let imageCount = 0;
  const addText = (value: string | undefined) => {
    textChars += value?.length ?? 0;
  };

  for (const source of sources) {
    const { ticket } = source;
    imageCount += source.imageUris.length;
    if (imageCount > PDF_MAX_IMAGES) {
      throw new Error(`单次最多导出 ${PDF_MAX_IMAGES} 张票据图片`);
    }
    if (content.basicInfo) {
      addText(ticket.title || '未命名票据');
      addText(ticket.ticketDate ? `票据日期：${ticket.ticketDate}` : undefined);
      addText(ticket.expiryDate ? `到期日期：${ticket.expiryDate}` : undefined);
      addText(ticket.location ? `地点：${ticket.location}` : undefined);
      addText(ticket.collectionName ? `合集：${ticket.collectionName}` : undefined);
      const tagNames = ticket.tagRefs?.length ? ticket.tagRefs.map(tag => tag.name) : ticket.tags;
      if (tagNames.length > 0) addText(`标签：${tagNames.join('、')}`);
    }
    if (content.ocrText) addText(ticket.ocrText);
    if (content.summary) addText(ticket.summary);
    if (content.notes) addText(ticket.notes);
  }
  if (textChars > PDF_MAX_TOTAL_TEXT_CHARS) {
    throw new Error(`PDF 总文本不能超过 ${PDF_MAX_TOTAL_TEXT_CHARS} 个字符，请减少导出内容`);
  }
}

const COLORS = {
  text: '#111827',
  secondary: '#4B5563',
  muted: '#6B7280',
  line: '#D1D5DB',
  heading: '#1F2937',
};

function cleanText(value: string): string {
  if (value.length > PDF_MAX_TEXT_CHARS) throw new Error(`PDF 单段文本不能超过 ${PDF_MAX_TEXT_CHARS} 个字符`);
  let cleaned = '';
  for (const char of value.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')) {
    const code = char.charCodeAt(0);
    if ((code < 32 && code !== 9 && code !== 10) || code === 127) continue;
    cleaned += char;
  }
  return cleaned.trim();
}

function characterWidth(char: string, fontSize: number): number {
  // 采用保守宽度，给 Android 字体度量留余量，避免原生二次换行后被 maxLines 静默截断。
  if (/\s/.test(char)) return fontSize * 0.4;
  if (/[A-Z]/.test(char)) return fontSize * 1.05;
  if (/\d/.test(char)) return fontSize * 0.7;
  if ((char.codePointAt(0) ?? 0) >= 0x2e80) return fontSize * 1.1;
  return fontSize * 0.8;
}

function wrapLine(line: string, width: number, fontSize: number): string[] {
  if (!line) return [''];
  const result: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const char of line) {
    const nextWidth = characterWidth(char, fontSize);
    if (current && currentWidth + nextWidth > width) {
      result.push(current);
      current = char;
      currentWidth = nextWidth;
    } else {
      current += char;
      currentWidth += nextWidth;
    }
  }
  if (current) result.push(current);
  return result;
}

export function wrapPdfText(text: string, width: number, fontSize: number): string[] {
  return cleanText(text)
    .split('\n')
    .flatMap(line => wrapLine(line, width, fontSize));
}

class PdfLayoutBuilder {
  readonly pages: PdfRenderPage[] = [];
  private page: PdfRenderPage | null = null;
  private y = 0;
  private readonly left: number;
  private readonly right: number;
  private readonly bottom: number;
  private hasContent = false;

  constructor(private readonly margin: number) {
    this.left = margin;
    this.right = PDF_A4_WIDTH - margin;
    this.bottom = PDF_A4_HEIGHT - margin;
  }

  get contentWidth(): number {
    return this.right - this.left;
  }

  get currentY(): number {
    return this.y;
  }

  moveTo(y: number): void {
    if (!Number.isFinite(y) || y < this.margin || y > this.bottom) throw new Error('PDF 布局位置无效');
    this.y = y;
  }

  get pageHasContent(): boolean {
    return this.hasContent;
  }

  private ensurePage(): void {
    if (this.page) return;
    if (this.pages.length >= PDF_MAX_PAGES) throw new Error(`PDF 最多支持 ${PDF_MAX_PAGES} 页，请减少导出内容或缩短文本`);
    this.page = { width: PDF_A4_WIDTH, height: PDF_A4_HEIGHT, elements: [] };
    this.pages.push(this.page);
    this.y = this.margin;
    this.hasContent = false;
  }

  newPage(): void {
    if (!this.page || this.hasContent) {
      this.page = null;
      this.ensurePage();
    }
  }

  ensureSpace(height: number): void {
    if (!Number.isFinite(height) || height < 0) throw new Error('PDF 布局高度无效');
    this.ensurePage();
    if (this.hasContent && this.y + height > this.bottom) this.newPage();
  }

  add(element: PdfRenderElement, height: number): void {
    this.ensurePage();
    if (!this.page) throw new Error('PDF 页面创建失败');
    if (this.page.elements.length >= 500) this.newPage();
    if (!this.page) throw new Error('PDF 页面创建失败');
    this.page.elements.push(element);
    this.y += height;
    this.hasContent = true;
  }

  text(
    text: string,
    options: {
      fontSize?: number;
      lineHeight?: number;
      color?: string;
      bold?: boolean;
      align?: PdfTextElement['align'];
      width?: number;
      gapAfter?: number;
      keepTogether?: boolean;
    } = {},
  ): void {
    const fontSize = options.fontSize ?? 10;
    const lineHeight = options.lineHeight ?? fontSize * 1.45;
    const width = options.width ?? this.contentWidth;
    const lines = wrapPdfText(text, width, fontSize);
    if (lines.length === 0) return;
    if (options.keepTogether) this.ensureSpace(lines.length * lineHeight);
    for (const line of lines) {
      this.ensureSpace(lineHeight);
      this.add({
        type: 'text',
        text: line,
        x: this.left,
        y: this.y,
        width,
        fontSize,
        lineHeight,
        color: options.color ?? COLORS.text,
        bold: options.bold,
        align: options.align,
        maxLines: 1,
      }, lineHeight);
    }
    if (options.gapAfter) this.y += options.gapAfter;
  }

  line(gapAfter = 0): void {
    this.ensureSpace(1);
    this.add({
      type: 'line',
      x1: this.left,
      y1: this.y,
      x2: this.right,
      y2: this.y,
      color: COLORS.line,
      strokeWidth: 0.7,
    }, 1);
    this.y += gapAfter;
  }

  image(uri: string, width: number, height: number, gapAfter = 12): void {
    if (!uri) throw new Error('PDF 图片路径为空');
    this.ensureSpace(height);
    const x = this.left + (this.contentWidth - width) / 2;
    this.add({ type: 'image', uri, x, y: this.y, width, height }, height);
    this.y += gapAfter;
  }

  finish(pageNumbers = true, language: AppLanguage = 'zh-CN'): PdfRenderPage[] {
    if (!pageNumbers) return this.pages;
    const total = this.pages.length;
    this.pages.forEach((page, index) => {
      if (page.elements.length >= 500) return;
      page.elements.push({
        type: 'text',
        text: translate(language, '第 {current} / {total} 页', { current: index + 1, total }),
        x: PDF_A4_WIDTH - this.margin - 90,
        y: PDF_A4_HEIGHT - this.margin + 6,
        width: 90,
        fontSize: 8,
        lineHeight: 10,
        color: COLORS.muted,
        align: 'right',
        maxLines: 1,
      });
    });
    return this.pages;
  }
}

function addBasicInfo(
  builder: PdfLayoutBuilder,
  ticket: LocalTicket,
  definitions: TicketFieldDefinition[] = [],
  language: AppLanguage = 'zh-CN',
): void {
  const tr = (key: string) => translate(language, key);
  const separator = language === 'en' ? ': ' : '：';
  const tagSeparator = language === 'en' ? ', ' : '、';
  builder.text(ticket.title || tr('未命名票据'), { fontSize: 17, lineHeight: 23, bold: true, gapAfter: 7, keepTogether: true });
  const fields: string[] = [];
  if (ticket.ticketDate) fields.push(`${tr('票据日期')}${separator}${ticket.ticketDate}`);
  if (ticket.expiryDate) fields.push(`${tr('到期日期')}${separator}${ticket.expiryDate}`);
  const money = formatTicketAmount(ticket.amount, ticket.currency);
  if (money) fields.push(`${tr('金额')}${separator}${money}`);
  for (const field of getDisplayTicketFields(ticket.customFields, definitions)) {
    const name = field.name === '历史字段' ? tr('历史字段') : field.name;
    fields.push(`${name}${separator}${field.value}`);
  }
  if (ticket.location) fields.push(`${tr('地点')}${separator}${ticket.location}`);
  if (ticket.collectionName) fields.push(`${tr('合集')}${separator}${ticket.collectionName}`);
  const tagNames = ticket.tagRefs?.length ? ticket.tagRefs.map(tag => tag.name) : ticket.tags;
  if (tagNames.length > 0) fields.push(`${tr('标签')}${separator}${tagNames.join(tagSeparator)}`);
  if (fields.length > 0) {
    builder.text(fields.join('\n'), { fontSize: 10, lineHeight: 15, color: COLORS.secondary, gapAfter: 10 });
  }
}

function addOptionalText(
  builder: PdfLayoutBuilder,
  ticket: LocalTicket,
  content: PdfContentOptions,
  language: AppLanguage = 'zh-CN',
): void {
  if (content.ocrText) addTextSection(builder, translate(language, '识别文本'), ticket.ocrText);
  if (content.summary) addTextSection(builder, translate(language, '分析摘要'), ticket.summary);
  if (content.notes) addTextSection(builder, translate(language, '备注'), ticket.notes);
}

function addTextSection(builder: PdfLayoutBuilder, title: string, value: string | undefined): void {
  const text = cleanText(value ?? '');
  if (!text) return;
  builder.text(title, { fontSize: 11, lineHeight: 16, bold: true, color: COLORS.heading, gapAfter: 4, keepTogether: true });
  builder.text(text, { fontSize: 10, lineHeight: 15, gapAfter: 12 });
}
function addImageFlow(builder: PdfLayoutBuilder, source: PdfTicketSource, startIndex = 0): void {
  const height = Math.min(340, builder.contentWidth * 0.72);
  source.imageUris.slice(startIndex).forEach((uri, index) => {
    builder.ensureSpace(Math.min(150, height));
    builder.image(uri, builder.contentWidth, height, index === source.imageUris.length - startIndex - 1 ? 14 : 18);
  });
}

function buildAutoPages(sources: PdfTicketSource[], options: PdfLayoutOptions): PdfRenderPage[] {
  const builder = new PdfLayoutBuilder(PDF_MARGINS[options.margin]);
  sources.forEach(source => {
    if (builder.pageHasContent) {
      builder.ensureSpace(28);
      builder.line(14);
    }
    if (options.content.basicInfo) addBasicInfo(builder, source.ticket, options.fieldDefinitions, options.language);
    if (options.content.images) addImageFlow(builder, source);
    addOptionalText(builder, source.ticket, options.content, options.language);
  });
  return builder.finish(options.pageNumbers, options.language);
}

function addIdCardImage(
  builder: PdfLayoutBuilder,
  uri: string | undefined,
  x: number,
  y: number,
  width: number,
  height: number,
  label: string,
  language: AppLanguage = 'zh-CN',
): void {
  if (uri) {
    builder.add({ type: 'image', uri, x, y, width, height }, 0);
  } else {
    builder.add({
      type: 'text',
      text: translate(language, '未提供图片'),
      x,
      y: y + height / 2 - 6,
      width,
      fontSize: 10,
      lineHeight: 14,
      color: COLORS.muted,
      align: 'center',
      maxLines: 1,
    }, 0);
  }
  const borderElements: PdfRenderElement[] = [
    { type: 'line', x1: x, y1: y, x2: x + width, y2: y, color: COLORS.line, strokeWidth: 0.8 },
    { type: 'line', x1: x, y1: y + height, x2: x + width, y2: y + height, color: COLORS.line, strokeWidth: 0.8 },
    { type: 'line', x1: x, y1: y, x2: x, y2: y + height, color: COLORS.line, strokeWidth: 0.8 },
    { type: 'line', x1: x + width, y1: y, x2: x + width, y2: y + height, color: COLORS.line, strokeWidth: 0.8 },
  ];
  borderElements.forEach(element => builder.add(element, 0));
  builder.add({
    type: 'text',
    text: label,
    x,
    y: y + height + 6,
    width,
    fontSize: 9,
    lineHeight: 12,
    color: COLORS.secondary,
    align: 'center',
    maxLines: 1,
  }, 0);
}

function buildIdCardPages(sources: PdfTicketSource[], options: PdfLayoutOptions): PdfRenderPage[] {
  const builder = new PdfLayoutBuilder(PDF_MARGINS[options.margin]);
  sources.forEach(source => {
    builder.newPage();
    if (options.content.basicInfo) addBasicInfo(builder, source.ticket, options.fieldDefinitions, options.language);
    const gap = 16;
    const width = (builder.contentWidth - gap) / 2;
    const height = Math.min(300, width * 1.32);
    // 先为图片、标签和后续文字预留空间，避免超长基本信息把证件框推到页面外。
    builder.ensureSpace(height + 120);
    const y = Math.max(builder.currentY + 18, PDF_A4_HEIGHT * 0.28);
    builder.moveTo(y);
    const left = PDF_MARGINS[options.margin];
    addIdCardImage(builder, source.imageUris[0], left, y, width, height, translate(options.language ?? 'zh-CN', '正面'), options.language);
    addIdCardImage(builder, source.imageUris[1], left + width + gap, y, width, height, translate(options.language ?? 'zh-CN', '背面'), options.language);
    builder.moveTo(y + height + 30);
    addOptionalText(builder, source.ticket, options.content, options.language);
    if (source.imageUris.length > 2) {
      addTextSection(
        builder,
        translate(options.language ?? 'zh-CN', '其他票据图片'),
        translate(options.language ?? 'zh-CN', '另有 {count} 张图片，将在下方继续排版。', { count: source.imageUris.length - 2 }),
      );
      addImageFlow(builder, source, 2);
    }
  });
  return builder.finish(options.pageNumbers, options.language);
}

function buildSinglePages(sources: PdfTicketSource[], options: PdfLayoutOptions): PdfRenderPage[] {
  const margin = PDF_MARGINS[options.margin];
  const pages: PdfRenderPage[] = [];
  sources.forEach(source => {
    if (options.content.images) source.imageUris.forEach(uri => pages.push({
      width: PDF_A4_WIDTH, height: PDF_A4_HEIGHT,
      elements: [{ type: 'image', uri, x: margin, y: margin, width: PDF_A4_WIDTH - 2 * margin, height: PDF_A4_HEIGHT - 2 * margin }],
    }));
    if (options.content.basicInfo || options.content.ocrText || options.content.summary || options.content.notes) {
      pages.push(...buildAutoPages([{ ...source, imageUris: [] }], { ...options, content: { ...options.content, images: false } }));
    }
  });
  return pages;
}

export function buildPdfPages(sources: PdfTicketSource[], options: PdfLayoutOptions): PdfRenderPage[] {
  if (!Array.isArray(sources) || sources.length === 0) throw new Error('请至少选择一张票据');
  if (sources.length > 200) throw new Error('单次最多导出 200 张票据');
  if (!Object.values(options.content).some(Boolean)) throw new Error('请至少选择一项导出内容');
  validatePdfSourceBudget(sources, options.content);
  if (options.layout === 'id-card' && !options.content.images) {
    throw new Error('证件正反面排版需要包含票据图片');
  }
  const pages = options.layout === 'id-card'
    ? buildIdCardPages(sources, options)
    : options.layout === 'single' ? buildSinglePages(sources, options) : buildAutoPages(sources, options);
  if (pages.length === 0) throw new Error('没有可导出的内容');
  if (pages.length > 200) throw new Error('PDF 超过 200 页，请减少导出内容或票据数量');
  return pages;
}
