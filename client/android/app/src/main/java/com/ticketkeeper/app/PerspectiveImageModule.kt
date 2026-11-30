package com.ticketkeeper.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sign
import kotlin.math.sqrt

class PerspectiveImageModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun rectifyImage(imageUri: String, points: ReadableMap, promise: Promise) {
    var source: Bitmap? = null
    var rectified: Bitmap? = null
    var output: Bitmap? = null
    try {
      val quad = readQuad(points)
      source = decodeBitmap(imageUri)
      val scaleX = source.width / points.getDouble("imageWidth").toFloat()
      val scaleY = source.height / points.getDouble("imageHeight").toFloat()
      val scaledQuad = quad.map { Point(it.x * scaleX, it.y * scaleY) }
      val destinationWidth = max(2, averageDistance(scaledQuad[0], scaledQuad[1], scaledQuad[3], scaledQuad[2]).roundToInt())
      val destinationHeight = max(2, averageDistance(scaledQuad[0], scaledQuad[3], scaledQuad[1], scaledQuad[2]).roundToInt())

      rectified = Bitmap.createBitmap(destinationWidth, destinationHeight, Bitmap.Config.ARGB_8888)
      val matrix = Matrix()
      matrix.setPolyToPoly(
        floatArrayOf(
          scaledQuad[0].x, scaledQuad[0].y,
          scaledQuad[1].x, scaledQuad[1].y,
          scaledQuad[2].x, scaledQuad[2].y,
          scaledQuad[3].x, scaledQuad[3].y,
        ),
        0,
        floatArrayOf(
          0f, 0f,
          destinationWidth.toFloat(), 0f,
          destinationWidth.toFloat(), destinationHeight.toFloat(),
          0f, destinationHeight.toFloat(),
        ),
        0,
        4,
      ).also { success ->
        if (!success) throw IllegalArgumentException("Perspective matrix is invalid")
      }
      Canvas(rectified).drawBitmap(source, matrix, Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
      source.recycle()
      source = null
      output = rectified
      val result = saveBitmap(output)
      promise.resolve(result)
    } catch (error: OutOfMemoryError) {
      promise.reject("ERR_PERSPECTIVE_MEMORY", "图片尺寸过大，无法完成透视矫正", error)
    } catch (error: Exception) {
      promise.reject("ERR_PERSPECTIVE_IMAGE", "图片透视矫正失败", error)
    } finally {
      source?.recycle()
      if (rectified != null && rectified !== output) rectified.recycle()
      output?.recycle()
    }
  }

  @ReactMethod
  fun enhanceImage(imageUri: String, enhancementStrength: Int, promise: Promise) {
    var bitmap: Bitmap? = null
    var output: Bitmap? = null
    try {
      bitmap = decodeBitmap(imageUri, mutable = enhancementStrength > 0)
      output = if (enhancementStrength > 0) enhanceReceipt(bitmap, enhancementStrength) else bitmap
      val result = saveBitmap(output)
      promise.resolve(result)
    } catch (error: OutOfMemoryError) {
      promise.reject("ERR_ENHANCE_MEMORY", "图片尺寸过大，无法完成增强", error)
    } catch (error: Exception) {
      promise.reject("ERR_ENHANCE_IMAGE", "图片增强失败", error)
    } finally {
      if (output != null && output !== bitmap) output.recycle()
      bitmap?.recycle()
    }
  }

  private fun readQuad(points: ReadableMap): List<Point> {
    val required = listOf("tl", "tr", "br", "bl")
    if (!points.hasKey("imageWidth") || !points.hasKey("imageHeight")) {
      throw IllegalArgumentException("Image dimensions are required")
    }
    val width = points.getDouble("imageWidth")
    val height = points.getDouble("imageHeight")
    if (!width.isFinite() || !height.isFinite() || width < 2 || height < 2) {
      throw IllegalArgumentException("Image dimensions are invalid")
    }
    val quad = required.map { key ->
      if (!points.hasKey(key)) throw IllegalArgumentException("Missing crop point")
      val point = points.getMap(key) ?: throw IllegalArgumentException("Crop point is invalid")
      val x = point.getDouble("x").toFloat()
      val y = point.getDouble("y").toFloat()
      if (!x.isFinite() || !y.isFinite() || x < 0 || x > width || y < 0 || y > height) {
        throw IllegalArgumentException("Crop point is outside the image")
      }
      Point(x, y)
    }
    val edgeLengths = quad.indices.map { index -> distance(quad[index], quad[(index + 1) % quad.size]) }
    if (edgeLengths.any { it < MIN_EDGE_LENGTH }) throw IllegalArgumentException("Crop points are too close")
    val turns = quad.indices.map { index -> cross(quad[index], quad[(index + 1) % quad.size], quad[(index + 2) % quad.size]) }
    val orientation = sign(turns.first())
    if (orientation == 0f || turns.any { sign(it) != orientation || kotlin.math.abs(it) < MIN_TURN_AREA }) {
      throw IllegalArgumentException("Crop points must form a convex quadrilateral")
    }
    val area = kotlin.math.abs(quad.indices.sumOf { index ->
      val next = quad[(index + 1) % quad.size]
      (quad[index].x * next.y - next.x * quad[index].y).toDouble()
    } / 2.0)
    if (area < MIN_QUAD_AREA) throw IllegalArgumentException("Crop quadrilateral is too small")
    return quad
  }

