// What a push message that carries a sealed notice (`nid` and `notice`, backend API spec rule 109) does on the phone: unless the person is looking
// at the app, a headless task opens it and the notification shows the message itself. Nothing in the clear is logged, only the kind.
package expo.modules.sylo.notify

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import android.os.Process
import android.util.Log

object NoticePush {
  private const val TAG = "SyloNotify"
  /** The most the task is kept awake for: the cut-off of the task itself, and a little over for the phone to draw. */
  private const val WAKE_MS = 25_000L

  /** True when `data` is a sealed notice (handled here); false for any other push message, which expo-notifications takes. */
  fun handle(context: Context, data: Map<String, String>): Boolean {
    val nid = data["nid"]
    val notice = data["notice"]
    if (nid == null || notice == null) {
      return false
    }
    val kind = data["kind"] ?: "message"
    Log.i(TAG, "sealed push kind=$kind")
    // The person is looking at the app: its connection is open and the chat shows the words itself.
    if (isInForeground(context)) {
      Log.i(TAG, "the app is in front: the chat shows it")
      return true
    }
    // Previews are off on this phone: the notice is never opened, and the notification says only the fixed words for its kind.
    if (!NoticePrefs.previews(context)) {
      NoticeNotifier.showGeneric(context, kind)
      return true
    }
    try {
      // A wake lock that lets go by itself, so a task that never starts holds nothing.
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sylo:notice").apply {
        setReferenceCounted(false)
        acquire(WAKE_MS)
      }
      NoticeNotifier.expect(nid, kind)
      context.startService(Intent(context, NoticeTaskService::class.java).putExtra("kind", kind).putExtra("nid", nid).putExtra("notice", notice))
    } catch (error: Exception) {
      Log.w(TAG, "the task did not start: ${error.javaClass.simpleName}")
      // The task couldn't start: the person still hears that something came.
      NoticeNotifier.settle(nid)
      NoticeNotifier.showGeneric(context, kind)
    }
    return true
  }

  private fun isInForeground(context: Context): Boolean {
    val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
    val own = manager.runningAppProcesses?.firstOrNull { it.pid == Process.myPid() } ?: return false
    return own.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
