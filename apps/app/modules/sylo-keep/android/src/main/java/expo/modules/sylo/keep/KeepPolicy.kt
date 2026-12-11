// The keeper's whole decision, apart from Android: when the service starts, arms, disarms and stops, and whether the grace's end is told to JavaScript.
// Pure on purpose (no Context, no Handler), so the rules in modules/sylo-keep/index.ts are read in one place and the module and the service only act on them.
//
// The service's lifetime is "a live view is held", not "the app is in the background": it starts the moment JavaScript says a view is held, while the app is in
// front and a start is always allowed, so the process already stands above Android's background bar when the activity stops. Only the grace is about the trip:
// it is armed when the activity leaves and disarmed when it returns.
package expo.modules.sylo.keep

internal class KeepPolicy {
  enum class Step {
    NONE,

    /** Start the service now, with no grace running (the app is in front). */
    START,

    /** Start the service now with the grace running from the moment the activity left (the app is in the background). */
    START_ARMED,

    /** The service runs: start its grace now, counted from the moment the activity left. */
    ARM,

    /** The service runs: its grace is cancelled (the app is back). */
    DISARM,
    STOP,
  }

  /** What JavaScript last said: a live view is held (its presence's `holds()`). */
  var holding = false
    private set

  /** The service is running, or about to (started and not yet stopped). */
  var running = false
    private set

  /** The activity is not in front (it left and has not come back). */
  var background = false
    private set

  /** This trip's grace was kept and is over, or the system stopped the service in the background: no new start until the activity has been in front. */
  private var spent = false

  /** JavaScript says whether a live view is held. A view held starts the service now; letting go stops it at once. */
  @Synchronized
  fun setHolding(value: Boolean): Step {
    holding = value
    if (!value) {
      if (running) {
        running = false
        return Step.STOP
      }
      return Step.NONE
    }
    if (running) {
      return Step.NONE
    }
    if (!background) {
      running = true
      return Step.START
    }
    if (spent) {
      return Step.NONE
    }
    running = true
    return Step.START_ARMED
  }

  /** The activity left the front: the grace starts, on the service that is already running (or one that must start now: the system stopped it). */
  @Synchronized
  fun enteredBackground(): Step {
    background = true
    spent = false
    if (running) {
      return Step.ARM
    }
    if (holding) {
      running = true
      return Step.START_ARMED
    }
    return Step.NONE
  }

  /** The activity is back in front: the grace is over for good. A view still held keeps the service, started again if the system had stopped it. */
  @Synchronized
  fun enteredForeground(): Step {
    background = false
    spent = false
    if (running) {
      return Step.DISARM
    }
    if (holding) {
      running = true
      return Step.START
    }
    return Step.NONE
  }

  /** The grace's timer fired. JavaScript is told once, and only while the service ran in the background (a return or a release before it cancels it). */
  @Synchronized
  fun graceOver(): Boolean {
    if (running && background) {
      spent = true
      return true
    }
    return false
  }

  /** The service is gone (it stopped itself, or the system stopped it). In the background that ends the trip's keeping: it is not started again. */
  @Synchronized
  fun serviceStopped() {
    if (running && background) {
      spent = true
    }
    running = false
  }
}
