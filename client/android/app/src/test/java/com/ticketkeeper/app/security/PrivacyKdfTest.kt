package com.ticketkeeper.app.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.Base64 as JvmBase64

/**
 * PrivacyKdf 的 JVM 单元测试（不依赖 Android 框架）。
 *
 * 用 PBKDF2-HMAC-SHA256 的标准向量校验实现，并确认“标准 Base64”与 JS 端 js-base64 的输出一致
 * ——后者保证升级后旧版本用 @noble/hashes 存下的密码记录仍能被原生路径验证通过。
 */
class PrivacyKdfTest {
  // 标准向量：P="password"，S="salt"，c=4096，dkLen=32
  private val expectedHex = "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a"
  private val expectedBase64 = "xeR41ZKIyEGqUw22hFxMjZYok6ABzk4RpJY4c6qYE0o="

  @Test
  fun matchesCanonicalVectorHex() {
    val derived = PrivacyKdf.deriveSha256("password", "salt", 4096, 32)
    // 注意：Byte 有符号，必须 and 0xFF 掩到无符号，否则 ≥0x80 的字节会被格式化为 8 位十六进制。
    assertEquals(expectedHex, derived.joinToString("") { "%02x".format(it.toInt() and 0xFF) })
  }

  @Test
  fun standardBase64MatchesNobleJsOutput() {
    val derived = PrivacyKdf.deriveSha256("password", "salt", 4096, 32)
    // 原生模块用 android.util.Base64.NO_WRAP，等价于 java.util.Base64 默认编码（标准字母表 + 填充）。
    assertEquals(expectedBase64, JvmBase64.getEncoder().encodeToString(derived))
  }

  @Test
  fun handlesDerivedLengthNotMultipleOfHashBlock() {
    val derived = PrivacyKdf.deriveSha256("password", "salt", 2, 20)
    assertEquals(20, derived.size)
  }

  @Test
  fun rejectsOutOfRangeInputs() {
    assertThrows(IllegalArgumentException::class.java) { PrivacyKdf.deriveSha256("password", "salt", 0, 32) }
    assertThrows(IllegalArgumentException::class.java) { PrivacyKdf.deriveSha256("password", "salt", 1, 0) }
    assertThrows(IllegalArgumentException::class.java) { PrivacyKdf.deriveSha256("", "salt", 1, 32) }
    assertThrows(IllegalArgumentException::class.java) { PrivacyKdf.deriveSha256("password", "", 1, 32) }
  }
}
