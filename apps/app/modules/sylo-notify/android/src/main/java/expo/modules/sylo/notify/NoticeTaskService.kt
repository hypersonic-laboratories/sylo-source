// Runs the app's JavaScript with no screen to open one sealed notice: the headless task `SyloNotice` (src/core/notifications/notice-task.ts).
package expo.modules.sylo.notify

import android.content.Intent
import android.os.Handler
import android.os.Looper
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class NoticeTaskService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
    val extras = intent?.extras ?: return null
    // A task that never draws (a crash before it opens the notice, or the cut-off) must not leave the person with nothing: the fixed words follow.
    extras.getString("nid")?.let { nid ->
      val context = applicationContext
      Handler(Looper.getMainLooper()).postDelayed({ NoticeNotifier.sweep(context, nid) }, TASK_MS + GRACE_MS)
    }
    return HeadlessJsTaskConfig("SyloNotice", Arguments.fromBundle(extras), TASK_MS, true)
  }

  companion object {
    /** The most a task may take before it is cut off: opening the device and one envelope takes well under this on a cold start. */
    private const val TASK_MS = 20_000L
    private const val GRACE_MS = 2_000L
  }
}
