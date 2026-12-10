package com.ticketkeeper.app.pdf

import java.io.InputStream
import java.io.OutputStream

internal object ExportCopy {
  /** Admission is the write's linearization point. Already admitted provider I/O cannot be revoked. */
  fun transfer(input: InputStream, output: OutputStream, gate: ExportGate, checkpoint: () -> Unit) {
    val buffer = ByteArray(64 * 1024)
    while (true) {
      checkpoint()
      val count = input.read(buffer)
      if (count < 0) break
      gate.admit(checkpoint) // AFTER potentially blocked read; no I/O under the gate monitor.
      output.write(buffer, 0, count)
    }
    gate.admit(checkpoint)
    output.flush()
  }
}
