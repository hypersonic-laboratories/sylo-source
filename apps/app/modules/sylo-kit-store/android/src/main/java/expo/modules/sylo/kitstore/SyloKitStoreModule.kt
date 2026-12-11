// The Emergency Kit's words in Google Block Store (see the module's index.ts): one entry per account under a fixed key, stored with
// cloud backup on where Google encrypts it end to end (the phone has a screen lock). With Google's backup on for the phone, the entry survives
// an uninstall and restores onto a new phone set up from the backup; with no backup account, Google removes it on uninstall.
// Nothing here logs, and no error quotes the words.
package expo.modules.sylo.kitstore

import android.view.WindowManager
import com.google.android.gms.auth.blockstore.Blockstore
import com.google.android.gms.auth.blockstore.BlockstoreClient
import com.google.android.gms.auth.blockstore.DeleteBytesRequest
import com.google.android.gms.auth.blockstore.RetrieveBytesRequest
import com.google.android.gms.auth.blockstore.StoreBytesData
import com.google.android.gms.tasks.Task
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

private const val KEY_PREFIX = "sylo.kit."

// An account is the base64url of 32 bytes; anything else is not one of ours and never becomes a key.
private val ACCOUNT = Regex("^[A-Za-z0-9_-]{1,64}$")

class StoreUnavailableException(cause: Throwable? = null) : CodedException("the phone has no store for it", cause)

class StoreFailureException(cause: Throwable? = null) : CodedException("the store did not take it", cause)

class BadAccountException : CodedException("not an account")

class SyloKitStoreModule : Module() {
  private fun client(): BlockstoreClient =
    Blockstore.getClient(appContext.reactContext ?: throw Exceptions.ReactContextLost())

  private fun keyOf(account: String): String {
    if (!ACCOUNT.matches(account)) throw BadAccountException()
    return KEY_PREFIX + account
  }

  override fun definition() = ModuleDefinition {
    Name("SyloKitStore")

    AsyncFunction("availability") Coroutine { ->
      kind(client())
    }

    AsyncFunction("save") Coroutine { account: String, words: String ->
      val key = keyOf(account)
      val client = client()
      val kind = kind(client)
      if (kind == "none") throw StoreUnavailableException()
      // Cloud backup only where Google can encrypt it end to end (the phone has a screen lock); otherwise the entry stays on this phone, and
      // moves to a new one only through a device-to-device restore. Never a backup Google could read.
      val data = StoreBytesData.Builder().setKey(key).setBytes(words.toByteArray(Charsets.UTF_8)).setShouldBackupToCloud(kind == "synced").build()
      try {
        client.storeBytes(data).await()
      } catch (error: Exception) {
        throw StoreFailureException(error)
      }
      kind
    }

    AsyncFunction("find") Coroutine { account: String ->
      val key = keyOf(account)
      try {
        val response = client().retrieveBytes(RetrieveBytesRequest.Builder().setKeys(listOf(key)).build()).await()
        response.blockstoreDataMap[key]?.bytes?.toString(Charsets.UTF_8)
      } catch (error: Exception) {
        throw StoreFailureException(error)
      }
    }

    AsyncFunction("forget") Coroutine { account: String ->
      val key = keyOf(account)
      try {
        client().deleteBytes(DeleteBytesRequest.Builder().setKeys(listOf(key)).build()).await()
      } catch (error: Exception) {
        throw StoreFailureException(error)
      }
      Unit
    }

    Function("setSecure") { on: Boolean ->
      val activity = appContext.currentActivity ?: return@Function
      activity.runOnUiThread {
        if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }
  }

  // "synced" when Google can back the entry up end to end (the phone has a screen lock), "local" when it only keeps it here, "none" with no Block Store.
  private suspend fun kind(client: BlockstoreClient): String =
    try {
      if (client.isEndToEndEncryptionAvailable().await()) "synced" else "local"
    } catch (error: Exception) {
      "none"
    }
}

private suspend fun <T> Task<T>.await(): T =
  suspendCancellableCoroutine { continuation ->
    addOnSuccessListener { continuation.resume(it) }
    addOnFailureListener { continuation.resumeWithException(it) }
    addOnCanceledListener { continuation.cancel() }
  }
