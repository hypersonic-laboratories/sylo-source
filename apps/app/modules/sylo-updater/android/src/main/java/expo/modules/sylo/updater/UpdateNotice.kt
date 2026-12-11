package expo.modules.sylo.updater

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** Whether the app has a screen in front of the person: set by the module as its activity comes and goes, read by the receiver. */
object Presence {
  @Volatile var visible: Boolean = false
}

/** The one notification this module posts itself: the build finished downloading while the app was away. Progress is the system's own. */
object UpdateNotice {
  // the channel JavaScript's own "a new build was found" notice uses (update-notice.native.ts), so Settings has one switch for both
  private const val CHANNEL = "updates"
  private const val ID = 4172

  fun ready(context: Context, versionCode: Int) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return
    val label = context.applicationInfo.loadLabel(context.packageManager).toString()
    // channels exist from Android 8; the one JavaScript made keeps its name when it is already there
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channels = context.getSystemService(NotificationManager::class.java)
      if (channels.getNotificationChannel(CHANNEL) == null) {
        channels.createNotificationChannel(NotificationChannel(CHANNEL, "App updates", NotificationManager.IMPORTANCE_DEFAULT))
      }
    }
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    val tap = PendingIntent.getActivity(context, ID, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val mark = context.resources.getIdentifier("ic_stat_sylo", "drawable", context.packageName)
    val notice =
      NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(if (mark != 0) mark else android.R.drawable.stat_sys_download_done)
        .setContentTitle("New version ready")
        .setContentText("$label build $versionCode is downloaded. Tap to install.")
        .setCategory(NotificationCompat.CATEGORY_STATUS)
        .setAutoCancel(true)
        .setContentIntent(tap)
        .build()
    runCatching { manager.notify(ID, notice) }
  }

  fun clear(context: Context) {
    NotificationManagerCompat.from(context).cancel(ID)
  }
}