  private fun decodeBitmap(imageUri: String, mutable: Boolean = false): Bitmap {
    val uri = Uri.parse(imageUri)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    openStream(uri, imageUri).use { BitmapFactory.decodeStream(it, null, options) }
    if (options.outWidth < 2 || options.outHeight < 2) throw IllegalArgumentException("Image dimensions are invalid")
    var sampleSize = 1
    while (options.outWidth / sampleSize > MAX_EDGE || options.outHeight / sampleSize > MAX_EDGE) sampleSize *= 2
    return openStream(uri, imageUri).use {
      BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply {
        inSampleSize = sampleSize
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inMutable = mutable
      })
    } ?: throw IllegalArgumentException("Image decode failed")
  }

  private fun openStream(uri: Uri, original: String): InputStream = when (uri.scheme) {
    "content" -> reactApplicationContext.contentResolver.openInputStream(uri)
      ?: throw IllegalArgumentException("Image content URI cannot be opened")
    "file" -> FileInputStream(File(uri.path ?: throw IllegalArgumentException("Image path is empty")))
    else -> FileInputStream(File(original))
  }

  private fun enhanceReceipt(bitmap: Bitmap, enhancementStrength: Int): Bitmap {
    val width = bitmap.width
    val height = bitmap.height
    val histogram = IntArray(256)
    val rowPixels = IntArray(width)
    for (y in 0 until height) {
      bitmap.getPixels(rowPixels, 0, width, 0, y, width, 1)
      rowPixels.forEach { color -> histogram[luminance(color)]++ }
    }
    val total = width * height
    val low = percentile(histogram, total, 0.02)
    val high = max(low + 1, percentile(histogram, total, 0.98))
    val amount = enhancementStrength.coerceIn(0, 100) / 100f
    for (y in 0 until height) {
      bitmap.getPixels(rowPixels, 0, width, 0, y, width, 1)
      for (index in rowPixels.indices) {
        val source = rowPixels[index]
        val sourceRed = Color.red(source)
        val sourceGreen = Color.green(source)
        val sourceBlue = Color.blue(source)
        
        // 将每个通道独立归一化，保持色彩信息
        val normalizedRed = ((sourceRed - low) * 255 / (high - low)).coerceIn(0, 255)
        val normalizedGreen = ((sourceGreen - low) * 255 / (high - low)).coerceIn(0, 255)
        val normalizedBlue = ((sourceBlue - low) * 255 / (high - low)).coerceIn(0, 255)
        
        val enhancedRed = lerp(sourceRed, normalizedRed, amount)
        val enhancedGreen = lerp(sourceGreen, normalizedGreen, amount)
        val enhancedBlue = lerp(sourceBlue, normalizedBlue, amount)
        
        rowPixels[index] = Color.rgb(enhancedRed, enhancedGreen, enhancedBlue)
      }
      bitmap.setPixels(rowPixels, 0, width, 0, y, width, 1)
    }
    return bitmap
  }

  private fun lerp(start: Int, end: Int, amount: Float): Int =
    (start + (end - start) * amount).roundToInt().coerceIn(0, 255)

  private fun luminance(color: Int): Int = (Color.red(color) * 299 + Color.green(color) * 587 + Color.blue(color) * 114) / 1000

  private fun percentile(histogram: IntArray, total: Int, fraction: Double): Int {
    val target = max(1, (total * fraction).roundToInt())
    var count = 0
    histogram.forEachIndexed { index, value ->
      count += value
      if (count >= target) return index
    }
    return 255
  }

  private fun averageDistance(firstA: Point, firstB: Point, secondA: Point, secondB: Point): Float =
    (distance(firstA, firstB) + distance(secondA, secondB)) / 2f

  private fun distance(first: Point, second: Point): Float = sqrt(
    (second.x - first.x) * (second.x - first.x) + (second.y - first.y) * (second.y - first.y),
  )

  private fun cross(first: Point, second: Point, third: Point): Float =
    (second.x - first.x) * (third.y - second.y) - (second.y - first.y) * (third.x - second.x)

  private fun saveBitmap(bitmap: Bitmap): WritableMap {
    val file = File(reactApplicationContext.cacheDir, "receipt-${UUID.randomUUID()}.jpg")
    FileOutputStream(file).use { output ->
      if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, output)) {
        throw IllegalStateException("Image save failed")
      }
    }
    return Arguments.createMap().apply {
      putString("uri", Uri.fromFile(file).toString())
      putInt("width", bitmap.width)
      putInt("height", bitmap.height)
    }
  }

  private data class Point(val x: Float, val y: Float)

  companion object {
    const val NAME = "PerspectiveImage"
    private const val MAX_EDGE = 2048
    private const val MIN_EDGE_LENGTH = 2f
    private const val MIN_TURN_AREA = 1f
    private const val MIN_QUAD_AREA = 2.0
    private const val JPEG_QUALITY = 92
  }
}

class PerspectiveImagePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(PerspectiveImageModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
