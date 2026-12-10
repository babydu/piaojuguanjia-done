package com.ticketkeeper.app.pdf

import com.facebook.react.bridge.JavaOnlyMap
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.*
import java.nio.file.Files
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class ExportReworkTest {
  private fun rejects(body: () -> Unit) { try { body(); fail("Expected rejection") } catch (_: ExportFailure) { } }
  @Test fun watermarkRejectsFractionsNonFiniteAndWrongTypesWithoutTruncation() {
    listOf<Any>(120.9, 72.1, Double.NaN, Double.POSITIVE_INFINITY, "120", true).forEach { gap ->
      rejects { ExportWatermark.parse(JavaOnlyMap.of("text", "中文用途", "opacity", 0.25, "gap", gap)) }
    }
  }
  @Test fun productionJsonWatermarkRejectsStringNumbersAndFractionalGaps() {
    listOf<Any>(120.9, 72.1, "120", true).forEach { gap ->
      rejects { ExportWatermark.fromJson(JSONObject().put("text", "中文用途").put("opacity", 0.25).put("gap", gap)) }
    }
    rejects { ExportWatermark.fromJson(JSONObject().put("text", "用途").put("opacity", "0.25").put("gap", 120)) }
    listOf(180, 120, 72).forEach { gap -> assertEquals(gap, ExportWatermark.fromJson(JSONObject().put("text", " 繁體中文 ").put("opacity", 0.1).put("gap", gap))!!.gap) }
  }
  @Test fun watermarkValidGapsUnicodeAndOpacityBoundaries() {
    listOf(180.0, 120.0, 72.0).forEach { gap -> listOf(0.1, 0.25, 1.0).forEach { opacity ->
      assertEquals(gap.toInt(), ExportWatermark.parse(JavaOnlyMap.of("text", " 繁體中文 ", "opacity", opacity, "gap", gap))!!.gap)
    } }
    listOf(-0.1, 0.09, 1.01, Double.NaN, Double.POSITIVE_INFINITY).forEach { rejects { ExportBudget.watermark("用途", it, 120.0) } }
    listOf("", "字".repeat(61), "a\nb", "a\u200bb").forEach { rejects { ExportBudget.watermark(it, 0.25, 120.0) } }
  }
  @Test fun pdfAndImageCountBudgetsAreDistinct() {
    listOf(6, 51, 1000).forEach { ExportBudget.images("pdf", it) }
    rejects { ExportBudget.images("pdf", 1001) }; rejects { ExportBudget.images("images", 51) }
    ExportBudget.images("images", 50)
  }
  @Test fun realOutputByteBudgetFailsBeforeOverflowWrite() {
    var writes = 0L
    val output = object : OutputStream() { override fun write(value: Int) { writes++ }; override fun write(b: ByteArray, off: Int, len: Int) { writes += len } }
    val bounded = ExportOutput(output); val block = ByteArray(1024 * 1024)
    repeat(256) { bounded.write(block) }; rejects { bounded.write(1) }
    assertEquals(ExportBudget.TOTAL, writes)
  }
  @Test fun blockingReadCancellationLockAndExpiryNeverAdmitWrite() {
    for (mode in listOf("cancel", "lock", "expiry")) {
      val gate = ExportGate(); gate.resume(); val token = gate.openSession(0); val auth = gate.authorize(token, true, 0)
      val cancelled = AtomicBoolean(); var now = 1L
      val entered = CountDownLatch(1); val resume = CountDownLatch(1); val done = CountDownLatch(1)
      val writes = AtomicInteger(); var error: Throwable? = null
      val input = object : InputStream() { override fun read() = -1; override fun read(b: ByteArray, off: Int, len: Int): Int { entered.countDown(); assertTrue(resume.await(3, TimeUnit.SECONDS)); return 1 } }
      thread {
        try { ExportCopy.transfer(input, object : OutputStream() { override fun write(value: Int) { writes.incrementAndGet() } }, gate) { gate.check(true, auth.first, auth.second, now, cancelled.get()) } }
        catch (caught: Throwable) { error = caught } finally { done.countDown() }
      }
      assertTrue(entered.await(3, TimeUnit.SECONDS))
      when (mode) { "cancel" -> gate.cancel(cancelled); "lock" -> gate.pause(listOf(auth.first)); else -> now = auth.second }
      assertEquals(1L, done.count) // Cancellation does not claim that blocked I/O/cleanup completed.
      resume.countDown(); assertTrue(done.await(3, TimeUnit.SECONDS)); assertTrue(error is ExportFailure); assertEquals(0, writes.get())
    }
  }
  @Test fun cancellingAlreadyAdmittedWriteDoesNotBlockGateOrStartNextBlock() {
    val gate = ExportGate(); val cancelled = AtomicBoolean(); val entered = CountDownLatch(1); val resume = CountDownLatch(1); val done = CountDownLatch(1); val writes = AtomicInteger()
    thread {
      try { ExportCopy.transfer(ByteArrayInputStream(ByteArray(130000)), object : OutputStream() {
        override fun write(value: Int) = Unit
        override fun write(b: ByteArray, off: Int, len: Int) { writes.incrementAndGet(); entered.countDown(); assertTrue(resume.await(3, TimeUnit.SECONDS)) }
      }, gate) { gate.check(false, -1, Long.MAX_VALUE, 0, cancelled.get()) } } catch (_: ExportFailure) { } finally { done.countDown() }
    }
    assertTrue(entered.await(3, TimeUnit.SECONDS)); gate.cancel(cancelled) // Returns while provider remains blocked.
    assertEquals(1L, done.count); resume.countDown(); assertTrue(done.await(3, TimeUnit.SECONDS)); assertEquals(1, writes.get())
  }
  private fun fixture(body: (File, File, ExportGate, ExportAuthority) -> Unit) {
    val root = Files.createTempDirectory("synthetic-export-").toFile()
    try { val files = File(root, "files").apply { mkdir() }; val cache = File(root, "cache").apply { mkdir() }; val gate = ExportGate(); gate.resume(); body(files, cache, gate, ExportAuthority(files, cache, gate)) }
    finally { root.deleteRecursively() }
  }
  private fun ticket(files: File, id: String = "a", private: Boolean = false, count: Int = 1): JSONObject {
    val directory = File(files, "TicketManager/tickets/$id/images").apply { mkdirs() }
    val images = JSONArray()
    repeat(count) { i -> val name = "source-$i.jpg${if (private) ".enc" else ""}"; File(directory, name).writeText("synthetic-$i"); images.put(JSONObject().put("id", "$id-$i").put("localPath", "images/$name")) }
    val meta = JSONObject().put("id", id).put("updatedAt", "1").put("isPrivate", private).put("images", images)
    File(directory.parentFile, if (private) "meta.enc" else "meta.json").writeText(if (private) "synthetic-encrypted" else meta.toString())
    return meta
  }
  private fun selection(meta: JSONObject, ids: List<String> = (0 until meta.getJSONArray("images").length()).map { meta.getJSONArray("images").getJSONObject(it).getString("id") }) = JSONArray().put(JSONObject().put("ticketId", meta.getString("id")).put("updatedAt", "1").put("metadata", meta).put("imageIds", JSONArray(ids)))
  @Test fun registeredPublicAndPrivateSourcesUseNativeIdentityAndLifetime() = fixture { files, cache, gate, authority ->
    val public = ticket(files); val grant = authority.register("guest", selection(public), "pdf", "{}", null, 1)
    authority.bind(grant); assertFalse(grant.privateTask); assertEquals("synthetic-0", authority.source(grant, grant.sources[0].handle).readText())
    val private = ticket(files, "b", true); val token = gate.openSession(1)
    val secret = authority.register("guest", selection(private), "pdf", "{}", token, 2)
    assertTrue(secret.privateTask); assertEquals(300001L, secret.deadline)
    File(cache, "TicketManager-private/guest/active/b/source-0.jpg").apply { parentFile!!.mkdirs(); writeText("synthetic-clear") }
    authority.bind(secret); assertEquals("synthetic-clear", authority.source(secret, secret.sources[0].handle).readText())
    rejects { authority.source(secret, grant.sources[0].handle) }; rejects { authority.source(secret, "unknown") }
    gate.pause(listOf(secret.generation)); gate.resume(); rejects { gate.check(true, secret.generation, secret.deadline, 3, false) }
    val fresh = gate.openSession(3); rejects { authority.register("guest", selection(private), "pdf", "{}", token, 4) }
    assertNotEquals(token, fresh); rejects { gate.check(true, secret.generation, secret.deadline, 4, false) }
  }
  @Test fun privateMetadataDowngradeAndUnregisteredPathsFailClosed() = fixture { files, _, gate, authority ->
    val private = ticket(files, private = true); val token = gate.openSession(0)
    rejects { authority.register("guest", selection(private), "pdf", "{}", null, 1) }
    private.put("isPrivate", false); rejects { authority.register("guest", selection(private), "pdf", "{}", token, 1) }
    val public = ticket(files, "b")
    for (path in listOf("file:///cache/secret.jpg", "../../cache/secret.jpg", "images/../../meta.json", "export-transfer/x.jpg")) {
      public.getJSONArray("images").getJSONObject(0).put("localPath", path)
      File(files, "TicketManager/tickets/b/meta.json").writeText(public.toString())
      rejects { authority.register("guest", selection(public), "pdf", "{}", null, 1) }
    }
  }
  @Test fun crossTicketSelectionSourceChangesAndForgedSessionAreRejected() = fixture { files, _, _, authority ->
    val a = ticket(files); ticket(files, "b")
    rejects { authority.register("guest", selection(a, listOf("b-0")), "pdf", "{}", null, 1) }
    val grant = authority.register("guest", selection(a), "pdf", "{}", null, 1)
    grant.sources[0].original.writeText("changed"); rejects { authority.bind(grant) }
    val private = ticket(files, "p", true)
    rejects { authority.register("guest", selection(private), "pdf", "{\"generation\":999,\"deadline\":9999999999}", "forged", 1) }
  }
  @Test fun renderCannotSupplyPathsPrivacyOrFutureAuthorization() {
    ExportAuthority.validateRenderFields(setOf("id", "pages"))
    listOf("privateTask", "generation", "deadline", "key", "sources", "format", "watermark").forEach { field -> rejects { ExportAuthority.validateRenderFields(setOf("id", "pages", field)) } }
  }
  @Test fun canonicalSourceCannotAliasPrivateCacheOrOtherTaskOutput() = fixture { files, cache, _, authority ->
    val a = ticket(files)
    val source = File(files, "TicketManager/tickets/a/images/source-0.jpg")
    val target = File(cache, "export-transfer/other.jpg").apply { parentFile!!.mkdirs(); writeText("synthetic-other-task") }
    source.delete(); Files.createSymbolicLink(source.toPath(), target.toPath())
    rejects { authority.register("guest", selection(a), "pdf", "{}", null, 0) }
  }
  @Test fun changedResolvedPrivateCacheCannotReuseBoundHandle() = fixture { files, cache, gate, authority ->
    val a = ticket(files, private = true); val token = gate.openSession(0)
    val grant = authority.register("guest", selection(a), "pdf", "{}", token, 1)
    val resolved = File(cache, "TicketManager-private/guest/active/a/source-0.jpg").apply { parentFile!!.mkdirs(); writeText("synthetic-first") }
    authority.bind(grant); resolved.writeText("synthetic-changed")
    rejects { authority.source(grant, grant.sources[0].handle) }
  }
  @Test fun knownFailedWriteCleansButUnknownCrashWriteNeverDeletesPossibleSuccess() {
    val root = Files.createTempDirectory("synthetic-target-failure-").toFile()
    try {
      var deletes = 0
      val targets = ExportTargets(File(root, "pending.json"), { deletes++; true })
      targets.own("content://new/failed"); targets.writing("content://new/failed"); targets.failed("content://new/failed")
      assertTrue(targets.discard("content://new/failed")); assertEquals(1, deletes)
    } finally { root.deleteRecursively() }
  }
  @Test fun nativeThousandImageRegistrationBoundary() = fixture { files, _, _, authority ->
    val value = ticket(files, count = 1000)
    assertEquals(1000, authority.register("guest", selection(value), "pdf", "{}", null, 0).sources.size)
    rejects { authority.register("guest", selection(value), "images", "{}", null, 0) }
  }
  @Test fun unreadableJournalIsPreservedAndNewUnjournaledTargetIsCleaned() {
    val root = Files.createTempDirectory("synthetic-target-journal-").toFile()
    try {
      val journal = File(root, "pending.json").apply { writeText("invalid-synthetic-journal") }
      val deleted = mutableListOf<String>()
      val targets = ExportTargets(journal, { deleted.add(it); true })
      targets.cleanup(); assertEquals(-1, targets.residualCount())
      rejects { targets.own("content://new/unrecorded") }
      assertEquals(listOf("content://new/unrecorded"), deleted)
      assertEquals("invalid-synthetic-journal", journal.readText())
    } finally { root.deleteRecursively() }
  }
  private class GrantProvider {
    val root = "content://synthetic/tree/root"
    val permissions = mutableMapOf<String, ExportTargets.Permission>()
    val taken = mutableListOf<Pair<String, Int>>()
    val released = mutableListOf<Pair<String, Int>>()
    val deleted = mutableListOf<String>()
    var refuseTake = false; var refuseDelete = false; var refuseRelease = false
    var afterTake: () -> Unit = {}
    fun targets(journal: File) = ExportTargets(journal, delete = { uri ->
      check(uri != root) // Root ownership must never become file ownership.
      check(permissions[root]?.flags?.and(2) == 2)
      if (refuseDelete) false else { deleted.add(uri); true }
    }, permissions = { permissions.toMap() }, take = { uri, flags ->
      taken.add(uri to flags)
      if (refuseTake) throw SecurityException("synthetic-denied")
      permissions[uri] = ExportTargets.Permission(flags, 123L); afterTake()
    }, release = { uri, flags ->
      if (refuseRelease) throw SecurityException("synthetic-release-denied")
      released.add(uri to flags); permissions.remove(uri)
    })
  }
  private fun grantFixture(body: (File, GrantProvider) -> Unit) {
    val root = Files.createTempDirectory("synthetic-grants-").toFile()
    try { body(File(root, "journal.json"), GrantProvider()) } finally { root.deleteRecursively() }
  }
  @Test fun treeAcquiresActualReturnedModesAndPersistsRootChildMapping() = grantFixture { journal, p ->
    val targets = p.targets(journal)
    targets.attach("destination", p.root, true, 67)
    assertEquals(listOf(p.root to 3), p.taken); assertEquals(0, targets.recoveryLimitedCount())
    targets.own("content://synthetic/child/one", p.root)
    val stored = JSONObject(journal.readText())
    assertEquals(p.root, stored.getJSONArray("targets").getJSONObject(0).getString("root"))
    assertEquals(67, stored.getJSONArray("grants").getJSONObject(0).getInt("returnedFlags"))
    assertEquals(3, stored.getJSONArray("grants").getJSONObject(0).getInt("ownedFlags"))
    targets.detach("destination"); assertTrue(p.released.isEmpty())
    targets.discard("content://synthetic/child/one"); assertEquals(listOf(p.root to 3), p.released)
  }
  @Test fun deniedUnsupportedOrReadOnlyPersistenceReportsRecoveryLimitation() {
    for (mode in listOf("denied", "unsupported", "read-only")) grantFixture { journal, p ->
      p.refuseTake = mode == "denied"
      val targets = p.targets(journal)
      targets.attach("destination", p.root, true, if (mode == "unsupported") 3 else if (mode == "read-only") 65 else 67)
      assertEquals(1, targets.recoveryLimitedCount())
      assertEquals(if (mode == "unsupported") 0 else 1, p.taken.size)
      if (mode == "read-only") assertEquals(1, p.taken.single().second)
      targets.detach("destination")
      assertEquals(0, targets.recoveryLimitedCount())
    }
  }
  @Test fun restartCleansOwnedAndResidualChildrenUsingRetainedRootPermission() = grantFixture { journal, p ->
    val targets = p.targets(journal); targets.attach("destination", p.root, true, 67)
    targets.own("content://synthetic/child/owned", p.root)
    targets.own("content://synthetic/child/residual", p.root)
    p.refuseDelete = true; assertFalse(targets.discard("content://synthetic/child/residual"))
    p.refuseDelete = false
    val restart = p.targets(journal); restart.cleanup()
    assertEquals(setOf("content://synthetic/child/owned", "content://synthetic/child/residual"), p.deleted.toSet())
    assertEquals(listOf(p.root to 3), p.released); assertEquals(0, restart.residualCount())
  }
  @Test fun restartPreservesUncertainAndSuccessfulChildrenWithoutPrematureRootRelease() = grantFixture { journal, p ->
    val targets = p.targets(journal); targets.attach("destination", p.root, true, 67)
    targets.own("content://synthetic/child/success", p.root); targets.writing("content://synthetic/child/success"); targets.committed("content://synthetic/child/success")
    targets.own("content://synthetic/child/uncertain", p.root); targets.writing("content://synthetic/child/uncertain")
    val restart = p.targets(journal); restart.cleanup(); restart.cleanup()
    assertTrue(p.deleted.isEmpty()); assertTrue(p.released.isEmpty()); assertEquals(1, restart.residualCount())
    assertEquals(0, restart.recoveryLimitedCount())
  }
  @Test fun sameTreeDestinationsAndChildrenHoldPermissionUntilLastReferenceEnds() = grantFixture { journal, p ->
    val targets = p.targets(journal); targets.attach("first", p.root, true, 67); targets.attach("second", p.root, true, 67)
    targets.own("content://synthetic/child/one", p.root); targets.own("content://synthetic/child/two", p.root)
    targets.detach("first"); targets.discard("content://synthetic/child/one"); assertTrue(p.released.isEmpty())
    targets.writing("content://synthetic/child/two"); targets.committed("content://synthetic/child/two")
    assertTrue(p.released.isEmpty()); targets.detach("second")
    assertEquals(1, p.taken.size); assertEquals(listOf(p.root to 3), p.released)
    assertEquals(listOf("content://synthetic/child/one"), p.deleted)
  }
  @Test fun zeroChildCancelReplacementExpiryExitAndRestartReleaseOnlyOwnedGrants() {
    for (reason in listOf("cancel", "replace", "expiry", "exit", "restart")) grantFixture { journal, p ->
      val targets = p.targets(journal); targets.attach(reason, p.root, true, 67)
      if (reason == "restart") p.targets(journal).cleanup() else targets.detach(reason)
      assertEquals(listOf(p.root to 3), p.released); assertTrue(p.deleted.isEmpty())
    }
  }
  @Test fun preexistingPartialAndExternallyReusedGrantsAreNeverRevoked() {
    for (flags in listOf(1, 3)) grantFixture { journal, p ->
      p.permissions[p.root] = ExportTargets.Permission(flags, 7)
      val targets = p.targets(journal); targets.attach("borrower", p.root, true, 67); targets.detach("borrower")
      assertTrue(p.released.isEmpty()); assertNotNull(p.permissions[p.root])
    }
    grantFixture { journal, p ->
      val targets = p.targets(journal); targets.attach("owned", p.root, true, 67)
      p.permissions[p.root] = ExportTargets.Permission(3, 999) // Another purpose retook this OS grant.
      targets.detach("owned"); assertTrue(p.released.isEmpty())
    }
  }
  @Test fun releaseFailureRemainsJournaledAndRetriesWithoutDeletingSuccess() = grantFixture { journal, p ->
    val targets = p.targets(journal); targets.attach("destination", p.root, true, 67)
    targets.own("content://synthetic/child/success", p.root); targets.writing("content://synthetic/child/success"); targets.committed("content://synthetic/child/success")
    p.refuseRelease = true; targets.detach("destination"); assertEquals(1, targets.recoveryLimitedCount())
    assertEquals(1, JSONObject(journal.readText()).getJSONArray("grants").length())
    p.refuseRelease = false; p.targets(journal).cleanup()
    assertEquals(listOf(p.root to 3), p.released); assertTrue(p.deleted.isEmpty())
  }
  @Test fun journalFailureProtectsSuccessfulChildAndKeepsRecoveryGrant() = grantFixture { journal, p ->
    val targets = p.targets(journal); targets.attach("destination", p.root, true, 67)
    val child = "content://synthetic/child/success"
    targets.own(child, p.root); targets.writing(child)
    val blocker = File(journal.path + ".tmp").apply { mkdir() }
    targets.committed(child); targets.detach("destination")
    assertTrue(p.released.isEmpty()); assertTrue(p.deleted.isEmpty())
    blocker.delete(); val restart = p.targets(journal); restart.cleanup()
    assertEquals(1, restart.residualCount()); assertTrue(p.released.isEmpty()); assertTrue(p.deleted.isEmpty())
  }
  @Test fun acquisitionJournalFailureLeavesAmbiguousGrantReportedNotReleased() = grantFixture { journal, p ->
    val blocker = File(journal.path + ".tmp")
    p.afterTake = { blocker.mkdir() }
    try { p.targets(journal).attach("destination", p.root, true, 67); fail("Expected journal failure") } catch (_: IOException) { }
    assertTrue(p.released.isEmpty()); blocker.delete()
    val restart = p.targets(journal); restart.cleanup()
    assertEquals(1, restart.recoveryLimitedCount()); assertTrue(p.released.isEmpty())
  }
  @Test fun legacyJournalMigratesWithoutClaimingUnknownPermissionsAndCorruptionStaysIntact() = grantFixture { journal, p ->
    p.permissions[p.root] = ExportTargets.Permission(3, 1)
    journal.writeText("[{\"uri\":\"content://synthetic/child/legacy\",\"state\":\"owned\"}]")
    val targets = p.targets(journal); assertEquals(1, targets.recoveryLimitedCount()); targets.cleanup()
    assertEquals(listOf("content://synthetic/child/legacy"), p.deleted); assertTrue(p.released.isEmpty())
    assertEquals(2, JSONObject(journal.readText()).getInt("version"))
    journal.writeText("invalid")
    rejects { p.targets(journal).attach("destination", p.root, true, 67) }
    assertEquals("invalid", journal.readText()); assertTrue(p.taken.isEmpty()); assertTrue(p.released.isEmpty())
  }
  @Test fun legacyUnmappedChildrenPreventPrematureReleaseOfNewlyAcquiredRoot() {
    for (state in listOf("owned", "writing")) grantFixture { journal, p ->
      journal.writeText("[{\"uri\":\"content://synthetic/child/legacy\",\"state\":\"$state\"}]")
      val targets = p.targets(journal); targets.attach("destination", p.root, true, 67); targets.detach("destination")
      assertTrue(p.released.isEmpty())
      targets.cleanup()
      if (state == "owned") { assertEquals(listOf(p.root to 3), p.released); assertEquals(0, targets.recoveryLimitedCount()) }
      else { assertTrue(p.released.isEmpty()); assertTrue(p.deleted.isEmpty()); assertEquals(1, targets.residualCount()); assertEquals(1, targets.recoveryLimitedCount()) }
    }
  }
  @Test fun activeEmptyDocumentSurvivesSweepAndIsCleanedOnAbandonment() = grantFixture { journal, p ->
    val child = "content://synthetic/child/new-document"
    val targets = p.targets(journal); targets.attach("destination", child, false, 67)
    p.permissions[p.root] = ExportTargets.Permission(3, 1) // Synthetic provider authorizes deletion.
    targets.cleanup(); assertTrue(p.deleted.isEmpty()); assertTrue(p.released.isEmpty())
    targets.discard(child); assertTrue(p.released.isEmpty()); targets.detach("destination")
    assertEquals(listOf(child), p.deleted); assertEquals(listOf(child to 3), p.released)
  }
  @Test fun pendingTargetOwnershipDeletionFailureCommitAndRestart() {
    val root = Files.createTempDirectory("synthetic-targets-").toFile()
    try {
      val deleted = mutableListOf<String>(); var allow = true
      val journal = File(root, "pending.json")
      val targets = ExportTargets(journal, { if (allow) { deleted.add(it); true } else false })
      targets.own("content://new/cancel"); assertTrue(targets.discard("content://new/cancel")); targets.discard("content://new/cancel")
      assertEquals(listOf("content://new/cancel"), deleted)
      targets.own("content://new/success"); targets.writing("content://new/success"); targets.committed("content://new/success"); targets.discard("content://new/success")
      targets.own("content://new/unsupported"); allow = false; assertFalse(targets.discard("content://new/unsupported")); assertEquals(1, targets.residualCount())
      targets.own("content://new/replaced"); targets.own("content://new/expired")
      targets.own("content://new/crash-during-write"); targets.writing("content://new/crash-during-write")
      val restart = ExportTargets(journal, { deleted.add(it); true }); restart.cleanup(); restart.cleanup()
      assertFalse(deleted.contains("content://new/success")); assertFalse(deleted.contains("content://new/crash-during-write"))
      assertTrue(deleted.containsAll(listOf("content://new/unsupported", "content://new/replaced", "content://new/expired")))
      assertEquals(1, restart.residualCount()); assertTrue(restart.discard("content://existing/not-owned"))
    } finally { root.deleteRecursively() }
  }
}
