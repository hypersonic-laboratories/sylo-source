// Keeps the app's connections for a short trip to the background while a live view is held: see SyloKeepService, and index.ts for the contract.
// JavaScript says whether a view is held (`setHolding`); this runs the service for as long as one is held (started in front, where a start is always allowed),
// arms the grace when the activity leaves the front, disarms it on the return, and tells JavaScript when the grace is over.
package expo.modules.sylo.keep

import android.content.Context
import android.os.SystemClock
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val GRACE_MS = 30_000L

/** The module reaches the registry by name, so it builds without react-native-webrtc and answers null when that library has no registry (a build before the patch). */
private fun takeLastFrame(streamUrl: String): String? =
  try {
    Class.forName("com.oney.WebRTCModule.LastFrames").getMethod("takeJpegDataUri", String::class.java).invoke(null, streamUrl) as String?
  } catch (_: ReflectiveOperationException) {
    null
  }

class SyloKeepModule : Module() {
  private val policy = KeepPolicy()

  /** When the activity left the front, on the elapsed-time clock: the grace counts from it, whenever the service is armed. */
  @Volatile
  private var leftAt = 0L

  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  private val listener = object : KeepBridge.Listener {
    override fun graceOver() {
      if (policy.graceOver()) {
        sendEvent("onGraceOver", emptyMap<String, Any>())
      }
    }

    override fun serviceStopped() = policy.serviceStopped()
  }

  override fun definition() = ModuleDefinition {
    Name("SyloKeep")

    Constants("graceMs" to GRACE_MS.toDouble())
    Events("onGraceOver")

    OnCreate { KeepBridge.listener = listener }

    Function("setHolding") { value: Boolean -> act(policy.setHolding(value)) }

    // The newest frame the patched WebRTCView kept for a stream (react-native-webrtc's LastFrames, memory only), as a data address; taken, so it is let go of.
    AsyncFunction("lastFrame") { streamUrl: String -> takeLastFrame(streamUrl) }

    OnActivityEntersBackground {
      leftAt = SystemClock.elapsedRealtime()
      act(policy.enteredBackground())
    }
    OnActivityEntersForeground {
      // a mark of the way back to a live view (core/browser/live-trace.ts reads the rest): the phone's clock, on logcat's line
      Log.i("SyloLive", "mark hostResume t=" + System.currentTimeMillis())
      act(policy.enteredForeground())
    }

    OnDestroy {
      if (KeepBridge.listener === listener) {
        KeepBridge.listener = null
      }
    }
  }

  private fun act(step: KeepPolicy.Step) {
    val host = context ?: return
    try {
      when (step) {
        KeepPolicy.Step.START -> SyloKeepService.start(host, SyloKeepService.NO_DEADLINE)
        KeepPolicy.Step.START_ARMED, KeepPolicy.Step.ARM -> SyloKeepService.start(host, leftAt + GRACE_MS)
        KeepPolicy.Step.DISARM -> SyloKeepService.start(host, SyloKeepService.NO_DEADLINE)
        KeepPolicy.Step.STOP -> SyloKeepService.stop(host)
        KeepPolicy.Step.NONE -> Unit
      }
    } catch (_: Exception) {
      // the system refused a service start (the app is not in a state that may start one): the grace then runs as it did, with no keeper
      policy.serviceStopped()
    }
  }
}
