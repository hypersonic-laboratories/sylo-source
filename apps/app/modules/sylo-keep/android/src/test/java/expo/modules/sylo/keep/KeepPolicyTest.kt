// KeepPolicy is the keeper's whole decision and has no Android in it, so it runs on the JVM: `gradle :sylo-keep:testDebugUnitTest`.
package expo.modules.sylo.keep

import expo.modules.sylo.keep.KeepPolicy.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeepPolicyTest {
  // the service's lifetime is "a view is held": it starts in front, where a start is always allowed
  @Test
  fun startsAtOnceWhenAViewIsHeldInFront() {
    val policy = KeepPolicy()
    assertEquals(Step.START, policy.setHolding(true))
    assertTrue(policy.running)
  }

  @Test
  fun leavingWithAViewHeldOnlyArmsTheGrace() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    assertEquals(Step.ARM, policy.enteredBackground())
    assertTrue(policy.running)
  }

  @Test
  fun leavingWithNothingHeldStartsNothing() {
    val policy = KeepPolicy()
    assertEquals(Step.NONE, policy.enteredBackground())
    assertFalse(policy.running)
  }

  // JavaScript hears the app's state change after native does: a view said held after the activity left starts the service with the grace already running
  @Test
  fun aViewSaidHeldAfterTheActivityLeftStartsArmed() {
    val policy = KeepPolicy()
    assertEquals(Step.NONE, policy.enteredBackground())
    assertEquals(Step.START_ARMED, policy.setHolding(true))
    assertTrue(policy.running)
  }

  @Test
  fun saysStartOnlyOnce() {
    val policy = KeepPolicy()
    assertEquals(Step.START, policy.setHolding(true))
    assertEquals(Step.NONE, policy.setHolding(true))
    assertEquals(Step.ARM, policy.enteredBackground())
    assertEquals(Step.NONE, policy.setHolding(true))
  }

  @Test
  fun lettingGoStopsItAtOnce() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    assertEquals(Step.STOP, policy.setHolding(false))
    assertFalse(policy.running)
    assertEquals(Step.NONE, policy.setHolding(false))
  }

  @Test
  fun theReturnDisarmsAndKeepsTheServiceWhileAViewIsStillHeld() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    policy.enteredBackground()
    assertEquals(Step.DISARM, policy.enteredForeground())
    assertTrue(policy.running)
    assertEquals(Step.STOP, policy.setHolding(false))
  }

  // the system stopped an idle service: the return starts it again for the view that is still held
  @Test
  fun theReturnStartsAgainAServiceTheSystemStopped() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    policy.serviceStopped()
    assertFalse(policy.running)
    assertEquals(Step.START, policy.enteredForeground())
  }

  @Test
  fun doesNotStartAgainInTheBackgroundAfterTheGraceWasKept() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    policy.enteredBackground()
    assertTrue(policy.graceOver())
    policy.serviceStopped()
    assertEquals(Step.NONE, policy.setHolding(false))
    assertEquals(Step.NONE, policy.setHolding(true))
    assertFalse(policy.running)
    // a return makes the next trip a new one: the view still held is kept again, started in front
    assertEquals(Step.START, policy.enteredForeground())
    assertEquals(Step.STOP, policy.setHolding(false))
    assertEquals(Step.START, policy.setHolding(true))
  }

  @Test
  fun doesNotStartAgainInTheBackgroundWhenTheSystemStoppedTheService() {
    val policy = KeepPolicy()
    policy.setHolding(true)
    policy.enteredBackground()
    policy.serviceStopped()
    assertEquals(Step.NONE, policy.setHolding(true))
  }

  @Test
  fun tellsJavaScriptTheGraceIsOverOnlyWhileItRanInTheBackground() {
    val policy = KeepPolicy()
    assertFalse(policy.graceOver())
    policy.setHolding(true)
    assertFalse(policy.graceOver())
    policy.enteredBackground()
    policy.enteredForeground()
    assertFalse(policy.graceOver())
  }
}
