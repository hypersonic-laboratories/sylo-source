// Which of the AI apps Sylo knows are on this phone, and opening one. The packages are this file's own fixed list (and the manifest's
// `<queries>`, from app.plugin.js, names the same ones: Android hides every other app from this one): JavaScript names an app by its word
// and never passes a package name, so nothing a message, a block or a page says can make this open anything else.
package expo.modules.sylo.apps

import android.content.ActivityNotFoundException
import android.content.Intent
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private val ASSISTANT_PACKAGES = linkedMapOf(
  "chatgpt" to "com.openai.chatgpt",
  "claude" to "com.anthropic.claude",
  "gemini" to "com.google.android.apps.bard",
)

class SyloAppsModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("SyloApps")

    // The words of the apps this phone can open, in the list's order.
    Function("installed") {
      ASSISTANT_PACKAGES.filterValues { context.packageManager.getLaunchIntentForPackage(it) != null }.keys.toList()
    }

    // Opens the app named by `word`; false when the word isn't one of the list's or the app can't be opened.
    Function("open") { word: String ->
      val pkg = ASSISTANT_PACKAGES[word] ?: return@Function false
      val intent = context.packageManager.getLaunchIntentForPackage(pkg) ?: return@Function false
      try {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }
  }
}
