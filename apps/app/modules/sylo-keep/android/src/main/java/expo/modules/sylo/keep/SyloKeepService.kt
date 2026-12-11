// A started service with no notification, run for as long as a live view is held. A process with a started service stays above Android's background bar
// (PROCESS_STATE_SERVICE is more important than TOP_SLEEPING), so the system does not block the app's network five seconds after its activity stops and destroy
// its sockets: the live view's connections and its media stay up for the grace. It is started while the app is in front (always allowed), so nothing has to
// start in the background.
// The grace is a deadline on the elapsed-time clock, armed when the activity leaves. When it passes JavaScript is told (`onGraceOver`), the service stays two more
// seconds so the app can send its goodbyes and close its sockets cleanly, and then stops itself. The system's own stop of an idle app's services (about a minute)
// is the backstop.
package expo.modules.sylo.keep

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock

/** The one place the service and the module meet: both live in the app's process. */
internal object KeepBridge {
  interface Listener {
    fun graceOver()

    fun serviceStopped()
  }

  @Volatile
  var listener: Listener? = null

  /** The instance that runs now: an old instance's late `onDestroy` must not say the service stopped while a new one runs. */
  @Volatile
  var service: SyloKeepService? = null
}

class SyloKeepService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var deadline = NO_DEADLINE

  private val check = object : Runnable {
    override fun run() {
      val left = deadline - SystemClock.elapsedRealtime()
      if (deadline == NO_DEADLINE) {
        return
      }
      if (left > 0) {
        // (the handler's clock stands still while the CPU is suspended: the deadline is read again when it wakes)
        main.postDelayed(this, left)
        return
      }
      deadline = NO_DEADLINE
      KeepBridge.listener?.graceOver()
      main.postDelayed({ stopSelf() }, CLOSE_MS)
    }
  }

  override fun onCreate() {
    super.onCreate()
    KeepBridge.service = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    main.removeCallbacks(check)
    deadline = intent?.getLongExtra(DEADLINE, NO_DEADLINE) ?: NO_DEADLINE
    if (deadline != NO_DEADLINE) {
      check.run()
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    if (KeepBridge.service === this) {
      KeepBridge.service = null
      KeepBridge.listener?.serviceStopped()
    }
    super.onDestroy()
  }

  companion object {
    const val NO_DEADLINE = 0L
    private const val DEADLINE = "deadline"
    private const val CLOSE_MS = 2_000L

    /** Starts the service, or tells a running one its grace: `deadline` is an `elapsedRealtime` time, or `NO_DEADLINE` for none (the app is in front). */
    fun start(context: Context, deadline: Long) {
      context.startService(Intent(context, SyloKeepService::class.java).putExtra(DEADLINE, deadline))
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, SyloKeepService::class.java))
    }
  }
}
