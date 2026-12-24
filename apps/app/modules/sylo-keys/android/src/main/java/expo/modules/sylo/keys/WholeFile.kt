// The sealed records this module keeps, each written whole or not at all: one may be the only copy of the account's root key on the phone, and a file
// written in place is empty, then half there, until it is done. Free of Android, so it runs on the JVM (src/test/.../WholeFileTest.kt).
package expo.modules.sylo.keys

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption

/** One call at a time: a read clears away what a stopped write left, which must never be what another thread is writing. */
object WholeFile {
  /** Ends the name a file is written under before it takes its own: no blob's name may hold this character, so no caller can name one. */
  private const val WRITING = "~"

  /**
   * Keeps [bytes] as [file]: written beside it, put on the disk, then renamed over it. Once this returns, a power cut doesn't take them back;
   * where it throws, or the app stops in it, [file] is as it was. (`java.nio.file` needs Android 8; no key is made, so nothing is kept, below 12.)
   */
  @Synchronized
  fun write(file: File, bytes: ByteArray) {
    val writing = writing(file)
    try {
      FileOutputStream(writing).use {
        it.write(bytes)
        it.fd.sync()
      }
      Files.move(writing.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)
    } catch (failure: Exception) {
      writing.delete()
      throw failure
    }
    syncFolder(file)
  }

  /** The bytes kept as [file], or null when there are none. */
  @Synchronized
  fun read(file: File): ByteArray? {
    writing(file).delete()
    return file.takeIf { it.exists() }?.readBytes()
  }

  @Synchronized
  fun erase(file: File) {
    writing(file).delete()
    file.delete()
  }

  /** Removes what stopped writes left in [folder], under names that may never be asked for again. */
  @Synchronized
  fun sweep(folder: File) {
    folder.listFiles { each -> each.name.endsWith(WRITING) }?.forEach { it.delete() }
  }

  private fun writing(file: File) = File(file.path + WRITING)

  /** Puts the rename on the disk too. A system that won't sync a folder still has the synced file, under one name or the other. */
  private fun syncFolder(file: File) {
    val folder = file.parentFile ?: return
    try {
      FileChannel.open(folder.toPath(), StandardOpenOption.READ).use { it.force(true) }
    } catch (refused: IOException) {
      // nothing more to ask of it
    }
  }
}
