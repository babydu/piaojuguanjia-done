package com.ticketkeeper.app.pdf

import android.graphics.*
import java.io.File
import java.util.Locale
import kotlin.math.ceil

/** Streams flattened pages: only one 240-DPI raster and one temporary JPEG exist at a time. */
internal class ExportRasterPdf(private val output: File, private val checkpoint: () -> Unit) {
  fun write(sizes: List<Pair<Float, Float>>, watermark: ExportWatermark, draw: (Int, Canvas) -> Unit): Int {
    if (sizes.size !in 1..200) throw ExportFailure("PDF_BUDGET")
    val offsets = mutableListOf(0L)
    val temp = File(output.parentFile, "raster-page.jpg")
    try {
      ExportOutput(output.outputStream(), checkpoint).use { stream ->
        fun text(value: String) = stream.write(value.toByteArray(Charsets.US_ASCII))
        fun obj(id: Int, body: () -> Unit) { offsets.add(stream.count); text("$id 0 obj\n"); body(); text("\nendobj\n") }
        text("%PDF-1.4\n")
        obj(1) { text("<< /Type /Catalog /Pages 2 0 R >>") }
        obj(2) { text("<< /Type /Pages /Count ${sizes.size} /Kids [${sizes.indices.joinToString(" ") { "${3 + it * 3} 0 R" }}] >>") }
        sizes.forEachIndexed { index, (width, height) ->
          checkpoint()
          val scale = 240f / 72f
          val w = ceil(width * scale).toInt(); val h = ceil(height * scale).toInt()
          if (w.toLong() * h > 16_000_000L) throw ExportFailure("PDF_BUDGET")
          val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
          try {
            val canvas = Canvas(bitmap); canvas.drawColor(Color.WHITE)
            canvas.save(); canvas.scale(scale, scale); draw(index, canvas); canvas.restore()
            checkpoint(); watermark.draw(canvas, w, h)
            ExportOutput(temp.outputStream(), checkpoint).use { if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it)) throw ExportFailure("RENDER") }
          } finally { bitmap.recycle() }
          val id = 3 + index * 3
          val commands = String.format(Locale.US, "q %.3f 0 0 %.3f 0 0 cm /Im Do Q", width, height)
          obj(id) { text(String.format(Locale.US, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %.3f %.3f] /Resources << /XObject << /Im %d 0 R >> >> /Contents %d 0 R >>", width, height, id + 1, id + 2)) }
          obj(id + 1) {
            text("<< /Type /XObject /Subtype /Image /Width $w /Height $h /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${temp.length()} >>\nstream\n")
            temp.inputStream().use { it.copyTo(stream, 64 * 1024) }; text("\nendstream")
          }
          obj(id + 2) { text("<< /Length ${commands.length} >>\nstream\n$commands\nendstream") }
          temp.delete()
        }
        val xref = stream.count
        text("xref\n0 ${offsets.size}\n0000000000 65535 f \n")
        offsets.drop(1).forEach { text(String.format(Locale.US, "%010d 00000 n \n", it)) }
        text("trailer\n<< /Size ${offsets.size} /Root 1 0 R >>\nstartxref\n$xref\n%%EOF\n")
      }
      return sizes.size
    } finally { temp.delete() }
  }
}
