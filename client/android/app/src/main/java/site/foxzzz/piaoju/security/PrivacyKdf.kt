package com.ticketkeeper.app.security

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * 纯 Kotlin 实现的 PBKDF2-HMAC-SHA256（RFC 8018）。
 *
 * 为什么不用 SecretKeyFactory "PBKDF2WithHmacSHA256"：该算法在 Android 上的官方保障始于
 * API 26，而项目 minSdk 更低（Expo SDK 54）。改用 API 1 起必现的 Mac "HmacSHA256" 手写迭代，
 * 全版本兼容，且 Mac 走原生实现，21 万次迭代约几十毫秒，远快于 Hermes 上的纯 JS。
 *
 * 不依赖任何 Android 框架类（仅 javax.crypto，JVM 与 Android 通用），便于在本地 JVM 单元测试中
 * 对照标准向量验证。派生结果与 @noble/hashes 字节一致，已存的密码记录可直接验证通过。
 */
object PrivacyKdf {
  private const val HMAC_ALGORITHM = "HmacSHA256"
  private const val HASH_LENGTH = 32 // SHA-256 输出字节数

  const val MAX_ITERATIONS = 2_000_000
  const val MAX_DERIVED_LENGTH = 1024
  const val MAX_INPUT_LENGTH = 4096

  fun deriveSha256(password: String, salt: String, iterations: Int, derivedLength: Int): ByteArray {
    require(iterations in 1..MAX_ITERATIONS) { "iterations 超出范围" }
    require(derivedLength in 1..MAX_DERIVED_LENGTH) { "derivedLength 超出范围" }
    require(password.isNotEmpty() && password.length <= MAX_INPUT_LENGTH) { "password 超出范围" }
    require(salt.isNotEmpty() && salt.length <= MAX_INPUT_LENGTH) { "salt 超出范围" }

    val passwordBytes = password.toByteArray(Charsets.UTF_8)
    val saltBytes = salt.toByteArray(Charsets.UTF_8)

    val mac = Mac.getInstance(HMAC_ALGORITHM)
    mac.init(SecretKeySpec(passwordBytes, HMAC_ALGORITHM))

    val blockCount = (derivedLength + HASH_LENGTH - 1) / HASH_LENGTH
    val out = ByteArray(derivedLength)
    var outOffset = 0

    for (block in 1..blockCount) {
      // U_1 = PRF(Password, Salt || INT_32_BE(block))
      val blockInput = ByteArray(saltBytes.size + 4)
      System.arraycopy(saltBytes, 0, blockInput, 0, saltBytes.size)
      blockInput[saltBytes.size] = (block ushr 24).toByte()
      blockInput[saltBytes.size + 1] = (block ushr 16).toByte()
      blockInput[saltBytes.size + 2] = (block ushr 8).toByte()
      blockInput[saltBytes.size + 3] = block.toByte()

      var u = mac.doFinal(blockInput)
      val t = u.copyOf()
      // T = U_1 xor U_2 xor ... xor U_c
      for (round in 2..iterations) {
        u = mac.doFinal(u)
        for (k in t.indices) t[k] = (t[k].toInt() xor u[k].toInt()).toByte()
      }

      val copyLength = minOf(HASH_LENGTH, derivedLength - outOffset)
      System.arraycopy(t, 0, out, outOffset, copyLength)
      outOffset += copyLength
    }
    return out
  }
}
