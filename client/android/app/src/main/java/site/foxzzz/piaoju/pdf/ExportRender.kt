package com.ticketkeeper.app.pdf

import android.content.Context
import android.graphics.*
import android.graphics.pdf.PdfRenderer
import android.media.ExifInterface
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.io.FileOutputStream
import kotlin.math.*

internal class ExportFailure(val reason: String) : Exception(reason)

/** Only fixed stages/codes cross the bridge; never attach a cause, path, text or native stack. */
internal inline fun <T> exportStage(stage: String, action: () -> T): T = try { action() }
catch (error: ExportFailure) { throw error }
catch (_: OutOfMemoryError) { throw ExportFailure("MEMORY") }
catch (error: PdfDocumentModule.PdfExportException) { throw ExportFailure(error.code) }
catch (_: ClassCastException) { throw ExportFailure("${stage}_TYPE") }
catch (_: IllegalArgumentException) { throw ExportFailure("${stage}_TYPE") }
catch (_: java.io.IOException) { throw ExportFailure("${stage}_IO") }
catch (_: Throwable) { throw ExportFailure("${stage}_FAILED") }
internal data class ExportWatermark(val text: String, val opacity: Double, val gap: Int) {
  fun draw(canvas: Canvas, width: Int, height: Int) {
    val scale = min(width, height) / 595f
    val extent = hypot(width.toDouble(), height.toDouble()).toFloat() / scale
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.rgb(85, 85, 85); alpha = (opacity * 255).roundToInt(); textSize = 18f; typeface = Typeface.DEFAULT
    }
    canvas.save()
    try {
      canvas.translate(width / 2f, height / 2f); canvas.scale(scale, scale); canvas.rotate(-30f)
      val stepX = paint.measureText(text) + gap
      var y = -extent
      while (y <= extent) {
        var x = -extent
        while (x <= extent) { canvas.drawText(text, x, y, paint); x += stepX }
        y += gap
      }
    } finally { canvas.restore() }
  }
  companion object {
    fun fromJson(map: org.json.JSONObject?): ExportWatermark? {
      if (map == null) return null
      val text = map.opt("text") as? String ?: throw ExportFailure("WATERMARK")
      val opacity = (map.opt("opacity") as? Number)?.toDouble() ?: throw ExportFailure("WATERMARK")
      val gap = (map.opt("gap") as? Number)?.toDouble() ?: throw ExportFailure("WATERMARK")
      return ExportWatermark(text.trim(), opacity, ExportBudget.watermark(text, opacity, gap))
    }
    fun parse(map: ReadableMap?): ExportWatermark? {
      if (map == null) return null
      val raw = map.getString("text") ?: throw ExportFailure("WATERMARK")
      val text = raw.trim()
      if (text.isEmpty() || text.codePointCount(0, text.length) > 60 || raw.codePoints().anyMatch { Character.isISOControl(it) || Character.getType(it) == Character.FORMAT.toInt() }) throw ExportFailure("WATERMARK")
      try {
        val opacity = map.getDouble("opacity")
        val gap = ExportBudget.watermark(raw, opacity, map.getDouble("gap"))
        return ExportWatermark(text, opacity, gap)
      } catch (_: Exception) { throw ExportFailure("WATERMARK") }
    }
  }
}

internal object ExportRender {
  const val MAX_PIXELS = 16_000_000L
  private fun open(context: Context, uri: Uri) = context.contentResolver.openInputStream(uri) ?: throw ExportFailure("SOURCE")
  fun probe(context: Context, uri: Uri) {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    open(context, uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || bounds.outWidth.toLong() * bounds.outHeight > MAX_PIXELS) throw ExportFailure("IMAGE_BUDGET")
  }
  fun jpeg(context: Context, uri: Uri, output: File, watermark: ExportWatermark?, checkpoint: () -> Unit) {
    checkpoint()
    probe(context, uri)
    val orientation = try { open(context, uri).use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) } } catch (_: java.io.IOException) { 1 }
    val decoded = open(context, uri).use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.ARGB_8888 }) } ?: throw ExportFailure("SOURCE")
    var rendered: Bitmap? = null
    try {
      checkpoint()
      val matrix = Matrix().apply {
        when (orientation) {
          2 -> setScale(-1f, 1f)
          3 -> setRotate(180f)
          4 -> setScale(1f, -1f)
          5 -> { setRotate(90f); postScale(-1f, 1f) }
          6 -> setRotate(90f)
          7 -> { setRotate(-90f); postScale(-1f, 1f) }
          8 -> setRotate(-90f)
        }
      }
      val rect = RectF(0f, 0f, decoded.width.toFloat(), decoded.height.toFloat())
      matrix.mapRect(rect); matrix.postTranslate(-rect.left, -rect.top)
      val bitmap = Bitmap.createBitmap(rect.width().roundToInt(), rect.height().roundToInt(), Bitmap.Config.ARGB_8888)
      rendered = bitmap
      val canvas = Canvas(bitmap); canvas.drawColor(Color.WHITE)
      canvas.drawBitmap(decoded, matrix, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
      watermark?.draw(canvas, bitmap.width, bitmap.height)
      checkpoint()
      ExportOutput(FileOutputStream(output), checkpoint).use { if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it)) throw ExportFailure("RENDER") }
      checkpoint()
    } finally { rendered?.recycle(); decoded.recycle() }
  }
  fun preview(source: File, index: Int, output: File, checkpoint: () -> Unit = {}) {
    var bitmap: Bitmap? = null
    try {
      if (source.extension == "pdf") {
        ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
          PdfRenderer(descriptor).use { renderer ->
            if (index !in 0 until renderer.pageCount) throw ExportFailure("PREVIEW")
            renderer.openPage(index).use { page ->
              val scale = min(1000f / page.width, 1400f / page.height)
              bitmap = Bitmap.createBitmap(max(1, (page.width * scale).roundToInt()), max(1, (page.height * scale).roundToInt()), Bitmap.Config.ARGB_8888)
              Canvas(bitmap!!).drawColor(Color.WHITE)
              page.render(bitmap!!, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            }
          }
        }
      } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeFile(source.path, bounds)
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / sample > 1400) sample *= 2
        bitmap = BitmapFactory.decodeFile(source.path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: throw ExportFailure("PREVIEW")
      }
      ExportOutput(FileOutputStream(output), checkpoint).use { if (!bitmap!!.compress(Bitmap.CompressFormat.JPEG, 95, it)) throw ExportFailure("PREVIEW") }
      checkpoint()
    } catch (error: Throwable) { output.delete(); throw error }
    finally { bitmap?.recycle() }
  }
}
