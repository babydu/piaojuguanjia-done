package com.ticketkeeper.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ViewManager
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File
import java.io.FileInputStream
import java.io.InputStream

class LocalMlKitOcrModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun getAvailableLanguages(promise: Promise) {
    val languages = Arguments.createArray()
    languages.pushString("chinese")
    languages.pushString("latin")
    promise.resolve(languages)
  }

  @ReactMethod
  fun recognizeText(imageUri: String, detector: String, promise: Promise) {
    var recognizer: TextRecognizer? = null
    var loadedImage: LoadedOcrImage? = null
    try {
      loadedImage = loadInputImage(imageUri)
      recognizer = createRecognizer(detector)
      val imageForTask = loadedImage
      recognizer.process(imageForTask.image)
        .addOnSuccessListener { text ->
          val result: WritableMap = Arguments.createMap()
          result.putString("text", text.text)
          promise.resolve(result)
        }
        .addOnFailureListener { error ->
          promise.reject("ERR_OCR", "设备端 OCR 识别失败", error)
        }
        .addOnCompleteListener {
          recognizer.close()
          imageForTask.bitmap.recycle()
        }
    } catch (error: OutOfMemoryError) {
      recognizer?.close()
      loadedImage?.bitmap?.recycle()
      promise.reject("ERR_OCR_MEMORY", "OCR 图片占用内存过大", error)
    } catch (error: Exception) {
      recognizer?.close()
      loadedImage?.bitmap?.recycle()
      promise.reject("ERR_OCR_IMAGE", "OCR 图片无法读取", error)
    }
  }

  private fun loadInputImage(imageUri: String): LoadedOcrImage {
    val uri = Uri.parse(imageUri)
    val scheme = uri.scheme
    if (scheme != null && scheme != "file" && scheme != "content") {
      throw IllegalArgumentException("Unsupported OCR image URI")
    }

    val sourceSize = getSourceSize(uri, imageUri)
    if (sourceSize > MAX_IMAGE_BYTES) {
      throw IllegalArgumentException("OCR image file is too large")
    }

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    openImageStream(uri, imageUri).use { stream ->
      BitmapFactory.decodeStream(stream, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
      throw IllegalArgumentException("OCR image dimensions are invalid")
    }
    if (bounds.outWidth.toLong() * bounds.outHeight.toLong() > MAX_SOURCE_PIXELS) {
      throw IllegalArgumentException("OCR image dimensions are too large")
    }

    val sampleSize = calculateSampleSize(bounds.outWidth, bounds.outHeight)
    val options = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    val bitmap = openImageStream(uri, imageUri).use { stream ->
      BitmapFactory.decodeStream(stream, null, options)
    } ?: throw IllegalArgumentException("OCR image decode failed")

    return LoadedOcrImage(InputImage.fromBitmap(bitmap, 0), bitmap)
  }

  private data class LoadedOcrImage(val image: InputImage, val bitmap: Bitmap)

  private fun openImageStream(uri: Uri, original: String): InputStream {
    return when (uri.scheme) {
      "content" -> reactApplicationContext.contentResolver.openInputStream(uri)
        ?: throw IllegalArgumentException("OCR content URI cannot be opened")
      "file" -> FileInputStream(File(uri.path ?: throw IllegalArgumentException("OCR file URI path is empty")))
      else -> FileInputStream(File(original))
    }
  }

  private fun getSourceSize(uri: Uri, original: String): Long {
    return try {
      when (uri.scheme) {
        "content" -> reactApplicationContext.contentResolver.openFileDescriptor(uri, "r")?.use { descriptor ->
          descriptor.statSize
        } ?: -1L
        "file" -> File(uri.path ?: return -1L).length()
        else -> File(original).length()
      }
    } catch (_: Exception) {
      -1L
    }
  }

  private fun calculateSampleSize(width: Int, height: Int): Int {
    var sampleSize = 1
    while (width / sampleSize > MAX_IMAGE_EDGE || height / sampleSize > MAX_IMAGE_EDGE) {
      sampleSize *= 2
    }
    return sampleSize
  }

  private fun createRecognizer(detector: String): TextRecognizer = when (detector) {
    "chinese" -> TextRecognition.getClient(ChineseTextRecognizerOptions.Builder().build())
    else -> TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
  }

  companion object {
    const val NAME = "LocalMlKitOcr"
    private const val MAX_IMAGE_EDGE = 1600
    private const val MAX_IMAGE_BYTES = 25L * 1024L * 1024L
    private const val MAX_SOURCE_PIXELS = 80_000_000L
  }
}

class LocalMlKitOcrPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(LocalMlKitOcrModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
