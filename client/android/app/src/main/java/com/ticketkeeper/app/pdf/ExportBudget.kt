package com.ticketkeeper.app.pdf

import java.io.OutputStream

internal object ExportBudget {
  const val SINGLE = 32L * 1024 * 1024
  const val TOTAL = 256L * 1024 * 1024
  fun images(format: String, count: Int) {
    if (count !in 0..(if (format == "pdf") 1000 else 50)) throw ExportFailure("IMAGE_BUDGET")
  }
  fun watermark(text: String, opacity: Double, gap: Double): Int {
    if (text.trim().isEmpty() || text.trim().codePointCount(0, text.trim().length) > 60 || text.codePoints().anyMatch { Character.isISOControl(it) || Character.getType(it) == Character.FORMAT.toInt() }) throw ExportFailure("WATERMARK")
    if (!opacity.isFinite() || opacity < 0.1 - 1e-9 || opacity > 1 || !gap.isFinite() || gap !in listOf(180.0, 120.0, 72.0)) throw ExportFailure("WATERMARK")
    return gap.toInt()
  }
}
internal class ExportOutput(private val output: OutputStream, private val checkpoint: () -> Unit = {}) : OutputStream() {
  var count = 0L; private set
  override fun write(value: Int) = write(byteArrayOf(value.toByte()))
  override fun write(bytes: ByteArray, offset: Int, length: Int) {
    if (count + length > ExportBudget.TOTAL) throw ExportFailure("OUTPUT_BUDGET")
    var position = offset
    while (position < offset + length) {
      checkpoint()
      val chunk = minOf(64 * 1024, offset + length - position)
      output.write(bytes, position, chunk); count += chunk; position += chunk
    }
  }
  override fun flush() = output.flush()
  override fun close() = output.close()
}
