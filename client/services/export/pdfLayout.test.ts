import type { LocalTicket } from '@/services/local-storage/types';
import { buildPdfPages, DEFAULT_PDF_CONTENT, PDF_A4_HEIGHT, PDF_A4_WIDTH, wrapPdfText } from './pdfLayout';

const ticket = (overrides: Partial<LocalTicket> = {}): LocalTicket => ({
  id: 'ticket-1',
  title: '测试票据',
  summary: '分析摘要',
  ocrText: '识别文本',
  notes: '备注内容',
  isPrivate: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  images: [],
  tags: [],
  isCloudSynced: false,
  ...overrides,
});

const source = (item: LocalTicket, uris: string[] = []) => ({ ticket: item, imageUris: uris });

describe('PDF layout', () => {
  it('生成 A4 页面且默认不包含识别、摘要和备注', () => {
    const pages = buildPdfPages([source(ticket())], {
      content: DEFAULT_PDF_CONTENT,
      margin: 'standard',
      layout: 'auto',
    });
    expect(pages).toHaveLength(1);
    expect(pages[0].width).toBe(PDF_A4_WIDTH);
    expect(pages[0].height).toBe(PDF_A4_HEIGHT);
    const text = pages[0].elements.filter(element => element.type === 'text').map(element => element.text).join('\n');
    expect(text).toContain('测试票据');
    expect(text).not.toContain('识别文本');
    expect(text).not.toContain('分析摘要');
    expect(text).not.toContain('备注内容');
  });

  it('仅图片模式不输出票据标题', () => {
    const pages = buildPdfPages([source(ticket(), ['file:///a.jpg'])], {
      content: { images: true, basicInfo: false, ocrText: false, summary: false, notes: false },
      margin: 'compact',
      layout: 'auto',
    });
    const text = pages[0].elements.filter(element => element.type === 'text').map(element => element.text).join('\n');
    expect(text).not.toContain('测试票据');
    expect(pages[0].elements.some(element => element.type === 'image')).toBe(true);
  });

  it('证件排版将正反面放在同一页', () => {
    const pages = buildPdfPages([source(ticket(), ['file:///front.jpg', 'file:///back.jpg'])], {
      content: { ...DEFAULT_PDF_CONTENT, basicInfo: false },
      margin: 'standard',
      layout: 'id-card',
    });
    expect(pages).toHaveLength(1);
    expect(pages[0].elements.filter(element => element.type === 'image')).toHaveLength(2);
    const text = pages[0].elements.filter(element => element.type === 'text').map(element => element.text);
    expect(text).toContain('正面');
    expect(text).toContain('背面');
  });

  it('长文本自动分页且每页不超过 500 个元素', () => {
    const pages = buildPdfPages([source(ticket({ notes: '很长备注'.repeat(2000) }))], {
      content: { images: false, basicInfo: true, ocrText: false, summary: false, notes: true },
      margin: 'loose',
      layout: 'auto',
    });
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach(page => expect(page.elements.length).toBeLessThanOrEqual(500));
  });

  it('拒绝空内容和无图片的证件排版', () => {
    const options = { content: { images: false, basicInfo: false, ocrText: false, summary: false, notes: false }, margin: 'standard' as const, layout: 'auto' as const };
    expect(() => buildPdfPages([source(ticket())], options)).toThrow('至少选择一项');
    expect(() => buildPdfPages([source(ticket())], { ...options, content: { ...options.content, basicInfo: true }, layout: 'id-card' })).toThrow('需要包含票据图片');
  });

  it('按保守字体宽度换行，避免宽字符正文被原生截断', () => {
    expect(wrapPdfText('身份证正面', 50, 10)).toEqual(['身份证正', '面']);
    expect(wrapPdfText('abcdefghij', 30, 10).join('')).toBe('abcdefghij');
    expect(wrapPdfText('W'.repeat(20), 100, 10)).toEqual(['W'.repeat(9), 'W'.repeat(9), 'WW']);
  });

  it('在排版前限制累计文本和图片数量', () => {
    expect(() => buildPdfPages([source(ticket({ notes: '文'.repeat(500_001) }))], {
      ...optionsForBudget(),
    })).toThrow('总文本不能超过 500000');
    expect(() => buildPdfPages([source(ticket(), Array.from({ length: 1001 }, () => 'file:///image.jpg'))], {
      ...optionsForBudget(),
      content: { images: true, basicInfo: false, ocrText: false, summary: false, notes: false },
    })).toThrow('最多导出 1000 张票据图片');
  });
});

function optionsForBudget() {
  return {
    content: { images: false, basicInfo: false, ocrText: false, summary: false, notes: true },
    margin: 'standard' as const,
    layout: 'auto' as const,
  };
}
