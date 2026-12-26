// The phone's keys for the crypto core (crypto objects spec, rule 31): P-256 keys made in the Android Keystore, in StrongBox where the phone
// has one and in the TEE otherwise, used by an alias, whose private halves never leave it. A background key signs without a prompt; a biometric
// key needs strong biometrics and is invalidated when they change; a passcode key also opens with the device credential; a vault key answers
// ECDH for the device's sealed storage. Small blobs are kept in the app's no-backup files. JavaScript passes aliases, messages and public
// points, and gets back public keys, DER signatures and x-coordinates.
package expo.modules.sylo.keys

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.File
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.KeyAgreement
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

private const val KEYSTORE = "AndroidKeyStore"

// Set in the app's manifest by the app's config for staging and local builds only: an emulator's Keystore keys are software keys.
private const val SOFTWARE_FALLBACK = "im.sylo.keys.SOFTWARE_FALLBACK"

private const val LOCK_ALIAS = "sylo.lock.ls"
private const val LOCK_BLOB = "lock.sealed"
private const val LOCK_AUTHENTICATORS = BIOMETRIC_STRONG or DEVICE_CREDENTIAL

private val BLOB_NAME = Regex("^[A-Za-z0-9._-]{1,128}$")
private val FOLDER_NAME = Regex("^[a-z][a-z-]{0,63}$")

class CancelledException : CodedException("the person cancelled the check")

class UnavailableException : CodedException("no check this key needs is set up on this phone")

class InvalidatedException : CodedException("the key no longer opens: the phone's biometrics changed")

class NoKeyException : CodedException("no key under this alias")

class NoSecureHardwareException : CodedException("this build makes keys only in StrongBox or the TEE, on Android 12 or later")

class KeyFailureException(detail: String, cause: Throwable? = null) : CodedException("the key operation failed: $detail", cause)

class SyloKeysModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("SyloKeys")

    // What a write left when the app stopped in it holds a sealed key: it goes at the next start, whether or not its name is asked for again.
    OnCreate {
      appContext.reactContext?.let { WholeFile.sweep(folder(it)) }
    }

    AsyncFunction("generate") { alias: String, role: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        throw NoSecureHardwareException()
      }
      generate(alias, role)
    }

    Function("publicKey") { alias: String ->
      (keyStore().getCertificate(alias)?.publicKey as? ECPublicKey)?.let(::encoded)
    }

    Function("signNow") { alias: String, message: ByteArray ->
      val signature = Signature.getInstance("SHA256withECDSA")
      signature.initSign(privateKey(alias))
      signature.update(message)
      signature.sign()
    }

    // The same background-key signature as `signNow`, on the IO pool: StrongBox holds the caller for ~300 ms (~500 ms after idle), which must
    // not be the JavaScript thread. Signs by alias with the same key and algorithm; it never exports or caches a key.
    AsyncFunction("signBackground") Coroutine { alias: String, message: ByteArray ->
      withContext(Dispatchers.IO) {
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initSign(privateKey(alias))
        signature.update(message)
        signature.sign()
      }
    }

    // A presence key signs only through BiometricPrompt's CryptoObject: the Keystore releases the operation once the person's check passes.
    AsyncFunction("sign") Coroutine { alias: String, message: ByteArray, prompt: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        throw NoSecureHardwareException()
      }
      signWithCheck(alias, message, prompt)
    }

    // StrongBox answers an ECDH in ~400 ms. It runs on the IO pool, not the JavaScript thread (which keeps drawing) and not the modules' shared
    // queue (which other modules' reads, secure storage's among them, wait on).
    AsyncFunction("agree") Coroutine { alias: String, point: ByteArray ->
      withContext(Dispatchers.IO) { agree(alias, point) }
    }

    Function("remove") { alias: String ->
      keyStore().deleteEntry(alias)
    }

    // The lock's sealed copy is this module's own: no page-facing call names it.
    Function("store") { name: String, bytes: ByteArray ->
      WholeFile.write(pageBlob(name), bytes)
    }

    Function("load") { name: String ->
      WholeFile.read(pageBlob(name))
    }

    Function("erase") { name: String ->
      WholeFile.erase(pageBlob(name))
    }

    Function("privateFolder") { name: String ->
      privateFolder(name)
    }

    Function("biometrics") {
      when (BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)) {
        BiometricManager.BIOMETRIC_SUCCESS -> "available"
        BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "not-enrolled"
        else -> "unavailable"
      }
    }

    Function("softwareFallback") {
      softwareAllowed()
    }

    // The Locked folder's custody (spec 2.3.3.2): its secret sealed under an AES-GCM Keystore key that needs the person's check for EVERY use (timeout 0, strong biometrics or
    // the device credential), released only through BiometricPrompt's CryptoObject. `lockKeep` seals (one check) and `lockOpen` opens (one check each time); no key ever leaves the Keystore.
    Function("lockAvailable") {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG or DEVICE_CREDENTIAL) == BiometricManager.BIOMETRIC_SUCCESS
    }

    AsyncFunction("lockKeep") Coroutine { secret: ByteArray, prompt: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        throw NoSecureHardwareException()
      }
      lockKeep(secret, prompt)
    }

    AsyncFunction("lockOpen") Coroutine { prompt: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        throw NoSecureHardwareException()
      }
      lockOpen(prompt)
    }

    Function("lockForget") {
      keyStore().deleteEntry(LOCK_ALIAS)
      WholeFile.erase(blob(LOCK_BLOB))
    }

    // Whether the key under `alias` makes the person pass a check before it signs: a staging build's software presence key does not.
    Function("asksPerson") { alias: String ->
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && keyInfo(alias).isUserAuthenticationRequired
    }
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun privateKey(alias: String): PrivateKey = keyStore().getKey(alias, null) as? PrivateKey ?: throw NoKeyException()

  private fun publicKeyOf(alias: String): ECPublicKey = keyStore().getCertificate(alias)?.publicKey as? ECPublicKey ?: throw NoKeyException()

  private fun softwareAllowed(): Boolean {
    @Suppress("DEPRECATION") // The flags overload needs API 33; this one reads the same metadata on every version.
    val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    return info.metaData?.getBoolean(SOFTWARE_FALLBACK, false) ?: false
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun generate(alias: String, role: String): Map<String, Any> {
    if (role == "presence-fallback" && !softwareAllowed()) {
      throw NoSecureHardwareException()
    }
    keyStore().deleteEntry(alias)
    if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)) {
      try {
        makeKey(alias, role, inStrongBox = true)
      } catch (unavailable: Exception) {
        // StrongBox may lack this key's purpose or the space for it: the TEE's comes next, and its own refusal is the one reported.
        keyStore().deleteEntry(alias)
        makeKey(alias, role, inStrongBox = false)
      }
    } else {
      makeKey(alias, role, inStrongBox = false)
    }
    val level = level(alias)
    if (level == "software" && !softwareAllowed()) {
      keyStore().deleteEntry(alias)
      throw NoSecureHardwareException()
    }
    return mapOf("publicKey" to encoded(publicKeyOf(alias)), "level" to level)
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun makeKey(alias: String, role: String, inStrongBox: Boolean) {
    val purpose = if (role == "vault") KeyProperties.PURPOSE_AGREE_KEY else KeyProperties.PURPOSE_SIGN
    val spec = KeyGenParameterSpec.Builder(alias, purpose).setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
    if (role != "vault") {
      spec.setDigests(KeyProperties.DIGEST_SHA256)
    }
    when (role) {
      "biometric" -> spec
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
        .setInvalidatedByBiometricEnrollment(true)
      "passcode" -> spec
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        .setInvalidatedByBiometricEnrollment(false)
      "background", "vault", "presence-fallback" -> Unit
      else -> throw KeyFailureException("no such role")
    }
    if (inStrongBox) {
      spec.setIsStrongBoxBacked(true)
    }
    try {
      val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE)
      generator.initialize(spec.build())
      generator.generateKeyPair()
    } catch (refused: java.security.InvalidAlgorithmParameterException) {
      // No biometrics enrolled, or no secure lock screen: the check this key would need isn't set up.
      throw UnavailableException()
    }
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun keyInfo(alias: String): KeyInfo {
    val key = privateKey(alias)
    return KeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java)
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun level(alias: String): String =
    when (keyInfo(alias).securityLevel) {
      KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
      KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT, KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "tee"
      else -> "software"
    }

  @RequiresApi(Build.VERSION_CODES.S)
  private suspend fun signWithCheck(alias: String, message: ByteArray, prompt: String): ByteArray {
    val signature = Signature.getInstance("SHA256withECDSA")
    try {
      signature.initSign(privateKey(alias))
    } catch (invalidated: KeyPermanentlyInvalidatedException) {
      throw InvalidatedException()
    }
    val info = keyInfo(alias)
    if (!info.isUserAuthenticationRequired) {
      signature.update(message)
      return signature.sign()
    }
    val withCredential = info.userAuthenticationType and KeyProperties.AUTH_DEVICE_CREDENTIAL != 0
    val authenticators = if (withCredential) BIOMETRIC_STRONG or DEVICE_CREDENTIAL else BIOMETRIC_STRONG
    val activity = appContext.currentActivity as? FragmentActivity ?: throw UnavailableException()
    val released = withContext(Dispatchers.Main) { confirm(activity, BiometricPrompt.CryptoObject(signature), prompt, authenticators).signature }
      ?: throw KeyFailureException("the check released no signature")
    released.update(message)
    return released.sign()
  }

  private suspend fun confirm(activity: FragmentActivity, crypto: BiometricPrompt.CryptoObject, title: String, authenticators: Int): BiometricPrompt.CryptoObject =
    suspendCancellableCoroutine { continuation ->
      val callback = object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          if (!continuation.isActive) {
            return
          }
          val failure = when (errorCode) {
            BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_CANCELED -> CancelledException()
            BiometricPrompt.ERROR_NO_BIOMETRICS,
            BiometricPrompt.ERROR_HW_NOT_PRESENT,
            BiometricPrompt.ERROR_HW_UNAVAILABLE,
            BiometricPrompt.ERROR_LOCKOUT,
            BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
            BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> UnavailableException()
            else -> KeyFailureException("check $errorCode")
          }
          continuation.resumeWithException(failure)
        }

        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          if (!continuation.isActive) {
            return
          }
          val released = result.cryptoObject
          if (released == null) {
            continuation.resumeWithException(KeyFailureException("the check released no operation"))
          } else {
            continuation.resume(released)
          }
        }
      }
      val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setAllowedAuthenticators(authenticators)
      // The device credential's screen has its own way back; a biometric-only prompt needs a button to say no.
      if (authenticators and DEVICE_CREDENTIAL == 0) {
        info.setNegativeButtonText(activity.getString(android.R.string.cancel))
      }
      val biometricPrompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
      biometricPrompt.authenticate(info.build(), crypto)
      continuation.invokeOnCancellation { biometricPrompt.cancelAuthentication() }
    }

  /** A new AES-GCM key that needs a check for every use, then the secret sealed under it (the one check) and written to the no-backup folder as `iv || ciphertext`. */
  @RequiresApi(Build.VERSION_CODES.S)
  private suspend fun lockKeep(secret: ByteArray, prompt: String) {
    keyStore().deleteEntry(LOCK_ALIAS)
    // Nothing opens the earlier copy without that key: left there, a stop before the new one is written would have it read as a copy that fails.
    WholeFile.erase(blob(LOCK_BLOB))
    try {
      val spec = KeyGenParameterSpec.Builder(LOCK_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        .setInvalidatedByBiometricEnrollment(false)
      val generator = javax.crypto.KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
      generator.init(spec.build())
      generator.generateKey()
      requireGuarded()
      val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, lockKey())
      val activity = appContext.currentActivity as? FragmentActivity ?: throw UnavailableException()
      val released = withContext(Dispatchers.Main) { confirm(activity, BiometricPrompt.CryptoObject(cipher), prompt, LOCK_AUTHENTICATORS).cipher }
        ?: throw KeyFailureException("the check released no cipher")
      val sealed = released.doFinal(secret)
      WholeFile.write(blob(LOCK_BLOB), released.iv + sealed)
    } catch (refused: java.security.InvalidAlgorithmParameterException) {
      keyStore().deleteEntry(LOCK_ALIAS)
      throw UnavailableException()
    } catch (failure: Exception) {
      keyStore().deleteEntry(LOCK_ALIAS)
      WholeFile.erase(blob(LOCK_BLOB))
      throw failure
    }
  }

  /** The secret, after a check that opens only this one decryption. */
  @RequiresApi(Build.VERSION_CODES.S)
  private suspend fun lockOpen(prompt: String): ByteArray {
    val stored = WholeFile.read(blob(LOCK_BLOB)) ?: throw NoKeyException()
    if (stored.size <= 12) {
      throw KeyFailureException("the lock's copy is short")
    }
    val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
    try {
      cipher.init(javax.crypto.Cipher.DECRYPT_MODE, lockKey(), javax.crypto.spec.GCMParameterSpec(128, stored.copyOfRange(0, 12)))
    } catch (invalidated: KeyPermanentlyInvalidatedException) {
      throw InvalidatedException()
    }
    val activity = appContext.currentActivity as? FragmentActivity ?: throw UnavailableException()
    val released = withContext(Dispatchers.Main) { confirm(activity, BiometricPrompt.CryptoObject(cipher), prompt, LOCK_AUTHENTICATORS).cipher }
      ?: throw KeyFailureException("the check released no cipher")
    try {
      return released.doFinal(stored, 12, stored.size - 12)
    } catch (bad: java.security.GeneralSecurityException) {
      throw KeyFailureException("the lock's copy did not open", bad)
    }
  }

  /** The key must make the person pass a check for every use, and live in secure hardware unless this is a staging build that allows software keys; otherwise it is refused. */
  @RequiresApi(Build.VERSION_CODES.S)
  private fun requireGuarded() {
    val key = lockKey()
    val info = javax.crypto.SecretKeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
    if (!info.isUserAuthenticationRequired) {
      throw UnavailableException()
    }
    if (info.securityLevel == KeyProperties.SECURITY_LEVEL_SOFTWARE && !softwareAllowed()) {
      throw NoSecureHardwareException()
    }
  }

  private fun lockKey(): javax.crypto.SecretKey = keyStore().getKey(LOCK_ALIAS, null) as? javax.crypto.SecretKey ?: throw NoKeyException()

  /** ECDH with the vault key: the x-coordinate of its product with `point`, a 65-byte uncompressed P-256 point. */
  private fun agree(alias: String, point: ByteArray): ByteArray {
    if (point.size != 65 || point[0] != 0x04.toByte()) {
      throw KeyFailureException("not a P-256 point")
    }
    val coordinates = ECPoint(BigInteger(1, point.copyOfRange(1, 33)), BigInteger(1, point.copyOfRange(33, 65)))
    val peer = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(coordinates, publicKeyOf(alias).params))
    val agreement = KeyAgreement.getInstance("ECDH", KEYSTORE)
    agreement.init(privateKey(alias))
    agreement.doPhase(peer, true)
    return agreement.generateSecret()
  }

  /** The folder [name] in one apart from the blobs' own, where no backup of the phone reaches. */
  private fun privateFolder(name: String): String {
    if (!FOLDER_NAME.matches(name)) {
      throw KeyFailureException("a folder's name is lowercase letters and dashes")
    }
    val folder = File(File(context.noBackupFilesDir, "sylo-private"), name)
    if (!folder.isDirectory && !folder.mkdirs()) {
      throw KeyFailureException("the folder can't be made")
    }
    return folder.path
  }

  private fun pageBlob(name: String): File {
    if (name == LOCK_BLOB) {
      throw KeyFailureException("a name this module keeps for itself")
    }
    return blob(name)
  }

  private fun blob(name: String): File {
    if (!BLOB_NAME.matches(name)) {
      throw KeyFailureException("a blob's name is letters, digits, dots, dashes and underscores")
    }
    val folder = folder(context)
    folder.mkdirs()
    return File(folder, name)
  }

  /** The no-backup folder: the app's alone, never in a cloud backup, and gone with the app. */
  private fun folder(context: Context) = File(context.noBackupFilesDir, "sylo-keys")
}

/** A P-256 public key as SEC1 writes it uncompressed: `0x04`, then x and y, 32 bytes each. */
private fun encoded(key: ECPublicKey): ByteArray = byteArrayOf(0x04) + fixed(key.w.affineX) + fixed(key.w.affineY)

/** A coordinate as 32 big-endian bytes: BigInteger's own bytes can carry a sign byte or be shorter. */
private fun fixed(value: BigInteger): ByteArray {
  val bytes = value.toByteArray()
  val out = ByteArray(32)
  val count = minOf(bytes.size, 32)
  System.arraycopy(bytes, bytes.size - count, out, 32 - count, count)
  return out
}
