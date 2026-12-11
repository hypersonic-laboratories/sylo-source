package expo.modules.sylo.updater

import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest

// The plain parts of a background download, free of Android so they run on the JVM (src/test/.../TransfersTest.kt).
object Transfers {
  // DownloadManager's STATUS_* codes (they are public constants of the platform), as the words the JavaScript side reads.
  const val QUEUED = "queued"
  const val RUNNING = "running"
  const val PAUSED = "paused"
  const val DONE = "done"
  const val FAILED = "failed"
  const val GONE = "gone"

  fun stateOf(status: Int): String =
    when (status) {
      1 -> QUEUED // STATUS_PENDING
      2 -> RUNNING // STATUS_RUNNING
      4 -> PAUSED // STATUS_PAUSED: waiting for the network or a retry; the system carries on by itself
      8 -> DONE // STATUS_SUCCESSFUL
      16 -> FAILED // STATUS_FAILED
      else -> GONE
    }

  private fun hex(digest: MessageDigest): String = digest.digest().joinToString("") { "%02x".format(it) }

  /** The lower-case hex SHA-256 of a file, streamed so a 90 MB build costs no memory. */
  fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(file).use { input ->
      val buffer = ByteArray(1 shl 16)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    return hex(digest)
  }

  /**
   * Copies `from` to `to`, hashing the very bytes it writes, and keeps the copy only when they are the build with this digest (a copy that is
   * not is deleted). The copy is what the installer is given, in a folder only this app can write, so nothing can change it after the check.
   */
  fun copyVerified(from: File, to: File, sha256: String): Boolean {
    to.parentFile?.mkdirs()
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(from).use { input ->
      FileOutputStream(to).use { output ->
        val buffer = ByteArray(1 shl 16)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          digest.update(buffer, 0, read)
          output.write(buffer, 0, read)
        }
      }
    }
    val same = hex(digest) == sha256
    if (!same) to.delete()
    return same
  }

  /** True when the file is the build the manifest named: its size and its digest both match. */
  fun matches(file: File, size: Long, sha256: String): Boolean = file.isFile && file.length() == size && sha256(file) == sha256

  /** A file name that stays inside the update folder: the plain name of a .apk, nothing with a slash or a dot-dot. */
  fun safeName(name: String): Boolean = Regex("^[0-9A-Za-z._-]+\\.apk$").matches(name) && !name.contains("..")
}
