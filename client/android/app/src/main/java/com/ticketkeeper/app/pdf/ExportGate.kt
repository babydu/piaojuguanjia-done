package com.ticketkeeper.app.pdf

/** No Android dependency: lifecycle/authorization transitions can be tested on the JVM. */
internal class ExportGate {
  @Volatile var foreground = false
    private set
  private var revoked = -1L
  private var session: String? = null
  private var sessionDeadline = 0L
  private var epoch = 0L
  @Synchronized fun openSession(now: Long): String {
    if (!foreground) throw ExportFailure("LOCKED")
    revoke(epoch); epoch += 1; sessionDeadline = now + 300_000
    session = java.util.UUID.randomUUID().toString()
    return session!!
  }
  @Synchronized fun closeSession() { session = null; sessionDeadline = 0; revoke(epoch) }
  @Synchronized fun authorize(token: String?, privateTask: Boolean, now: Long): Pair<Long, Long> {
    if (!privateTask) return -1L to now + 300_000
    if (!foreground || token == null || token != session || now >= sessionDeadline) throw ExportFailure("LOCKED")
    return epoch to sessionDeadline
  }
  /** Short authorization boundary only; never execute provider I/O under this monitor. */
  @Synchronized fun admit(checkpoint: () -> Unit) { checkpoint() }
  @Synchronized fun cancel(cancelled: java.util.concurrent.atomic.AtomicBoolean) { cancelled.set(true) }
  @Synchronized fun resume() { foreground = true }
  @Synchronized fun pause(generations: Collection<Long>) {
    foreground = false
    closeSession()
    generations.forEach { revoke(it) }
  }
  @Synchronized fun revoke(generation: Long) { revoked = maxOf(revoked, generation) }
  @Synchronized fun check(privateTask: Boolean, generation: Long, deadline: Long, now: Long, cancelled: Boolean) {
    if (cancelled) throw ExportFailure("CANCELLED")
    if (now >= deadline) throw ExportFailure("EXPIRED")
    if (privateTask && (!foreground || generation <= revoked)) throw ExportFailure("LOCKED")
  }
}

internal class ExportSaveLedger(val count: Int) {
  private val saved = mutableSetOf<Int>()
  fun pending(): List<Int> = (0 until count).filterNot { saved.contains(it) }
  fun complete(index: Int) { require(index in 0 until count); saved.add(index) }
  fun savedCount(): Int = saved.size
}
