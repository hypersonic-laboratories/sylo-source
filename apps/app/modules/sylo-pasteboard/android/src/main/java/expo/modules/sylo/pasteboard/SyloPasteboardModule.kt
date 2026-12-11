// A secret (a card number) put on the clipboard so it ends there: marked sensitive (no preview of it in the keyboard or the system overlay),
// labelled so Sylo can tell its own copy from what the person copied since, and removed by a timer on the main thread that runs while the app
// is in the background. The clipboard's content is never read back: the clip's label is, which Android lets the app in front read (from Android 10
// the app behind, or a locked phone, gets nothing), so a copy made elsewhere is left alone whenever the label can be read; where it can't (the
// app is behind), the clip is Sylo's last known write and is removed all the same, as a timer alone would. JavaScript passes the text and the
// time; nothing is kept here but the label's token.
package expo.modules.sylo.pasteboard

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

// The extra a clip carries so keyboards and overlays do not show it (ClipDescription.EXTRA_IS_SENSITIVE from Android 13).
private const val IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"
private const val LABEL = "sylo-secret:"

class SyloPasteboardModule : Module() {
  // null once the React context is gone (a reload, the app closing): nothing to clear with, and nothing to throw on the main looper
  private val clipboard: ClipboardManager?
    get() = appContext.reactContext?.applicationContext?.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager

  private val main = Handler(Looper.getMainLooper())
  private var pending: Runnable? = null

  override fun definition() = ModuleDefinition {
    Name("SyloPasteboard")

    // Replaces the clipboard with `text`, sensitive, and removes it `seconds` from now if the clipboard still holds this copy.
    // All three run on the main thread, where the timer runs too, so `pending` is only ever touched there.
    AsyncFunction("setSecret") { text: String, seconds: Double ->
      val token = UUID.randomUUID().toString()
      val clip = ClipData.newPlainText(LABEL + token, text)
      clip.description.extras = PersistableBundle().apply { putBoolean(IS_SENSITIVE, true) }
      (clipboard ?: throw IllegalStateException("no clipboard")).setPrimaryClip(clip)
      pending?.let { main.removeCallbacks(it) }
      val task = Runnable {
        try {
          clearIfOurs(token)
        } catch (_: Exception) {
          // the app is closing or the clipboard refused: nothing more to do
        }
      }
      pending = task
      main.postDelayed(task, (maxOf(1.0, seconds) * 1000).toLong())
      token
    }.runOnQueue(Queues.MAIN)

    // Empties the clipboard when it still holds the copy `token` names; false when something else has replaced it since.
    AsyncFunction("clearIfOurs") { token: String -> clearIfOurs(token) }.runOnQueue(Queues.MAIN)

    // Empties the clipboard when it holds one of Sylo's secrets older than `seconds`: for a copy whose timer died with the app's process.
    AsyncFunction("clearStale") { seconds: Double -> clearStale(seconds) }.runOnQueue(Queues.MAIN)

    OnDestroy {
      pending?.let { main.removeCallbacks(it) }
      pending = null
    }
  }

  // Empties the clipboard unless its label can be read and is not this copy's. Only the copy that is still pending cancels the timer.
  private fun clearIfOurs(token: String): Boolean {
    val manager = clipboard ?: return false
    val description = manager.primaryClipDescription
    // null: nothing is on the clipboard, or Android hid it from an app that is behind (Android 10 and later); either way Sylo's copy is the
    // last thing it knows of, so it goes, as a timer alone would
    if (description != null && description.label?.toString() != LABEL + token) {
      return false
    }
    pending?.let { main.removeCallbacks(it) }
    pending = null
    empty(manager)
    return true
  }

  private fun clearStale(seconds: Double): Boolean {
    val manager = clipboard ?: return false
    val description = manager.primaryClipDescription ?: return false
    val label = description.label?.toString()
    if (label == null || !label.startsWith(LABEL)) {
      return false
    }
    val limit = (seconds * 1000).toLong()
    val age = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) limit else System.currentTimeMillis() - description.timestamp
    if (age < limit) {
      // Sylo's copy, but its timer died with the process and the minute is not up: remove it when it is, as that timer would have (it clears
      // where the label cannot be read, and leaves another app's copy where it can)
      pending?.let { main.removeCallbacks(it) }
      val token = label.removePrefix(LABEL)
      val task = Runnable {
        try {
          clearIfOurs(token)
        } catch (_: Exception) {
          // the app is closing or the clipboard refused: nothing more to do
        }
      }
      pending = task
      main.postDelayed(task, maxOf(1000L, limit - age))
      return false
    }
    empty(manager)
    return true
  }

  private fun empty(manager: ClipboardManager) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      manager.clearPrimaryClip()
    } else {
      manager.setPrimaryClip(ClipData.newPlainText("", ""))
    }
  }
}
