package com.ticketkeeper.app.pdf

import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException

internal object ExportFiles {
  const val TTL = 5 * 60 * 1000L
  private var initialized = false
  private val taskPattern = Regex("^[0-9a-f-]{36}$")
  val outputPattern = Regex("^export-[0-9a-f-]{36}-[0-9]{3}\\.(jpg|pdf)$")
  fun work(context: Context) = File(context.cacheDir, "export-work").apply { mkdirs() }
  fun shared(context: Context) = File(context.cacheDir, "export-transfer").apply { mkdirs() }
  @Synchronized fun initialize(context: Context) {
    if (!initialized) {
      // No pending task is resumed across a process restart.
      work(context).listFiles()?.forEach { it.deleteRecursively() }
      initialized = true
    }
    cleanup(context)
  }
  /** Includes pending inputs, output, raster spool and live sharing leases; no unbounded cache growth. */
  fun checkBudget(context: Context, reserve: Long = 0) {
    val bytes = listOf(work(context), shared(context)).sumOf { root -> root.walkTopDown().filter { it.isFile }.sumOf { it.length() } }
    if (bytes + reserve > 768L * 1024 * 1024 || context.cacheDir.usableSpace < reserve + 16L * 1024 * 1024) throw ExportFailure("OUTPUT_BUDGET")
  }
  fun validId(id: String): Boolean = taskPattern.matches(id)
  fun uri(context: Context, file: File): Uri = FileProvider.getUriForFile(context, context.packageName + ".export.files", file)
  @Synchronized fun removeShared(context: Context, directory: File) {
    directory.listFiles()?.filter { outputPattern.matches(it.name) }?.forEach {
      try { context.revokeUriPermission(uri(context, it), Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: Exception) { }
    }
    directory.deleteRecursively()
  }
  @Synchronized fun cleanup(context: Context) {
    val now = System.currentTimeMillis()
    shared(context).listFiles()?.forEach { directory ->
      val expiry = try { JSONObject(File(directory, ".lease.json").readText()).getLong("expiresAt") } catch (_: Exception) { 0L }
      if (expiry <= now || expiry > now + TTL) removeShared(context, directory)
    }
  }
  fun publishLease(directory: File) {
    val temporary = File(directory, ".lease.tmp")
    temporary.writeText(JSONObject().put("expiresAt", System.currentTimeMillis() + TTL).toString())
    check(temporary.renameTo(File(directory, ".lease.json")))
  }
  fun checkedFile(context: Context, uri: Uri): File {
    val parts = uri.pathSegments
    if (parts.size != 3 || parts[0] != "export_shared" || !validId(parts[1]) || !outputPattern.matches(parts[2])) throw FileNotFoundException("Export unavailable")
    val root = shared(context).canonicalFile
    val directory = File(root, parts[1]).canonicalFile
    val file = File(directory, parts[2]).canonicalFile
    if (directory.parentFile != root || file.parentFile != directory) throw FileNotFoundException("Export unavailable")
    val now = System.currentTimeMillis()
    val expiry = try { JSONObject(File(directory, ".lease.json").readText()).getLong("expiresAt") } catch (_: Exception) { 0L }
    if (expiry <= now || expiry > now + TTL || !file.isFile) throw FileNotFoundException("Export expired")
    return file
  }
}

/** Only explicit delivered copies are grantable; working images and private storage have no provider path. */
class ExportFileProvider : FileProvider() {
  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw SecurityException("Read only")
  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") throw FileNotFoundException("Read only")
    val file = ExportFiles.checkedFile(requireNotNull(context), uri)
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }
  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
    ExportFiles.checkedFile(requireNotNull(context), uri)
    return super.query(uri, projection, selection, selectionArgs, sortOrder)
  }
  override fun getType(uri: Uri): String {
    val file = ExportFiles.checkedFile(requireNotNull(context), uri)
    return if (file.extension == "pdf") "application/pdf" else "image/jpeg"
  }
}
