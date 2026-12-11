package expo.modules.sylo.updater

import android.app.DownloadManager
import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.Environment
import java.io.File

/** The build being downloaded, as it is kept across the app being closed: what the system's transfer is for, and what its file must be. */
data class Pending(
  val id: Long,
  val fileName: String,
  val versionCode: Int,
  val sha256: String,
  val size: Long,
  /** The manifest as the JavaScript side wrote it, kept whole so a later launch can offer the same build without asking again. */
  val meta: String,
  /** The file was downloaded and its digest checked here, natively, while nothing else ran. */
  val verified: Boolean,
)

/**
 * A build downloaded by Android's own DownloadManager, so the transfer carries on when the app is switched away from or closed, resumes by
 * itself after the network drops, and shows its own progress notification. One at a time, remembered in preferences (not in memory) because the
 * receiver that hears it end may run in a process that has only just started.
 */
class Downloads(private val context: Context) {
  private val manager: DownloadManager = context.getSystemService(DownloadManager::class.java)
  private val prefs: SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun folder(): File {
    val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: throw IllegalStateException("No storage to download the update to.")
    return File(base, FOLDER)
  }

  /** Where the installer's copy of a build is made: the app's private cache, which no other app can write. */
  fun privateCopyOf(name: String): File {
    require(Transfers.safeName(name)) { "Not an update file name." }
    return File(File(context.cacheDir, INSTALL_FOLDER), name)
  }

  fun fileOf(name: String): File {
    require(Transfers.safeName(name)) { "Not an update file name." }
    return File(folder(), name)
  }

  fun pending(): Pending? {
    val id = prefs.getLong("id", -1L)
    val name = prefs.getString("file", null)
    val sha = prefs.getString("sha256", null)
    if (id < 0 || name == null || sha == null) return null
    return Pending(id, name, prefs.getInt("code", 0), sha, prefs.getLong("size", 0L), prefs.getString("meta", "") ?: "", prefs.getBoolean("verified", false))
  }

  private fun remember(pending: Pending) {
    prefs.edit()
      .putLong("id", pending.id).putString("file", pending.fileName).putInt("code", pending.versionCode)
      .putString("sha256", pending.sha256).putLong("size", pending.size).putString("meta", pending.meta).putBoolean("verified", pending.verified)
      .apply()
  }

  fun markVerified() {
    prefs.edit().putBoolean("verified", true).apply()
  }

  /** Hands the transfer to the system and returns at once; it runs with the app closed. A transfer already running for this build is kept. */
  fun start(url: String, title: String, next: Pending): Pending {
    val held = pending()
    if (held != null && held.versionCode == next.versionCode && held.sha256 == next.sha256 && state(held.id).first != Transfers.FAILED && state(held.id).first != Transfers.GONE) {
      return held
    }
    if (held != null) discard(held)
    val file = fileOf(next.fileName)
    file.parentFile?.mkdirs()
    // the system would save a second copy under a new name beside one that exists
    if (file.exists()) file.delete()
    val request =
      DownloadManager.Request(Uri.parse(url))
        .setTitle(title)
        .setMimeType("application/vnd.android.package-archive")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, "$FOLDER/${next.fileName}")
    val saved = next.copy(id = manager.enqueue(request), verified = false)
    remember(saved)
    return saved
  }

  /** The transfer's state in words, and the bytes so far and in all (the total is -1 until the server says). */
  fun state(id: Long): Triple<String, Long, Long> {
    manager.query(DownloadManager.Query().setFilterById(id)).use { cursor ->
      if (!cursor.moveToFirst()) return Triple(Transfers.GONE, 0L, -1L)
      val status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
      val written = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
      val total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
      return Triple(Transfers.stateOf(status), written, total)
    }
  }

  /** Stops a transfer and forgets it, file and all. */
  fun discard(pending: Pending) {
    runCatching { manager.remove(pending.id) }
    runCatching { fileOf(pending.fileName).delete() }
    // only this transfer's record: another may have been started since (a mismatch found by the receiver while the app starts the next)
    if (prefs.getLong("id", -1L) == pending.id) prefs.edit().clear().apply()
  }

  /**
   * The app started on build `running`: the build a transfer was for is spent once the app runs it or anything newer, and any other file in
   * the folder is left over. A transfer for a newer build keeps going.
   */
  fun clean(running: Int) {
    val held = pending()
    if (held != null && held.versionCode <= running) discard(held)
    val keep = pending()?.fileName
    runCatching { folder().listFiles()?.filter { it.name != keep }?.forEach { it.delete() } }
    // an installer's copy is made again when it is needed
    runCatching { File(context.cacheDir, INSTALL_FOLDER).deleteRecursively() }
  }

  companion object {
    const val FOLDER = "sylo-update"
    const val INSTALL_FOLDER = "sylo-install"
    const val PREFS = "sylo-updater"
  }
}
