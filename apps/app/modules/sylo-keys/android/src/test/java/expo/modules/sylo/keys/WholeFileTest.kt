// WholeFile has no Android in it, so what a stop leaves is checked on the JVM: `gradle :sylo-keys:testDebugUnitTest`.
package expo.modules.sylo.keys

import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class WholeFileTest {
  private lateinit var folder: File
  private lateinit var file: File
  private val old = ByteArray(300) { 1 }
  private val new = ByteArray(500) { 2 }

  @Before
  fun makeFolder() {
    folder = File.createTempFile("sylo-keys", "")
    folder.delete()
    folder.mkdirs()
    file = File(folder, "sylo.vault.tag")
  }

  @After
  fun removeFolder() {
    folder.setWritable(true)
    folder.deleteRecursively()
  }

  private fun names(): List<String> = folder.list().orEmpty().sorted()

  /** What a write of [bytes] stopped part way leaves beside [file]. */
  private fun stopped(bytes: ByteArray) = File(folder, "${file.name}~").writeBytes(bytes.copyOf(bytes.size / 2))

  @Test
  fun keepsWhatItIsGivenAndNothingElse() {
    assertNull(WholeFile.read(file))
    WholeFile.write(file, old)
    assertArrayEquals(old, WholeFile.read(file))
    WholeFile.write(file, new)
    assertArrayEquals(new, WholeFile.read(file))
    assertEquals(listOf("sylo.vault.tag"), names())
  }

  @Test
  fun aWriteStoppedPartWayIsNeverTheRecordAndGoesAtTheNextRead() {
    stopped(new)
    assertNull(WholeFile.read(file))
    assertEquals(emptyList<String>(), names())
    WholeFile.write(file, old)
    stopped(new)
    assertArrayEquals(old, WholeFile.read(file))
    assertEquals(listOf("sylo.vault.tag"), names())
  }

  @Test
  fun aLaterWriteTakesItsPlace() {
    // longer than what is written next: none of it may be left at the end
    stopped(ByteArray(5000) { 3 })
    WholeFile.write(file, new)
    assertArrayEquals(new, file.readBytes())
    assertEquals(listOf("sylo.vault.tag"), names())
  }

  @Test
  fun anEraseTakesBoth() {
    WholeFile.write(file, old)
    stopped(new)
    WholeFile.erase(file)
    assertEquals(emptyList<String>(), names())
    // with the record gone already
    stopped(new)
    WholeFile.erase(file)
    assertEquals(emptyList<String>(), names())
  }

  @Test
  fun aSweepTakesWhatStoppedWritesLeftAndNoRecord() {
    WholeFile.write(file, old)
    stopped(new)
    File(folder, "lock.sealed~").writeBytes(new)
    WholeFile.sweep(folder)
    assertEquals(listOf("sylo.vault.tag"), names())
    assertArrayEquals(old, WholeFile.read(file))
    WholeFile.sweep(File(folder, "not there"))
  }

  @Test
  fun aWriteThatCannotStartLeavesTheRecordAsItWas() {
    WholeFile.write(file, old)
    assertTrue(folder.setWritable(false))
    assertThrows(IOException::class.java) { WholeFile.write(file, new) }
    assertArrayEquals(old, file.readBytes())
  }

  @Test
  fun aWriteThatCannotFinishThrowsAndLeavesNothingBeside() {
    // a folder with something in it can't be renamed over
    File(file, "inside").mkdirs()
    assertThrows(IOException::class.java) { WholeFile.write(file, new) }
    assertEquals(listOf("sylo.vault.tag"), names())
  }

  @Test
  fun aReaderNeverSeesPartOfARecord() {
    val records = listOf(ByteArray(200_000) { 1 }, ByteArray(300_000) { 2 })
    WholeFile.write(file, records[0])
    val isDone = AtomicBoolean(false)
    val torn = AtomicBoolean(false)
    // read past WholeFile, whose own lock would hide a write in place
    val reader = thread {
      while (!isDone.get()) {
        val seen = file.readBytes()
        if (records.none { it.contentEquals(seen) }) torn.set(true)
      }
    }
    repeat(60) { WholeFile.write(file, records[it % 2]) }
    isDone.set(true)
    reader.join()
    assertFalse(torn.get())
  }
}
