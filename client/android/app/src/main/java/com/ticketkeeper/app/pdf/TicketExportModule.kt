package com.ticketkeeper.app.pdf

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import com.facebook.react.bridge.*
import com.facebook.react.common.LifecycleState
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class TicketExportModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context), LifecycleEventListener {
  private val executor = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private val gate = ExportGate()
  private val authority = ExportAuthority(context.filesDir, context.cacheDir, gate)
  private val tasks = ConcurrentHashMap<String, Task>()
  private val destinations = ConcurrentHashMap<String, Destination>()
  private var picker: Picker? = null
  private val pdf = PdfDocumentModule(context)
  private val targets = ExportTargets(File(context.filesDir, "export-pending-targets.json"),
    delete = { value -> DocumentsContract.deleteDocument(context.contentResolver, Uri.parse(value)) },
    permissions = { context.contentResolver.persistedUriPermissions.associate { permission ->
      permission.uri.toString() to ExportTargets.Permission((if (permission.isReadPermission) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or (if (permission.isWritePermission) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0), permission.persistedTime)
    } },
    take = { value, flags -> context.contentResolver.takePersistableUriPermission(Uri.parse(value), flags) },
    release = { value, flags -> context.contentResolver.releasePersistableUriPermission(Uri.parse(value), flags) }
  )
  private class Task(val grant: ExportAuthority.Grant, val directory: File) {
    val id get() = grant.id
    val key get() = grant.binding
    val privateTask get() = grant.privateTask
    val generation get() = grant.generation
    val deadline get() = grant.deadline
    val format get() = grant.format
    val cancelled = AtomicBoolean(false)
    val busy = AtomicBoolean(false)
    var files = listOf<File>()
    var pages = 0
  }
  private class Destination(val key: String, val format: String, val uri: Uri, val tree: Boolean, val ledger: ExportSaveLedger) {
    val busy = AtomicBoolean(false)
    val deadline = System.currentTimeMillis() + ExportFiles.TTL
  }
  private class Picker(val key: String, val format: String, val count: Int, val promise: Promise)
  private val activityListener = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != PICKER_REQUEST) return
      val request = picker ?: return; picker = null
      val uri = data?.data
      if (resultCode != Activity.RESULT_OK || uri == null) { request.promise.resolve(null); return }
      if (uri.scheme != "content") { request.promise.reject("DESTINATION", "DESTINATION"); return }
      // CREATE_DOCUMENT is a newly created, owned empty target; tree grants own no existing files.
      executor.execute {
        try {
          val token = UUID.randomUUID().toString()
          targets.attach(token, uri.toString(), request.count > 1, data.flags)
          destinations[token] = Destination(request.key, request.format, uri, request.count > 1, ExportSaveLedger(request.count))
          request.promise.resolve(token) // Choosing a location NEVER authorizes a write.
        } catch (error: Throwable) { fail(request.promise, error) }
      }
    }
  }
  private val sweeper = object : Runnable {
    override fun run() {
      val now = System.currentTimeMillis()
      tasks.values.filter { it.deadline <= now }.forEach { cancelTask(it) }
      destinations.entries.filter { it.value.deadline <= now && !it.value.busy.get() }.forEach { (token, _) -> discardDestination(token) }
      executor.execute { ExportFiles.cleanup(context); targets.cleanup() }
      main.postDelayed(this, 30_000)
    }
  }
  init {
    ExportFiles.initialize(context)
    if (context.lifecycleState == LifecycleState.RESUMED) gate.resume()
    context.addLifecycleEventListener(this); context.addActivityEventListener(activityListener)
    executor.execute { targets.cleanup() }
    main.post(sweeper)
  }
  override fun getName() = "TicketKeeperExport"
  @ReactMethod fun openPrivacySession(promise: Promise) {
    try { promise.resolve(gate.openSession(System.currentTimeMillis())) } catch (error: Throwable) { fail(promise, error) }
  }
  @ReactMethod fun closePrivacySession() {
    gate.closeSession(); tasks.values.filter { it.privateTask }.forEach { cancelTask(it) }
  }
  override fun onHostResume() { gate.resume() }
  override fun onHostPause() {
    gate.pause(tasks.values.filter { it.privateTask }.map { it.generation })
    tasks.values.filter { it.privateTask }.forEach { cancelTask(it) }
  }
  override fun onHostDestroy() {
    tasks.values.forEach { cancelTask(it) }
    destinations.keys.toList().forEach { discardDestination(it) }
  }
  override fun invalidate() {
    main.removeCallbacks(sweeper); gate.closeSession()
    tasks.values.forEach { cancelTask(it) }
    destinations.keys.toList().forEach { discardDestination(it) }
    context.removeLifecycleEventListener(this); context.removeActivityEventListener(activityListener)
    picker?.promise?.reject("CANCELLED", "CANCELLED"); picker = null
    executor.shutdown(); super.invalidate()
  }
  private fun check(task: Task) = gate.check(task.privateTask, task.generation, task.deadline, System.currentTimeMillis(), task.cancelled.get())
  private fun resourceCheck(task: Task) { check(task); ExportFiles.checkBudget(context, 64 * 1024) }
  private fun fail(promise: Promise, error: Throwable) {
    val code = if (error is ExportFailure) error.reason else if (error is OutOfMemoryError) "MEMORY" else "EXPORT"
    promise.reject(code, code)
  }
  private fun clean(task: Task) { task.directory.deleteRecursively(); tasks.remove(task.id, task) }
  private fun cancelTask(task: Task) {
    gate.cancel(task.cancelled)
    if (!executor.isShutdown) executor.execute { clean(task) }
  }
  @ReactMethod fun cancel(id: String, promise: Promise) {
    tasks[id]?.let { gate.cancel(it.cancelled) }
    // Completion waits for any already-admitted I/O and cleanup, not merely UI cancellation.
    executor.execute { tasks[id]?.let { clean(it) }; promise.resolve(null) }
  }
  private fun task(id: String): Task = tasks[id] ?: throw ExportFailure("EXPIRED")
  private fun execute(id: String, promise: Promise, action: (Task) -> Any?) {
    try {
      val task = task(id)
      if (!task.busy.compareAndSet(false, true)) throw ExportFailure("BUSY")
      executor.execute {
        try { check(task); promise.resolve(action(task)) }
        catch (error: Throwable) { fail(promise, error) }
        finally { task.busy.set(false); if (task.cancelled.get() || System.currentTimeMillis() >= task.deadline) clean(task) }
      }
    } catch (error: Throwable) { fail(promise, error) }
  }
  @ReactMethod fun registerSelection(owner: String, selections: String, format: String, configuration: String, session: String?, promise: Promise) {
    executor.execute {
      try {
        val grant = authority.register(owner, JSONArray(selections), format, configuration, session, System.currentTimeMillis())
        val task = Task(grant, File(ExportFiles.work(context).canonicalFile, grant.id))
        check(task)
        if (!task.directory.mkdir()) throw ExportFailure("STORAGE")
        tasks[task.id] = task
        promise.resolve(Arguments.createMap().apply { putString("id", task.id); putArray("sources", Arguments.fromList(grant.sources.map { it.handle })) })
      } catch (error: Throwable) { fail(promise, error) }
    }
  }
  @ReactMethod fun bindSources(id: String, promise: Promise) = execute(id, promise) { task -> authority.bind(task.grant); check(task); null }
  @ReactMethod fun render(request: ReadableMap, promise: Promise) {
    // Reject old/forged authorization fields rather than silently ignoring them.
    val id: String
    try { ExportAuthority.validateRenderFields(request.toHashMap().keys); id = request.getString("id") ?: "" }
    catch (error: Throwable) { fail(promise, error); return }
    execute(id, promise) { task ->
      if (task.files.isNotEmpty()) throw ExportFailure("BUSY")
      try {
        exportStage("SOURCE_VERIFY") { authority.verify(task.grant) }
        val configuration = JSONObject(task.grant.configuration)
        val wm = configuration.optJSONObject("watermark")
        val watermark = ExportWatermark.fromJson(wm)
        val sources = exportStage("SOURCE_COPY") { task.grant.sources.map { source ->
          check(task)
          val file = authority.source(task.grant, source.handle)
          val copy = File(task.directory, "input-${source.handle}")
          // Pin exactly the registered bytes to this task, then check the captured digest.
          file.inputStream().use { input -> ExportOutput(copy.outputStream()) { resourceCheck(task) }.use { input.copyTo(it, 64 * 1024) } }
          if (ExportAuthority.Stamp.of(copy).hash != source.bound?.hash) throw ExportFailure("SOURCE")
          source.handle to copy
        }.toMap() }
        var outputBytes = 0L
        if (task.format == "images") {
          if (sources.isEmpty()) throw ExportFailure("IMAGE_BUDGET")
          task.files = sources.values.mapIndexed { index, file ->
            check(task)
            val output = File(task.directory, "export-$id-${(index + 1).toString().padStart(3, '0')}.jpg")
            exportStage("IMAGE_RENDER") { ExportRender.jpeg(context, Uri.fromFile(file), output, watermark) { resourceCheck(task) } }
            outputBytes += output.length(); if (outputBytes > ExportBudget.TOTAL) throw ExportFailure("OUTPUT_BUDGET")
            output
          }; task.pages = task.files.size
        } else {
          val pages = request.getArray("pages") ?: throw ExportFailure("REQUEST")
          val nativePages = exportStage("PDF_BRIDGE") { bindPdfPages(pages, sources) }
          val output = File(task.directory, "export-$id-001.pdf")
          task.pages = exportStage("PDF_RENDER") { pdf.writeExportPdf(output, nativePages, watermark) { resourceCheck(task) } }
          task.files = listOf(output)
        }
        sources.values.forEach { it.delete() }; check(task)
        Arguments.createMap().apply {
          putString("id", id); putInt("count", task.files.size); putInt("pages", task.pages)
          putDouble("bytes", task.files.sumOf { it.length() }.toDouble()); putDouble("expiresAt", task.deadline.toDouble())
        }
      } catch (error: Throwable) { clean(task); throw error }
    }
  }
  @ReactMethod fun preview(id: String, index: Int, promise: Promise) = execute(id, promise) { task ->
    if (index !in 0 until task.pages) throw ExportFailure("PREVIEW")
    val output = File(task.directory, "preview-$index.jpg")
    if (!output.exists()) exportStage("PREVIEW_RENDER") {
      ExportRender.preview(if (task.format == "pdf") task.files[0] else task.files[index], if (task.format == "pdf") index else 0, output) { resourceCheck(task) }
    }
    check(task); Uri.fromFile(output).toString()
  }
  @ReactMethod fun pickDestination(id: String, promise: Promise) {
    main.post {
      if (picker != null) { promise.reject("BUSY", "BUSY"); return@post }
      try {
        val task = task(id); check(task)
        val count = task.files.size
        if (count !in 1..50) throw ExportFailure("REQUEST")
        val activity = context.currentActivity ?: throw ExportFailure("ACTIVITY")
        val intent = destinationIntent(count, task.format)
        picker = Picker(task.key, task.format, count, promise)
        activity.startActivityForResult(intent, PICKER_REQUEST)
      } catch (error: Throwable) { picker = null; fail(promise, error) }
    }
  }
  private fun discardDestination(token: String) {
    val destination = destinations.remove(token) ?: return
    executor.execute {
      if (!destination.tree && destination.ledger.savedCount() == 0) targets.discard(destination.uri.toString())
      targets.detach(token)
    }
  }
  private fun cleanupFeedback() = Arguments.createMap().apply {
    putInt("residual", targets.residualCount()); putInt("recoveryLimited", targets.recoveryLimitedCount())
  }
  @ReactMethod fun forgetDestination(token: String, promise: Promise) {
    discardDestination(token); executor.execute { promise.resolve(cleanupFeedback()) }
  }
  @ReactMethod fun cleanupStatus(promise: Promise) { executor.execute { promise.resolve(cleanupFeedback()) } }
  @ReactMethod fun save(id: String, token: String, promise: Promise) = execute(id, promise) { task ->
    val destination = destinations[token] ?: throw ExportFailure("DESTINATION")
    if (destination.deadline <= System.currentTimeMillis() || destination.key != task.key || destination.format != task.format || destination.ledger.count != task.files.size) throw ExportFailure("DESTINATION")
    if (!destination.busy.compareAndSet(false, true)) throw ExportFailure("BUSY")
    var failed = 0; var stopped = false
    try {
      authority.verify(task.grant)
      for (index in destination.ledger.pending()) {
        var target: Uri? = null
        try {
          check(task)
          val source = task.files[index]
          gate.admit { check(task) }
          target = if (destination.tree) {
            val parent = DocumentsContract.buildDocumentUriUsingTree(destination.uri, DocumentsContract.getTreeDocumentId(destination.uri))
            DocumentsContract.createDocument(context.contentResolver, parent, if (task.format == "pdf") "application/pdf" else "image/jpeg", source.name) ?: throw ExportFailure("SAVE")
          } else destination.uri
          if (destination.tree) targets.own(target.toString(), destination.uri.toString())
          targets.writing(target.toString())
          gate.admit { check(task) }
          context.contentResolver.openOutputStream(target, "w")?.use { output -> source.inputStream().use { input -> ExportCopy.transfer(input, output, gate) { check(task) } } } ?: throw ExportFailure("SAVE")
          targets.committed(target.toString()); destination.ledger.complete(index)
        } catch (error: Throwable) {
          target?.let { targets.failed(it.toString()); targets.discard(it.toString()) }
          // Failed single-file target is relinquished, never silently reused after deletion.
          if (!destination.tree) { destinations.remove(token); targets.detach(token) }
          if (error is ExportFailure && error.reason in listOf("CANCELLED", "LOCKED", "EXPIRED")) { stopped = true; break }
          failed += 1
        }
      }
      if (destination.ledger.pending().isEmpty()) { destinations.remove(token); targets.detach(token) }
      cleanupFeedback().apply {
        putInt("saved", destination.ledger.savedCount()); putInt("failed", failed)
        putInt("unprocessed", destination.ledger.pending().size - failed); putBoolean("stopped", stopped)
        putBoolean("destinationReleased", !destinations.containsKey(token))
      }
    } finally { destination.busy.set(false) }
  }
  @ReactMethod fun share(id: String, promise: Promise) {
    try {
      val task = task(id)
      if (!task.busy.compareAndSet(false, true)) throw ExportFailure("BUSY")
      executor.execute {
        val leaseId = UUID.randomUUID().toString(); val staging = File(task.directory, "delivery-$leaseId")
        try {
          check(task); authority.verify(task.grant)
          ExportFiles.checkBudget(context, task.files.sumOf { it.length() })
          if (!staging.mkdir()) throw ExportFailure("STORAGE")
          task.files.forEach { file -> file.inputStream().use { input -> File(staging, file.name).outputStream().use { output -> ExportCopy.transfer(input, output, gate) { check(task) } } } }
          main.post {
            val delivery = File(ExportFiles.shared(context), leaseId)
            try {
              check(task)
              val activity = context.currentActivity ?: throw ExportFailure("ACTIVITY")
              synchronized(ExportFiles) { ExportFiles.publishLease(staging); if (!staging.renameTo(delivery)) throw ExportFailure("STORAGE") }
              val intent = shareIntent(ArrayList(task.files.map { ExportFiles.uri(context, File(delivery, it.name)) }), task.format)
              synchronized(gate) { check(task); activity.startActivity(Intent.createChooser(intent, null).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)) }
              promise.resolve("opened")
            } catch (error: Throwable) { ExportFiles.removeShared(context, delivery); fail(promise, error) }
            finally { staging.deleteRecursively(); task.busy.set(false) }
          }
        } catch (error: Throwable) { staging.deleteRecursively(); task.busy.set(false); fail(promise, error) }
      }
    } catch (error: Throwable) { fail(promise, error) }
  }
  companion object {
    private const val PICKER_REQUEST = 6319
    internal fun bindPdfPages(pages: ReadableArray, sources: Map<String, File>): ReadableArray {
      val nativePages = pages.toArrayList().map { raw ->
        @Suppress("UNCHECKED_CAST") val page = raw as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST") val elements = page["elements"] as List<MutableMap<String, Any?>>
        elements.forEach { element -> if (element["type"] == "image") {
          val file = sources[element["uri"] as? String] ?: throw ExportFailure("SOURCE")
          element["uri"] = Uri.fromFile(file).toString()
        } }
        page
      }
      // toArrayList recursively produces Map/List. fromList supports Bundle, NOT Map.
      return Arguments.makeNativeArray(nativePages)
    }
    internal fun destinationIntent(count: Int, format: String): Intent {
      val intent = if (count > 1) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE) else Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE); type = if (format == "pdf") "application/pdf" else "image/jpeg"
        putExtra(Intent.EXTRA_TITLE, "export-${UUID.randomUUID()}-001.${if (format == "pdf") "pdf" else "jpg"}")
      }
      return intent.apply {
        addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        putExtra(Intent.EXTRA_LOCAL_ONLY, true)
      }
    }
    internal fun shareIntent(uris: ArrayList<Uri>, format: String): Intent {
      require(uris.size in 1..50 && uris.all { it.scheme == "content" })
      require(format == "images" || (format == "pdf" && uris.size == 1))
      return Intent(if (uris.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).apply {
        type = if (format == "pdf") "application/pdf" else "image/jpeg"
        if (uris.size > 1) putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris) else putExtra(Intent.EXTRA_STREAM, uris[0])
        clipData = ClipData.newRawUri("Export", uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
    }
  }
}
