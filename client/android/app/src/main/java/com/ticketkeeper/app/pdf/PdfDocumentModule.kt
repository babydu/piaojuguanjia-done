package com.ticketkeeper.app.pdf

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.media.ExifInterface
import android.net.Uri
import android.text.Layout
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

class PdfDocumentModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod(isBlockingSynchronousMethod = false)
  fun writePdf(fileName: String, pages: ReadableArray, promise: Promise) {
    try {
      val worker = Thread({
        var temporaryFile: File? = null
        var document: PdfDocument? = null
        try {
          val request = validateRequest(fileName, pages)
          val outputDirectory = prepareOutputDirectory()
          val outputFile = resolveOutputFile(outputDirectory, fileName)
          synchronized(OUTPUT_LOCK) {
            if (outputFile.exists()) {
              throw PdfExportException("ERR_PDF_EXISTS", "PDF 文件已存在，请更换文件名")
            }
          }

          val tempFile = File.createTempFile("pdf-export-", ".tmp", outputDirectory)
          temporaryFile = tempFile
          val pdfDocument = PdfDocument()
          document = pdfDocument

          request.pages.forEach { page ->
            val pageInfo = PdfDocument.PageInfo.Builder(
              page.width.roundToInt(),
              page.height.roundToInt(),
              1,
            ).create()
            val pdfPage = pdfDocument.startPage(pageInfo)
            try {
              drawPage(pdfPage.canvas, page)
            } finally {
              pdfDocument.finishPage(pdfPage)
            }
          }

          FileOutputStream(tempFile).use { output -> pdfDocument.writeTo(output) }
          if (!tempFile.isFile || tempFile.length() <= 0L) {
            throw PdfExportException("ERR_PDF_EMPTY", "PDF 内容为空，请检查页面数据")
          }
          val byteSize = tempFile.length()

          synchronized(OUTPUT_LOCK) {
            if (outputFile.exists()) {
              throw PdfExportException("ERR_PDF_EXISTS", "PDF 文件已存在，请更换文件名")
            }
            if (!tempFile.renameTo(outputFile)) {
              throw PdfExportException("ERR_PDF_RENAME", "PDF 保存失败，请检查存储空间后重试")
            }
          }

          val result: WritableMap = Arguments.createMap()
          result.putString("uri", Uri.fromFile(outputFile).toString())
          result.putInt("pageCount", request.pages.size)
          result.putDouble("byteSize", byteSize.toDouble())
          resolveSafely(promise, result)
        } catch (error: PdfExportException) {
          rejectSafely(promise, error.code, error.message ?: "PDF 写入失败")
        } catch (_: OutOfMemoryError) {
          rejectSafely(promise, "ERR_PDF_MEMORY", "PDF 图片或页面占用内存过大，请减少内容后重试")
        } catch (_: Throwable) {
          rejectSafely(promise, "ERR_PDF_WRITE", "PDF 写入失败，请检查页面数据或存储空间后重试")
        } finally {
          closeSafely(document)
          temporaryFile?.let { file -> deleteSafely(file) }
        }
      }, "TicketKeeperPdf")
      worker.isDaemon = true
      worker.start()
    } catch (_: Throwable) {
      rejectSafely(promise, "ERR_PDF_START", "无法启动 PDF 写入任务，请重试")
    }
  }

  /** Watermarked pages are flattened before entering PdfDocument: no unmarked image is embedded. */
  internal fun writeExportPdf(output: File, pages: ReadableArray, watermark: ExportWatermark?, checkpoint: () -> Unit): Int {
    val request = validateRequest(output.name, pages)
    if (watermark != null) return ExportRasterPdf(output, checkpoint).write(request.pages.map { it.width to it.height }, watermark) { index, canvas -> drawPage(canvas, request.pages[index]) }
    val document = PdfDocument()
    try {
      request.pages.forEachIndexed { index, data ->
        checkpoint()
        val page = document.startPage(PdfDocument.PageInfo.Builder(data.width.roundToInt(), data.height.roundToInt(), index + 1).create())
        try { drawPage(page.canvas, data) } finally { document.finishPage(page) }
      }
      checkpoint()
      ExportOutput(FileOutputStream(output), checkpoint).use { document.writeTo(it) }
    } finally { document.close() }
    checkpoint()
    return request.pages.size
  }

  private fun validateRequest(fileName: String, pages: ReadableArray): PdfRequest {
    if (fileName.length !in 1..120 || !FILE_NAME_PATTERN.matches(fileName)) {
      throw PdfExportException(
        "ERR_PDF_FILE_NAME",
        "文件名须为 1-120 位字母、数字、点、下划线或连字符，且以 .pdf 结尾",
      )
    }
    if (pages.size() !in 1..MAX_PAGES) {
      throw PdfExportException("ERR_PDF_PAGES", "PDF 页面数量须为 1-200")
    }

    val validatedPages = (0 until pages.size()).map { pageIndex ->
      val page = pages.getMap(pageIndex)
        ?: throw PdfExportException("ERR_PDF_PAGE", "第 ${pageIndex + 1} 页数据无效")
      val width = requiredDouble(page, "width", "第 ${pageIndex + 1} 页宽度")
      val height = requiredDouble(page, "height", "第 ${pageIndex + 1} 页高度")
      if (width !in MIN_PAGE_SIDE..MAX_PAGE_SIDE || height !in MIN_PAGE_SIDE..MAX_PAGE_SIDE) {
        throw PdfExportException("ERR_PDF_PAGE", "第 ${pageIndex + 1} 页宽高须为 72-2000pt")
      }
      if (!page.hasKey("elements") || page.isNull("elements")) {
        throw PdfExportException("ERR_PDF_ELEMENTS", "第 ${pageIndex + 1} 页缺少绘制元素")
      }
      val elements = page.getArray("elements")
        ?: throw PdfExportException("ERR_PDF_ELEMENTS", "第 ${pageIndex + 1} 页绘制元素无效")
      if (elements.size() !in 1..MAX_ELEMENTS) {
        throw PdfExportException("ERR_PDF_ELEMENTS", "每页绘制元素数量须为 1-500")
      }

      PdfPageData(
        width = toFiniteFloat(width, "第 ${pageIndex + 1} 页宽度"),
        height = toFiniteFloat(height, "第 ${pageIndex + 1} 页高度"),
        elements = (0 until elements.size()).map { elementIndex ->
          validateElement(elements.getMap(elementIndex), pageIndex + 1, elementIndex + 1)
        },
      )
    }
    return PdfRequest(validatedPages)
  }

  private fun validateElement(element: ReadableMap?, pageNumber: Int, elementNumber: Int): ElementData {
    val location = "第 $pageNumber 页第 $elementNumber 个元素"
    if (element == null) {
      throw PdfExportException("ERR_PDF_ELEMENT", "$location 数据无效")
    }
    return when (element.getString("type")) {
      "text" -> validateText(element, location)
      "image" -> validateImage(element, location)
      "line" -> validateLine(element, location)
      else -> throw PdfExportException("ERR_PDF_ELEMENT", "$location 类型无效")
    }
  }

  private fun validateText(element: ReadableMap, location: String): ElementData.Text {
    val text = element.getString("text")
      ?: throw PdfExportException("ERR_PDF_TEXT", "$location 缺少文本")
    if (text.length > MAX_TEXT_LENGTH) {
      throw PdfExportException("ERR_PDF_TEXT", "单个文本元素最多 50000 字符")
    }
    val fontSize = requiredDouble(element, "fontSize", "$location 字号")
    if (fontSize !in MIN_FONT_SIZE..MAX_FONT_SIZE) {
      throw PdfExportException("ERR_PDF_TEXT", "文本字号须为 8-72pt")
    }
    val lineHeight = optionalDouble(element, "lineHeight", fontSize, location)
    if (element.hasKey("lineHeight") && !element.isNull("lineHeight") &&
      (lineHeight < MIN_LINE_HEIGHT || lineHeight > MAX_LINE_HEIGHT)
    ) {
      throw PdfExportException("ERR_PDF_TEXT", "文本行高须为 9-100pt")
    }
    val maxLines = optionalDouble(element, "maxLines", -1.0, location)
    if (element.hasKey("maxLines") && !element.isNull("maxLines") &&
      (maxLines < 1 || maxLines > 100 || maxLines % 1.0 != 0.0)
    ) {
      throw PdfExportException("ERR_PDF_TEXT", "文本最大行数须为 1-100 的整数")
    }
    val align = when (optionalString(element, "align", "left")) {
      "left" -> Layout.Alignment.ALIGN_NORMAL
      "center" -> Layout.Alignment.ALIGN_CENTER
      "right" -> Layout.Alignment.ALIGN_OPPOSITE
      else -> throw PdfExportException("ERR_PDF_TEXT", "文本对齐方式无效")
    }

    return ElementData.Text(
      text = text,
      x = requiredCoordinate(element, "x", location),
      y = requiredCoordinate(element, "y", location),
      width = requiredSize(element, "width", location),
      fontSize = toFiniteFloat(fontSize, "$location 字号"),
      lineHeight = if (element.hasKey("lineHeight") && !element.isNull("lineHeight")) {
        toFiniteFloat(lineHeight, "$location 行高")
      } else {
        null
      },
      color = optionalColor(element, "color", location) ?: Color.BLACK,
      bold = optionalBoolean(element, "bold", false),
      align = align,
      maxLines = if (maxLines >= 1) maxLines.toInt() else null,
    )
  }

  private fun validateImage(element: ReadableMap, location: String): ElementData.Image {
    val imageUri = element.getString("uri")
      ?: throw PdfExportException("ERR_PDF_IMAGE_URI", "$location 缺少图片 URI")
    val uri = try {
      Uri.parse(imageUri)
    } catch (_: Throwable) {
      throw PdfExportException("ERR_PDF_IMAGE_URI", "$location 图片 URI 无效")
    }
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    if (imageUri.isEmpty() || (scheme != "file" && scheme != "content") ||
      uri.path.isNullOrEmpty() || (scheme == "content" && uri.authority.isNullOrEmpty())
    ) {
      throw PdfExportException("ERR_PDF_IMAGE_URI", "$location 仅支持有效的 file:// 或 content:// 图片 URI")
    }
    return ElementData.Image(
      uri = uri,
      x = requiredCoordinate(element, "x", location),
      y = requiredCoordinate(element, "y", location),
      width = requiredSize(element, "width", location),
      height = requiredSize(element, "height", location),
    )
  }

  private fun validateLine(element: ReadableMap, location: String): ElementData.Line =
    ElementData.Line(
      x1 = requiredCoordinate(element, "x1", location),
      y1 = requiredCoordinate(element, "y1", location),
      x2 = requiredCoordinate(element, "x2", location),
      y2 = requiredCoordinate(element, "y2", location),
      color = optionalColor(element, "color", location) ?: Color.BLACK,
      strokeWidth = toFiniteFloat(
        optionalDouble(element, "strokeWidth", DEFAULT_STROKE_WIDTH, location),
        "$location 线宽",
      ).also { value ->
        if (value < 0f) throw PdfExportException("ERR_PDF_LINE", "线条宽度不能为负数")
      },
    )

  private fun requiredDouble(map: ReadableMap, key: String, location: String): Double {
    if (!map.hasKey(key) || map.isNull(key)) {
      throw PdfExportException("ERR_PDF_DATA", "$location 缺少 $key")
    }
    val value = map.getDouble(key)
    if (!value.isFinite() || !value.toFloat().isFinite()) {
      throw PdfExportException("ERR_PDF_DATA", "$location 的 $key 必须为有限数值")
    }
    return value
  }

  private fun optionalDouble(map: ReadableMap, key: String, default: Double, location: String): Double =
    if (!map.hasKey(key) || map.isNull(key)) default else requiredDouble(map, key, location)

  private fun requiredCoordinate(map: ReadableMap, key: String, location: String): Float =
    toFiniteFloat(requiredDouble(map, key, location), "$location 坐标")

  private fun requiredSize(map: ReadableMap, key: String, location: String): Float =
    toFiniteFloat(requiredDouble(map, key, location), "$location 尺寸").also { value ->
      if (value < 0f) throw PdfExportException("ERR_PDF_DATA", "$location 的 $key 不能为负数")
    }

  private fun toFiniteFloat(value: Double, location: String): Float {
    if (!value.isFinite() || !value.toFloat().isFinite()) {
      throw PdfExportException("ERR_PDF_DATA", "$location 必须为有限数值")
    }
    return value.toFloat()
  }

  private fun optionalString(map: ReadableMap, key: String, default: String): String =
    if (!map.hasKey(key) || map.isNull(key)) default else map.getString(key) ?: default

  private fun optionalBoolean(map: ReadableMap, key: String, default: Boolean): Boolean =
    if (!map.hasKey(key) || map.isNull(key)) default else map.getBoolean(key)

  private fun optionalColor(map: ReadableMap, key: String, location: String): Int? {
    if (!map.hasKey(key) || map.isNull(key)) return null
    val value = map.getString(key)
      ?: throw PdfExportException("ERR_PDF_COLOR", "$location 颜色格式无效")
    if (!COLOR_PATTERN.matches(value)) {
      throw PdfExportException("ERR_PDF_COLOR", "颜色仅支持 #RRGGBB 或 #AARRGGBB")
    }
    return Color.parseColor(value)
  }

  private fun prepareOutputDirectory(): File {
    val directory = File(reactApplicationContext.cacheDir, OUTPUT_DIRECTORY)
    try {
      if (!directory.exists() && !directory.mkdirs()) {
        throw PdfExportException("ERR_PDF_OUTPUT", "无法创建 PDF 输出目录")
      }
      if (!directory.isDirectory) {
        throw PdfExportException("ERR_PDF_OUTPUT", "PDF 输出目录不可用")
      }
      val canonical = directory.canonicalFile
      val staleBefore = System.currentTimeMillis() - 5 * 60 * 1000L
      canonical.listFiles()?.forEach { file ->
        if (file.name.endsWith(".tmp") && file.lastModified() < staleBefore) file.delete()
      }
      return canonical
    } catch (error: PdfExportException) {
      throw error
    } catch (_: Throwable) {
      throw PdfExportException("ERR_PDF_OUTPUT", "无法访问 PDF 输出目录")
    }
  }

  private fun resolveOutputFile(directory: File, fileName: String): File {
    try {
      val outputFile = File(directory, fileName).canonicalFile
      if (outputFile.parentFile != directory) {
        throw PdfExportException("ERR_PDF_FILE_NAME", "PDF 文件名无效")
      }
      return outputFile
    } catch (error: PdfExportException) {
      throw error
    } catch (_: Throwable) {
      throw PdfExportException("ERR_PDF_FILE_NAME", "PDF 文件名无效")
    }
  }

  private fun drawPage(canvas: Canvas, page: PdfPageData) {
    page.elements.forEach { element ->
      when (element) {
        is ElementData.Text -> drawText(canvas, element)
        is ElementData.Image -> drawImage(canvas, element)
        is ElementData.Line -> drawLine(canvas, element)
      }
    }
  }

  private fun drawText(canvas: Canvas, element: ElementData.Text) {
    val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      textSize = element.fontSize
      color = element.color
      typeface = if (element.bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
    }
    val builder = StaticLayout.Builder.obtain(element.text, 0, element.text.length, paint, element.width.toInt())
      .setAlignment(element.align)
      .setTextDirection(TextDirectionHeuristics.LTR)
      .setIncludePad(false)
      .setLineSpacing((element.lineHeight ?: element.fontSize) - element.fontSize, 1f)
    val layout = builder.build()
    if (element.maxLines != null && layout.lineCount > element.maxLines) {
      throw PdfExportException("ERR_PDF_TEXT_LAYOUT", "PDF 文本排版失败，请缩短文本后重试")
    }
    canvas.save()
    try {
      canvas.translate(element.x, element.y)
      layout.draw(canvas)
    } finally {
      canvas.restore()
    }
  }

  private fun drawImage(canvas: Canvas, element: ElementData.Image) {
    var decoded: DecodedImage? = null
    try {
      decoded = decodeImage(element.uri, element)
      val bitmap = decoded.bitmap
      val transform = exifTransform(decoded.orientation)
      val swapsDimensions = transform.rotation == 90 || transform.rotation == 270
      val orientedWidth = if (swapsDimensions) bitmap.height else bitmap.width
      val orientedHeight = if (swapsDimensions) bitmap.width else bitmap.height
      val fitScale = min(
        element.width / orientedWidth,
        element.height / orientedHeight,
      )
      val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

      canvas.save()
      try {
        canvas.clipRect(
          element.x,
          element.y,
          element.x + element.width,
          element.y + element.height,
        )
        canvas.translate(element.x + element.width / 2f, element.y + element.height / 2f)
        canvas.rotate(transform.rotation.toFloat())
        // 等比铺满可用框并在框内居中，EXIF 翻转只改变方向，不改变宽高比例。
        canvas.scale(
          fitScale * transform.scaleX,
          fitScale * transform.scaleY,
        )
        canvas.drawBitmap(bitmap, -bitmap.width / 2f, -bitmap.height / 2f, paint)
      } finally {
        canvas.restore()
      }
    } finally {
      decoded?.bitmap?.recycle()
    }
  }

  private fun drawLine(canvas: Canvas, element: ElementData.Line) {
    val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = element.color
      strokeWidth = element.strokeWidth
      style = Paint.Style.STROKE
    }
    canvas.drawLine(element.x1, element.y1, element.x2, element.y2, paint)
  }

  private fun decodeImage(uri: Uri, element: ElementData.Image): DecodedImage {
    try {
      val orientation = readExifOrientation(uri)
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      openImageStream(uri).use { input -> BitmapFactory.decodeStream(input, null, bounds) }
      if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
        throw PdfExportException("ERR_PDF_IMAGE", "PDF 图片无法解码，请检查图片格式")
      }
      val swapsDimensions = orientation == ExifInterface.ORIENTATION_ROTATE_90 ||
        orientation == ExifInterface.ORIENTATION_ROTATE_270 ||
        orientation == ExifInterface.ORIENTATION_TRANSPOSE ||
        orientation == ExifInterface.ORIENTATION_TRANSVERSE
      val targetWidth = max(1, ceil(element.width * TARGET_DPI / 72.0).toInt())
      val targetHeight = max(1, ceil(element.height * TARGET_DPI / 72.0).toInt())
      val sampleSize = calculateSampleSize(
        bounds.outWidth,
        bounds.outHeight,
        if (swapsDimensions) targetHeight else targetWidth,
        if (swapsDimensions) targetWidth else targetHeight,
      )
      val options = BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
      }
      val bitmap = openImageStream(uri).use { input ->
        BitmapFactory.decodeStream(input, null, options)
      } ?: throw PdfExportException("ERR_PDF_IMAGE", "PDF 图片无法解码，请检查图片格式")
      if (bitmap.width <= 0 || bitmap.height <= 0 || bitmap.width > MAX_IMAGE_EDGE || bitmap.height > MAX_IMAGE_EDGE) {
        bitmap.recycle()
        throw PdfExportException("ERR_PDF_IMAGE", "PDF 图片尺寸无效或过大")
      }
      if (bitmap.byteCount > MAX_DECODED_IMAGE_BYTES) {
        bitmap.recycle()
        throw PdfExportException("ERR_PDF_MEMORY", "PDF 图片占用内存过大，请减少图片后重试")
      }
      return DecodedImage(bitmap, orientation)
    } catch (error: PdfExportException) {
      throw error
    } catch (error: OutOfMemoryError) {
      throw error
    } catch (_: Throwable) {
      throw PdfExportException("ERR_PDF_IMAGE", "PDF 图片无法读取，请检查图片是否存在及格式")
    }
  }

  private fun openImageStream(uri: Uri): InputStream = when (uri.scheme?.lowercase(Locale.ROOT)) {
    "content" -> reactApplicationContext.contentResolver.openInputStream(uri)
      ?: throw PdfExportException("ERR_PDF_IMAGE", "PDF 图片无法读取，请检查图片权限")
    "file" -> FileInputStream(File(uri.path ?: throw PdfExportException("ERR_PDF_IMAGE_URI", "PDF 图片路径无效")))
    else -> throw PdfExportException("ERR_PDF_IMAGE_URI", "PDF 图片 URI 无效")
  }

  private fun readExifOrientation(uri: Uri): Int = when (uri.scheme?.lowercase(Locale.ROOT)) {
    "file" -> {
      val path = uri.path ?: throw PdfExportException("ERR_PDF_IMAGE_URI", "PDF 图片路径无效")
      try {
        ExifInterface(path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
      } catch (_: IOException) {
        ExifInterface.ORIENTATION_NORMAL
      }
    }
    "content" -> openImageStream(uri).use { input ->
      try {
        ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
      } catch (_: IOException) {
        ExifInterface.ORIENTATION_NORMAL
      }
    }
    else -> throw PdfExportException("ERR_PDF_IMAGE_URI", "PDF 图片 URI 无效")
  }

  private fun calculateSampleSize(width: Int, height: Int, targetWidth: Int, targetHeight: Int): Int {
    val maxWidth = min(targetWidth, MAX_IMAGE_EDGE)
    val maxHeight = min(targetHeight, MAX_IMAGE_EDGE)
    val maxPixels = MAX_DECODED_IMAGE_BYTES.toLong() / 4
    var sampleSize = 1
    while (sampleSize <= Int.MAX_VALUE / 2) {
      val sampledWidth = ceil(width.toDouble() / sampleSize).toLong()
      val sampledHeight = ceil(height.toDouble() / sampleSize).toLong()
      if (sampledWidth <= maxWidth && sampledHeight <= maxHeight && sampledWidth * sampledHeight <= maxPixels) {
        return sampleSize
      }
      sampleSize *= 2
    }
    return sampleSize
  }

  private fun exifTransform(orientation: Int): ImageTransform = when (orientation) {
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> ImageTransform(0, -1f, 1f)
    ExifInterface.ORIENTATION_ROTATE_180 -> ImageTransform(180, 1f, 1f)
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> ImageTransform(0, 1f, -1f)
    ExifInterface.ORIENTATION_TRANSPOSE -> ImageTransform(90, 1f, -1f)
    ExifInterface.ORIENTATION_ROTATE_90 -> ImageTransform(90, 1f, 1f)
    ExifInterface.ORIENTATION_TRANSVERSE -> ImageTransform(270, 1f, -1f)
    ExifInterface.ORIENTATION_ROTATE_270 -> ImageTransform(270, 1f, 1f)
    else -> ImageTransform(0, 1f, 1f)
  }

  private fun closeSafely(document: PdfDocument?) {
    if (document != null) {
      try {
        document.close()
      } catch (_: Throwable) {
      }
    }
  }

  private fun deleteSafely(file: File) {
    try {
      file.delete()
    } catch (_: Throwable) {
    }
  }

  private fun resolveSafely(promise: Promise, result: WritableMap) {
    try {
      promise.resolve(result)
    } catch (_: Throwable) {
    }
  }

  private fun rejectSafely(promise: Promise, code: String, message: String) {
    try {
      promise.reject(code, message)
    } catch (_: Throwable) {
    }
  }

  private data class PdfRequest(val pages: List<PdfPageData>)

  private data class PdfPageData(val width: Float, val height: Float, val elements: List<ElementData>)

  private sealed interface ElementData {
    data class Text(
      val text: String,
      val x: Float,
      val y: Float,
      val width: Float,
      val fontSize: Float,
      val lineHeight: Float?,
      val color: Int,
      val bold: Boolean,
      val align: Layout.Alignment,
      val maxLines: Int?,
    ) : ElementData

    data class Image(
      val uri: Uri,
      val x: Float,
      val y: Float,
      val width: Float,
      val height: Float,
    ) : ElementData

    data class Line(
      val x1: Float,
      val y1: Float,
      val x2: Float,
      val y2: Float,
      val color: Int,
      val strokeWidth: Float,
    ) : ElementData
  }

  private data class DecodedImage(val bitmap: Bitmap, val orientation: Int)

  private data class ImageTransform(val rotation: Int, val scaleX: Float, val scaleY: Float)

  internal class PdfExportException(val code: String, message: String) : Exception(message)

  companion object {
    const val NAME = "TicketKeeperPdf"
    private const val OUTPUT_DIRECTORY = "pdf-export"
    private const val MAX_PAGES = 200
    private const val MAX_ELEMENTS = 500
    private const val MAX_TEXT_LENGTH = 50_000
    private const val MIN_PAGE_SIDE = 72.0
    private const val MAX_PAGE_SIDE = 2000.0
    private const val MIN_FONT_SIZE = 8.0
    private const val MAX_FONT_SIZE = 72.0
    private const val MIN_LINE_HEIGHT = 9.0
    private const val MAX_LINE_HEIGHT = 100.0
    private const val MAX_IMAGE_EDGE = 4096
    private const val MAX_DECODED_IMAGE_BYTES = 32 * 1024 * 1024
    private const val TARGET_DPI = 240.0
    private const val DEFAULT_STROKE_WIDTH = 1.0
    private val FILE_NAME_PATTERN = Regex("^[A-Za-z0-9._-]*\\.pdf$")
    private val COLOR_PATTERN = Regex("^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$")
    private val OUTPUT_LOCK = Any()
  }
}
