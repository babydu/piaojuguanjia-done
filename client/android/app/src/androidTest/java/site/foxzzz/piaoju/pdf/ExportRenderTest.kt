package com.ticketkeeper.app.pdf

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.media.ExifInterface
import android.net.Uri
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/** Run on a device; all inputs are generated here, never taken from the ticket store. */
@Suppress("DEPRECATION")
@RunWith(AndroidJUnit4::class)
class ExportRenderTest {
  private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
  @Test fun testJpegOrientationMetadataAndSourceIntegrity() {
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "synthetic-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val source = File(directory, "source.jpg")
      val bitmap = Bitmap.createBitmap(640, 320, Bitmap.Config.ARGB_8888)
      Canvas(bitmap).drawColor(Color.RED)
      source.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it) }; bitmap.recycle()
      val exif = ExifInterface(source.path)
      exif.setAttribute(ExifInterface.TAG_ORIENTATION, "6")
      exif.setAttribute(ExifInterface.TAG_GPS_LATITUDE, "12/1,0/1,0/1")
      exif.setAttribute(ExifInterface.TAG_GPS_LATITUDE_REF, "N"); exif.saveAttributes()
      val hash = MessageDigest.getInstance("SHA-256").digest(source.readBytes())
      val output = File(directory, "copy.jpg")
      ExportRender.jpeg(context, Uri.fromFile(source), output, null) {}
      val decoded = BitmapFactory.decodeFile(output.path)
      assertEquals(320, decoded.width); assertEquals(640, decoded.height); decoded.recycle()
      assertNull(ExifInterface(output.path).getAttribute(ExifInterface.TAG_GPS_LATITUDE))
      assertTrue(hash.contentEquals(MessageDigest.getInstance("SHA-256").digest(source.readBytes())))
      assertEquals("6", ExifInterface(source.path).getAttribute(ExifInterface.TAG_ORIENTATION))
    } finally { directory.deleteRecursively() }
  }
  @Test fun testWhiteBackgroundAndChineseWatermarkReallyChangeOutput() {
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "synthetic-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val source = File(directory, "transparent.png")
      val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
      source.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle()
      val plain = File(directory, "plain.jpg"); val marked = File(directory, "marked.jpg")
      ExportRender.jpeg(context, Uri.fromFile(source), plain, null) {}
      ExportRender.jpeg(context, Uri.fromFile(source), marked, ExportWatermark("仅用于测试 繁體中文", 0.25, 120)) {}
      val decoded = BitmapFactory.decodeFile(plain.path)
      assertEquals(Color.WHITE, decoded.getPixel(100, 100)); decoded.recycle()
      assertFalse(plain.readBytes().contentEquals(marked.readBytes()))
      val preview = File(directory, "preview.jpg"); ExportRender.preview(marked, 0, preview)
      assertTrue(preview.length() > 0)
    } finally { directory.deleteRecursively() }
  }
  @Test fun testSingleAndTreePickersRequestPersistentReadWriteAccess() {
    val single = TicketExportModule.destinationIntent(1, "pdf")
    val tree = TicketExportModule.destinationIntent(2, "images")
    assertEquals(android.content.Intent.ACTION_CREATE_DOCUMENT, single.action)
    assertEquals(android.content.Intent.ACTION_OPEN_DOCUMENT_TREE, tree.action)
    for (intent in listOf(single, tree)) {
      assertEquals(ExportTargets.PERSISTABLE or ExportTargets.MODES, intent.flags)
      assertTrue(intent.getBooleanExtra(android.content.Intent.EXTRA_LOCAL_ONLY, false))
    }
  }
  @Test fun testSingleAndMultipleReadOnlyShareIntents() {
    val first = Uri.parse("content://synthetic/export-001.jpg")
    val second = Uri.parse("content://synthetic/export-002.jpg")
    val single = TicketExportModule.shareIntent(arrayListOf(first), "images")
    val multiple = TicketExportModule.shareIntent(arrayListOf(first, second), "images")
    val pdf = TicketExportModule.shareIntent(arrayListOf(Uri.parse("content://synthetic/export-001.pdf")), "pdf")
    assertEquals(android.content.Intent.ACTION_SEND, single.action)
    assertEquals(android.content.Intent.ACTION_SEND_MULTIPLE, multiple.action)
    assertEquals("image/jpeg", multiple.type); assertEquals("application/pdf", pdf.type)
    assertEquals(2, multiple.clipData!!.itemCount)
    assertEquals(listOf(first, second), multiple.getParcelableArrayListExtra<Uri>(android.content.Intent.EXTRA_STREAM))
    assertEquals(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION, multiple.flags)
    try { TicketExportModule.shareIntent(arrayListOf(Uri.parse("file:///synthetic.jpg")), "images"); fail("File URI forbidden") } catch (_: IllegalArgumentException) { }
  }
  @Test fun testWatermarkedPdfPreviewUsesActualFinalDocument() {
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "synthetic-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val elements = com.facebook.react.bridge.JavaOnlyArray.of(com.facebook.react.bridge.JavaOnlyMap.of("type", "text", "text", "仅合成测试", "x", 40.0, "y", 40.0, "width", 500.0, "fontSize", 18.0))
      val pages = com.facebook.react.bridge.JavaOnlyArray.of(com.facebook.react.bridge.JavaOnlyMap.of("width", 595.0, "height", 842.0, "elements", elements))
      val writer = PdfDocumentModule(com.facebook.react.bridge.BridgeReactContext(context))
      val plain = File(directory, "plain.pdf"); val marked = File(directory, "marked.pdf")
      assertEquals(1, writer.writeExportPdf(plain, pages, null) {})
      assertEquals(1, writer.writeExportPdf(marked, pages, ExportWatermark("中文用途", 0.25, 72)) {})
      val preview1 = File(directory, "plain-preview.jpg"); val preview2 = File(directory, "marked-preview.jpg")
      ExportRender.preview(plain, 0, preview1); ExportRender.preview(marked, 0, preview2)
      assertFalse(preview1.readBytes().contentEquals(preview2.readBytes()))
      val repeat = File(directory, "repeat.jpg"); ExportRender.preview(marked, 0, repeat)
      assertTrue(preview2.readBytes().contentEquals(repeat.readBytes()))
    } finally { directory.deleteRecursively() }
  }
  @Test fun testSixPageImageAndTextPdfWithAndWithoutWatermark() {
    val context = instrumentation.targetContext
    val directory = File(context.cacheDir, "synthetic-${UUID.randomUUID()}").apply { mkdirs() }
    try {
      val source = File(directory, "source.jpg")
      val bitmap = Bitmap.createBitmap(640, 320, Bitmap.Config.ARGB_8888)
      Canvas(bitmap).drawColor(Color.BLUE)
      source.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 95, it) }; bitmap.recycle()
      val writer = PdfDocumentModule(com.facebook.react.bridge.BridgeReactContext(context))
      for (textOnly in listOf(false, true)) for (marked in listOf(false, true)) {
        val pages = com.facebook.react.bridge.JavaOnlyArray()
        repeat(6) {
          val element = if (textOnly) com.facebook.react.bridge.JavaOnlyMap.of("type", "text", "text", "仅合成文字", "x", 40.0, "y", 40.0, "width", 500.0, "fontSize", 18.0)
          else com.facebook.react.bridge.JavaOnlyMap.of("type", "image", "uri", Uri.fromFile(source).toString(), "x", 40.0, "y", 40.0, "width", 500.0, "height", 250.0)
          pages.pushMap(com.facebook.react.bridge.JavaOnlyMap.of("width", 595.0, "height", 842.0, "elements", com.facebook.react.bridge.JavaOnlyArray.of(element)))
        }
        val output = File(directory, "six-$textOnly-$marked.pdf")
        assertEquals(6, writer.writeExportPdf(output, pages, if (marked) ExportWatermark("合成用途", 0.25, 120) else null) {})
        android.os.ParcelFileDescriptor.open(output, android.os.ParcelFileDescriptor.MODE_READ_ONLY).use { descriptor ->
          android.graphics.pdf.PdfRenderer(descriptor).use { pdf -> assertEquals(6, pdf.pageCount) }
        }
        ExportRender.preview(output, 5, File(directory, "preview-$textOnly-$marked.jpg"))
      }
    } finally { directory.deleteRecursively() }
  }
  @Test fun testPdfBridgeRewritesRegisteredHandlesInNestedPages() {
    // Regression for Arguments.fromList(Map) failing before the PDF writer; mirrors what the JS bridge sends.
    val pages = com.facebook.react.bridge.JavaOnlyArray.of(
      com.facebook.react.bridge.JavaOnlyMap.of(
        "width", 595.0, "height", 842.0,
        "elements", com.facebook.react.bridge.JavaOnlyArray.of(
          com.facebook.react.bridge.JavaOnlyMap.of("type", "image", "uri", "handle-1", "x", 40.0, "y", 40.0, "width", 500.0, "height", 250.0),
          com.facebook.react.bridge.JavaOnlyMap.of("type", "text", "text", "仅合成文字", "x", 40.0, "y", 300.0, "width", 500.0, "fontSize", 18.0),
        ),
      ),
    )
    val source = File(instrumentation.targetContext.cacheDir, "bridge-${UUID.randomUUID()}.jpg")
    try {
      source.writeBytes(byteArrayOf(1, 2, 3))
      val bound = TicketExportModule.bindPdfPages(pages, mapOf("handle-1" to source))
      assertEquals(1, bound.size())
      val element = bound.getMap(0)!!.getArray("elements")!!.getMap(0)!!
      assertEquals(Uri.fromFile(source).toString(), element.getString("uri"))
      assertEquals("仅合成文字", bound.getMap(0)!!.getArray("elements")!!.getMap(1)!!.getString("text"))
    } finally { source.delete() }
  }
  @Test fun testProviderRejectsExpiredLeaseAndWriteMode() {
    val context = instrumentation.targetContext
    val directory = File(ExportFiles.shared(context), UUID.randomUUID().toString()).apply { mkdirs() }
    try {
      val output = File(directory, "export-${UUID.randomUUID()}-001.jpg"); output.writeBytes(byteArrayOf(1, 2, 3))
      ExportFiles.publishLease(directory)
      val uri = ExportFiles.uri(context, output)
      assertEquals(output.canonicalFile, ExportFiles.checkedFile(context, uri))
      try { context.contentResolver.openFileDescriptor(uri, "rw")?.close(); fail("Write mode must be rejected") } catch (_: java.io.FileNotFoundException) { }
      File(directory, ".lease.json").writeText("{\"expiresAt\":1}")
      try { ExportFiles.checkedFile(context, uri); fail("Expired lease must be rejected") } catch (_: java.io.FileNotFoundException) { }
      ExportFiles.cleanup(context); assertFalse(directory.exists())
    } finally { directory.deleteRecursively() }
  }
}
