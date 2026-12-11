package expo.modules.sylo.updater

import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Hears the system finish the build's download, in a process the system may have started just for this: checks the file against the size and
 * SHA-256 the manifest gave (a file that doesn't match is deleted, never offered), and when the app has no screen up, says in one notification
 * that the build is ready. Opening the app shows the Install card; nothing is installed from here.
 */
class UpdateDownloadReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != DownloadManager.ACTION_DOWNLOAD_COMPLETE) return
    val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
    val app = context.applicationContext
    val downloads = Downloads(app)
    val pending = downloads.pending() ?: return
    if (pending.id != id) return
    val async = goAsync()
    Thread {
      try {
        if (downloads.state(id).first != Transfers.DONE) return@Thread
        if (Transfers.matches(downloads.fileOf(pending.fileName), pending.size, pending.sha256)) {
          downloads.markVerified()
          if (!Presence.visible) UpdateNotice.ready(app, pending.versionCode)
        } else {
          downloads.discard(pending)
        }
      } catch (e: Exception) {
        // nothing to say from here: the app checks the file again when it opens
      } finally {
        async.finish()
      }
    }.start()
  }
}
