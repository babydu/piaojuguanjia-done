import { NativeModules, Platform } from 'react-native';

import { validatePdfRenderPages } from './pdfTypes';
import type { PdfRenderPage, PdfWriteResult } from './pdfTypes';

/** Write a JS-laid-out PDF into the Android app cache. */
export async function writePdf(fileName: string, pages: PdfRenderPage[]): Promise<PdfWriteResult> {
  if (Platform.OS !== 'android') {
    throw new Error('本地 PDF 写入仅支持 Android');
  }
  if (typeof fileName !== 'string' || fileName.trim().length === 0) {
    throw new Error('PDF 文件名不能为空');
  }
  validatePdfRenderPages(pages);

  const nativeWriter = NativeModules.TicketKeeperPdf;
  if (!nativeWriter || typeof nativeWriter.writePdf !== 'function') {
    throw new Error('本地 PDF 写入模块不可用，请重新构建 Android 应用');
  }
  return nativeWriter.writePdf(fileName, pages);
}
