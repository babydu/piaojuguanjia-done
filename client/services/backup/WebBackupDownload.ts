/** Web 端没有可分享的 file:// URI，必须通过浏览器 ObjectURL 触发下载。 */
export function downloadBackupInBrowser(fileName: string, payload: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('当前浏览器不支持备份文件下载');
  }
  const blob = new Blob([payload], { type: 'application/octet-stream' });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  try {
    anchor.href = objectUrl;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // 给浏览器足够时间读取 Blob；立即撤销会让部分浏览器丢失下载。
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}
