package com.ticketkeeper.app.security

import android.util.Base64
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.concurrent.Executors

/**
 * 把密码派生（PBKDF2-HMAC-SHA256）放到原生后台线程执行。
 *
 * JS 端通过 NativeModules.TicketKeeperPrivacyCrypto.pbkdf2Sha256 调用；返回派生结果的
 * 标准 Base64（android.util.Base64.NO_WRAP = 标准字母表 + 填充，与 js-base64 默认一致）。
 * 任何异常都会 reject，由 JS 端回退到 @noble/hashes 兜底，保证功能不中断。
 */
class PrivacyCryptoModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  private val executor = Executors.newSingleThreadExecutor()

  override fun getName(): String = "TicketKeeperPrivacyCrypto"

  @ReactMethod
  fun pbkdf2Sha256(password: String, salt: String, iterations: Int, derivedLength: Int, promise: Promise) {
    executor.execute {
      try {
        val derived = PrivacyKdf.deriveSha256(password, salt, iterations, derivedLength)
        promise.resolve(Base64.encodeToString(derived, Base64.NO_WRAP))
      } catch (error: Throwable) {
        promise.reject("PBKDF2", error.message ?: "PBKDF2 派生失败")
      }
    }
  }

  override fun invalidate() {
    executor.shutdown()
    super.invalidate()
  }
}
