package expo.modules.sylo.updater

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TransfersTest {
  @Test
  fun readsTheSystemsStatusCodes() {
    assertEquals(Transfers.QUEUED, Transfers.stateOf(1))
    assertEquals(Transfers.RUNNING, Transfers.stateOf(2))
    assertEquals(Transfers.PAUSED, Transfers.stateOf(4))
    assertEquals(Transfers.DONE, Transfers.stateOf(8))
    assertEquals(Transfers.FAILED, Transfers.stateOf(16))
    assertEquals(Transfers.GONE, Transfers.stateOf(0))
  }

  @Test
  fun aFileMatchesOnlyWhenSizeAndDigestBoth_do() {
    val file = File.createTempFile("sylo-update", ".apk")
    try {
      file.writeText("abc")
      // sha256("abc")
      val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      assertEquals(digest, Transfers.sha256(file))
      assertTrue(Transfers.matches(file, 3, digest))
      assertFalse(Transfers.matches(file, 4, digest))
      assertFalse(Transfers.matches(file, 3, digest.replace('b', 'c')))
      assertFalse(Transfers.matches(File(file.path + ".missing"), 3, digest))
    } finally {
      file.delete()
    }
  }

  @Test
  fun aNameStaysInsideTheFolder() {
    assertTrue(Transfers.safeName("build-5185.apk"))
    assertFalse(Transfers.safeName("../build-5185.apk"))
    assertFalse(Transfers.safeName("a/b.apk"))
    assertFalse(Transfers.safeName("build.apk.sh"))
    assertFalse(Transfers.safeName(""))
  }

  @Test
  fun aVerifiedCopyKeepsOnlyTheBuildItWasToldTo() {
    val from = File.createTempFile("sylo-update", ".apk")
    val to = File(from.path + ".copy")
    try {
      from.writeText("abc")
      val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      assertTrue(Transfers.copyVerified(from, to, digest))
      assertEquals("abc", to.readText())
      assertFalse(Transfers.copyVerified(from, to, digest.replace('b', 'c')))
      assertFalse(to.exists())
    } finally {
      from.delete()
      to.delete()
    }
  }
}
