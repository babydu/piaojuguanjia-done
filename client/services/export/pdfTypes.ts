export interface PdfTextElement {
  type: 'text';
  text: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  lineHeight?: number;
  color?: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  maxLines?: number;
}

export interface PdfImageElement {
  type: 'image';
  uri: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfLineElement {
  type: 'line';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color?: string;
  strokeWidth?: number;
}

export type PdfRenderElement = PdfTextElement | PdfImageElement | PdfLineElement;

export interface PdfRenderPage {
  width: number;
  height: number;
  elements: PdfRenderElement[];
}

export interface PdfWriteResult {
  uri: string;
  pageCount: number;
  byteSize: number;
}

/** Reject obvious layout errors before crossing the native bridge. */
export function validatePdfRenderPages(pages: PdfRenderPage[]): void {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error('PDF 页面不能为空');
  }
  if (pages.length > 200) {
    throw new Error('PDF 页面数量不能超过 200');
  }

  pages.forEach((page, index) => {
    if (!page || !Number.isInteger(page.width) || !Number.isInteger(page.height)) {
      throw new Error(`第 ${index + 1} 页宽高必须为正整数`);
    }
    if (page.width < 72 || page.width > 2000 || page.height < 72 || page.height > 2000) {
      throw new Error(`第 ${index + 1} 页宽高必须在 72-2000pt 之间`);
    }
    if (!Array.isArray(page.elements) || page.elements.length === 0 || page.elements.length > 500) {
      throw new Error(`第 ${index + 1} 页绘制元素数量必须为 1-500`);
    }
  });
}
