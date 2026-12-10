package com.ticketkeeper.app.pdf

import org.junit.Assert.*
import org.junit.Test

class ExportGateTest {
  private fun rejected(code: String, body: () -> Unit) {
    try { body(); fail("Expected rejection") } catch (error: ExportFailure) { assertEquals(code, error.reason) }
  }
  @Test fun foregroundGenerationAndDeadlineAreRequired() {
    val gate = ExportGate()
    rejected("LOCKED") { gate.check(true, 1, 100, 10, false) }
    gate.resume(); gate.check(true, 1, 100, 10, false)
    rejected("EXPIRED") { gate.check(true, 1, 100, 100, false) }
    rejected("CANCELLED") { gate.check(true, 1, 100, 10, true) }
  }
  @Test fun pickerReturnCannotReviveOldAuthorization() {
    val gate = ExportGate(); gate.resume()
    gate.pause(listOf(3)); gate.resume()
    rejected("LOCKED") { gate.check(true, 3, 100, 10, false) }
    gate.check(true, 5, 100, 10, false)
    gate.revoke(5)
    rejected("LOCKED") { gate.check(true, 5, 100, 10, false) }
    gate.revoke(1) // An out-of-order message must not lower the high-water mark.
    rejected("LOCKED") { gate.check(true, 3, 100, 10, false) }
  }
  @Test fun publicTaskStillHonorsCancelAndTtl() {
    val gate = ExportGate()
    gate.check(false, 0, 100, 10, false)
    rejected("EXPIRED") { gate.check(false, 0, 100, 100, false) }
    rejected("CANCELLED") { gate.check(false, 0, 100, 10, true) }
  }
  @Test fun retryNeverRewritesSuccessfulFiles() {
    val ledger = ExportSaveLedger(4)
    ledger.complete(0); ledger.complete(2); ledger.complete(0)
    assertEquals(listOf(1, 3), ledger.pending()); assertEquals(2, ledger.savedCount())
    ledger.complete(1); ledger.complete(3)
    assertEquals(emptyList<Int>(), ledger.pending())
  }
}
