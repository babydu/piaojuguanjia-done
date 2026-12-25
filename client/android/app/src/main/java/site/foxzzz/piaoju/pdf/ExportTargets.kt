package com.ticketkeeper.app.pdf

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Executor-confined provider I/O; never call from UI or the export admission monitor.
 * Only newly created documents are owned. Roots authorize access, never deletion of the directory.
 * URI-only v2 journal retains root/child relationships and grant ownership across process death.
 * Legacy arrays have unknown grant ownership: clean their owned children, never release their grants.
 */
internal class ExportTargets(
  private val journal: File,
  private val delete: (String) -> Boolean,
  private val permissions: () -> Map<String, Permission> = { emptyMap() },
  private val take: (String, Int) -> Unit = { _, _ -> },
  private val release: (String, Int) -> Unit = { _, _ -> }
) {
  data class Permission(val flags: Int, val time: Long)
  private data class Target(var state: String, val root: String?)
  private data class Grant(val uri: String, var returnedFlags: Int, var flags: Int = 0, var ownedFlags: Int = 0, var time: Long = 0, var pending: Boolean = false, var releaseFailed: Boolean = false)
  private val targets = linkedMapOf<String, Target>()
  private val grants = linkedMapOf<String, Grant>()
  private val destinations = mutableMapOf<String, String>() // Live references do not survive process death.
  private var unreadable = false
  init {
    if (journal.exists()) try {
      val text = journal.readText().trim()
      val array: JSONArray
      if (text.startsWith("[")) array = JSONArray(text)
      else {
        val data = JSONObject(text); require(data.getInt("version") == 2)
        val roots = data.getJSONArray("grants")
        for (i in 0 until roots.length()) {
          val item = roots.getJSONObject(i); val uri = item.getString("uri")
          require(uri.startsWith("content://") && !grants.containsKey(uri))
          val grant = Grant(uri, item.getInt("returnedFlags"), item.getInt("flags"), item.getInt("ownedFlags"), item.getLong("time"), item.getBoolean("pending"), item.getBoolean("releaseFailed"))
          require(grant.flags in 0..MODES && grant.ownedFlags in 0..MODES && grant.ownedFlags and grant.flags == grant.ownedFlags)
          grants[uri] = grant
        }
        array = data.getJSONArray("targets")
      }
      for (i in 0 until array.length()) {
        val item = array.getJSONObject(i); val state = item.getString("state"); val uri = item.getString("uri")
        val root = if (item.has("root")) item.getString("root") else null
        require(state in listOf("owned", "writing", "uncertain", "committed", "residual"))
        require(uri.startsWith("content://") && !targets.containsKey(uri) && (root == null || grants.containsKey(root)))
        targets[uri] = Target(if (state == "writing") "uncertain" else state, root)
      }
    } catch (_: Exception) { targets.clear(); grants.clear(); unreadable = true }
  }
  private fun persist() {
    if (unreadable) throw ExportFailure("STORAGE") // Never overwrite a damaged or unknown journal.
    journal.parentFile?.mkdirs()
    val data = JSONObject().put("version", 2)
      .put("grants", JSONArray(grants.values.map { g -> JSONObject().put("uri", g.uri).put("returnedFlags", g.returnedFlags).put("flags", g.flags).put("ownedFlags", g.ownedFlags).put("time", g.time).put("pending", g.pending).put("releaseFailed", g.releaseFailed) }))
      .put("targets", JSONArray(targets.map { (uri, target) -> JSONObject().put("uri", uri).put("state", target.state).apply { target.root?.let { put("root", it) } } }))
    val temp = File(journal.path + ".tmp")
    temp.outputStream().use { output -> output.write(data.toString().toByteArray(Charsets.UTF_8)); output.fd.sync() }
    if (!temp.renameTo(journal)) throw ExportFailure("STORAGE")
  }
  private fun persisted(): Boolean = try { persist(); true } catch (_: Exception) { false }

  /** Called only with a system picker result. Existing grants are borrowed, not ours to release. */
  fun attach(token: String, uri: String, tree: Boolean, returnedFlags: Int) {
    val grant = grants.getOrPut(uri) { Grant(uri, returnedFlags) }
    destinations[token] = uri
    if (!tree) targets[uri] = Target("owned", uri)
    try {
      persist() // Record ownership BEFORE trying to retain the OS grant.
      val before = permissions()[uri]
      val modes = returnedFlags and MODES
      grant.returnedFlags = returnedFlags
      if (returnedFlags and PERSISTABLE != 0 && modes != 0 && ((before?.flags ?: 0) and modes) != modes) {
        grant.pending = true; persist()
        try { take(uri, modes) } catch (_: Exception) { /* Temporary access can still work; report recovery limitation. */ }
        val after = permissions()[uri]
        // If any permission predated this acquisition, it belongs to another use: never revoke it.
        grant.ownedFlags = if (before == null && after != null) after.flags and modes else 0
        grant.flags = after?.flags ?: 0; grant.time = after?.time ?: 0
        grant.pending = false
      } else {
        // A different persisted timestamp/mode set means the grant was reused outside this owner.
        if (before == null || before.time != grant.time || before.flags != grant.flags) grant.ownedFlags = 0
        grant.flags = before?.flags ?: 0; grant.time = before?.time ?: 0
      }
      persist()
    } catch (error: Exception) {
      destinations.remove(token)
      if (!tree) discard(uri)
      releaseIdle()
      throw error
    }
  }
  fun detach(token: String) {
    destinations.remove(token)
    releaseIdle()
  }
  fun own(uri: String, root: String? = null) {
    if (root != null && !grants.containsKey(root)) throw ExportFailure("DESTINATION")
    if (targets.containsKey(uri)) throw ExportFailure("DESTINATION")
    targets[uri] = Target("owned", root)
    try { persist() } catch (error: Exception) { discard(uri); throw error }
  }
  fun writing(uri: String) {
    val target = targets[uri] ?: throw ExportFailure("DESTINATION")
    if (target.state != "owned") throw ExportFailure("DESTINATION")
    target.state = "writing"; persist()
  }
  fun failed(uri: String) { targets[uri]?.let { if (it.state == "writing") { it.state = "owned"; persisted() } } }
  fun committed(uri: String) {
    val target = targets[uri] ?: return
    target.state = "committed"
    if (!persisted()) { target.state = "uncertain"; return } // Never turn successful output into deletable ownership.
    targets.remove(uri)
    releaseIdle() // Also persists removal before any permission release.
  }
  fun discard(uri: String): Boolean {
    val target = targets[uri] ?: return true
    if (target.state in listOf("writing", "uncertain", "committed")) return false
    val removed = try { delete(uri) } catch (_: Exception) { false }
    if (removed) targets.remove(uri) else target.state = "residual"
    releaseIdle()
    return removed
  }
  /** Startup: no live destinations; preserve uncertain writes and their root permissions. */
  fun cleanup() {
    targets.filterValues { it.state == "committed" }.keys.toList().forEach { targets.remove(it) }
    targets.filterValues { it.state == "residual" || !destinations.containsValue(it.root) }.keys.toList().forEach { discard(it) }
    releaseIdle()
  }
  private fun releaseIdle() {
    // A failed journal write must not revoke permission needed by the last durable child record.
    if (!persisted()) return
    for (grant in grants.values.toList()) {
      // Legacy children have no root mapping. Do not guess that a newly retained grant is unrelated.
      if (destinations.containsValue(grant.uri) || targets.values.any { it.root == null || it.root == grant.uri }) continue
      if (grant.pending) continue // Crash during acquisition: ownership is ambiguous; report, never guess.
      if (grant.ownedFlags != 0) {
        try {
          val current = permissions()[grant.uri]
          if (current != null && current.flags == grant.flags && current.time == grant.time) release(grant.uri, grant.ownedFlags)
          // Changed grants are conservatively treated as shared, never revoked.
        } catch (_: Exception) { grant.releaseFailed = true; persisted(); continue }
      }
      grants.remove(grant.uri)
      if (!persisted()) { grants[grant.uri] = grant; return }
    }
  }
  fun residualCount() = if (unreadable) -1 else targets.values.count { it.state in listOf("residual", "uncertain") }
  fun recoveryLimitedCount(): Int {
    if (unreadable) return -1
    val current = try { permissions() } catch (_: Exception) { return -1 }
    return grants.values.count { g -> g.pending || g.releaseFailed || ((current[g.uri]?.flags ?: 0) and WRITE) == 0 } + targets.values.count { it.root == null }
  }
  companion object {
    const val MODES = 3 // Android FLAG_GRANT_READ_URI_PERMISSION | FLAG_GRANT_WRITE_URI_PERMISSION
    const val WRITE = 2
    const val PERSISTABLE = 64
  }
}
