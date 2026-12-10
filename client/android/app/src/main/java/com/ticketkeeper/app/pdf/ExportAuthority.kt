package com.ticketkeeper.app.pdf

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/** Internal storage bridge, not a defence against a compromised JS runtime or application UID.
 * Public metadata is read from disk. Encrypted metadata identities come ONLY from the storage
 * resolver after verified unlock; native independently forces privacy from disk markers/paths.
 * Render cannot register paths, select another source, or set lifetime/privacy/task identifiers.
 */
internal class ExportAuthority(filesRoot: File, cacheRoot: File, private val gate: ExportGate) {
  private val files = filesRoot.canonicalFile
  private val cache = cacheRoot.canonicalFile
  data class Stamp(val size: Long, val modified: Long, val hash: String) {
    companion object { fun of(file: File): Stamp {
      if (!file.isFile || file.canonicalFile != file.absoluteFile) throw ExportFailure("SOURCE")
      val md = MessageDigest.getInstance("SHA-256")
      file.inputStream().use { input -> val buffer = ByteArray(64 * 1024); while (true) { val n = input.read(buffer); if (n < 0) break; md.update(buffer, 0, n) } }
      return Stamp(file.length(), file.lastModified(), md.digest().joinToString("") { "%02x".format(it) })
    } }
  }
  data class Source(val handle: String, val ticketId: String, val imageId: String, val original: File, val resolved: File, val stamp: Stamp, var bound: Stamp? = null)
  data class Grant(val id: String, val privateTask: Boolean, val generation: Long, val deadline: Long, val format: String, val configuration: String, val metadata: List<Pair<File, Stamp>>, val sources: List<Source>, val binding: String)
  private fun safe(value: String): String {
    if (!Regex("^[A-Za-z0-9_-]{1,128}$").matches(value)) throw ExportFailure("SOURCE")
    return value
  }
  private fun child(parent: File, relative: String): File {
    val expected = File(parent.canonicalFile, relative).absoluteFile
    val result = expected.canonicalFile
    if (result != expected || !result.path.startsWith(parent.canonicalPath + File.separator)) throw ExportFailure("SOURCE")
    return result
  }
  fun register(ownerValue: String, selections: JSONArray, format: String, configuration: String, token: String?, now: Long): Grant {
    val owner = safe(ownerValue)
    if (format !in listOf("pdf", "images") || selections.length() !in 1..200) throw ExportFailure("REQUEST")
    val root = child(files, "TicketManager")
    val base = if (owner == "guest") root else child(root, owner)
    val selected = mutableListOf<Source>(); val metadata = mutableListOf<Pair<File, Stamp>>()
    val seen = mutableSetOf<String>(); var privateTask = false; var bytes = 0L
    for (i in 0 until selections.length()) {
      val selection = selections.getJSONObject(i)
      val id = safe(selection.getString("ticketId"))
      if (!seen.add(id)) throw ExportFailure("SOURCE")
      val directory = child(base, "tickets/$id")
      if (File(directory, ".private-migration.json").exists()) throw ExportFailure("SOURCE")
      val encrypted = child(directory, "meta.enc")
      val meta = if (encrypted.isFile) encrypted else child(directory, "meta.json")
      val stamp = Stamp.of(meta); metadata.add(meta to stamp)
      val value = if (encrypted.isFile) {
        gate.authorize(token, true, now)
        selection.getJSONObject("metadata")
      } else JSONObject(meta.readText())
      if (value.getString("id") != id || value.optString("trashedAt").let { it.isNotEmpty() && it != "null" } || value.getString("updatedAt") != selection.getString("updatedAt")) throw ExportFailure("SOURCE")
      val ticketPrivate = encrypted.isFile || value.optBoolean("isPrivate", false)
      // Reject attempted downgrades even at registration; render has no privacy field at all.
      if (ticketPrivate && !selection.getJSONObject("metadata").optBoolean("isPrivate", false)) throw ExportFailure("SOURCE")
      privateTask = privateTask || ticketPrivate
      val images = value.getJSONArray("images")
      val ids = selection.getJSONArray("imageIds"); val imageSeen = mutableSetOf<String>()
      for (j in 0 until ids.length()) {
        val imageId = ids.getString(j)
        if (!imageSeen.add(imageId)) throw ExportFailure("SOURCE")
        val matches = (0 until images.length()).map { images.getJSONObject(it) }.filter { it.getString("id") == imageId }
        if (matches.size != 1) throw ExportFailure("SOURCE")
        val relative = matches[0].getString("localPath")
        if (relative.contains("..") || !Regex("^images/[A-Za-z0-9_.-]+$").matches(relative)) throw ExportFailure("SOURCE")
        val original = child(directory, relative)
        val imagePrivate = relative.endsWith(".enc")
        if (imagePrivate && !ticketPrivate) throw ExportFailure("SOURCE")
        if (!original.isFile || original.length() !in 1..ExportBudget.SINGLE) throw ExportFailure("IMAGE_BUDGET")
        val sourceStamp = Stamp.of(original)
        if (sourceStamp.size !in 1..ExportBudget.SINGLE) throw ExportFailure("IMAGE_BUDGET")
        bytes += sourceStamp.size
        if (bytes > ExportBudget.TOTAL) throw ExportFailure("IMAGE_BUDGET")
        val resolved = if (imagePrivate) child(cache, "TicketManager-private/$owner/active/$id/${original.name.removeSuffix(".enc")}") else original
        selected.add(Source(UUID.randomUUID().toString(), id, imageId, original, resolved, sourceStamp))
      }
    }
    ExportBudget.images(format, selected.size)
    val (generation, deadline) = gate.authorize(token, privateTask, now)
    val binding = digest((owner + format + configuration + metadata.joinToString { it.second.hash } + selected.joinToString { it.ticketId + it.imageId + it.stamp.hash }).toByteArray())
    return Grant(UUID.randomUUID().toString(), privateTask, generation, deadline, format, configuration, metadata, selected, binding)
  }
  fun verify(grant: Grant) {
    grant.metadata.forEach { (file, stamp) -> if (Stamp.of(file) != stamp) throw ExportFailure("SOURCE") }
    grant.sources.forEach { if (Stamp.of(it.original) != it.stamp) throw ExportFailure("SOURCE") }
  }
  fun bind(grant: Grant) {
    verify(grant)
    var bytes = 0L
    grant.sources.forEach {
      val stamp = Stamp.of(it.resolved)
      if (stamp.size !in 1..ExportBudget.SINGLE) throw ExportFailure("IMAGE_BUDGET")
      bytes += stamp.size; if (bytes > ExportBudget.TOTAL) throw ExportFailure("IMAGE_BUDGET")
      it.bound = stamp
    }
  }
  fun source(grant: Grant, handle: String): File {
    val source = grant.sources.singleOrNull { it.handle == handle } ?: throw ExportFailure("SOURCE")
    if (source.bound == null || Stamp.of(source.resolved) != source.bound || Stamp.of(source.original) != source.stamp) throw ExportFailure("SOURCE")
    return source.resolved
  }
  companion object {
    fun validateRenderFields(fields: Set<String>) {
      if (fields != setOf("id", "pages")) throw ExportFailure("REQUEST")
    }
    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
  }
}
