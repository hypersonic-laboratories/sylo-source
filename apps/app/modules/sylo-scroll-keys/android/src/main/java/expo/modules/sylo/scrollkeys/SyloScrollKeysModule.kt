// Names the lists that take the scroll keys (ScrollKeys.kt). setTargets only records tags: the view is looked up when a key comes, on the main thread. The module also asks React Native
// to tell it about every Modal window so DialogKeys can offer the keys there (registered once, as soon as the React context exists).
package expo.modules.sylo.scrollkeys

import android.view.Window
import com.facebook.react.bridge.ReactContext
import com.facebook.react.interfaces.ExtraWindowEventListener
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloScrollKeysModule : Module() {
  private val windows =
    object : ExtraWindowEventListener {
      override fun onExtraWindowCreate(window: Window) {
        DialogKeys.install(window)
      }

      override fun onExtraWindowDestroy(window: Window) {}
    }
  private var listening: ReactContext? = null

  private fun listen() {
    if (listening != null) return
    val context = appContext.reactContext as? ReactContext ?: return
    context.addExtraWindowEventListener(windows)
    listening = context
  }

  override fun definition() = ModuleDefinition {
    Name("SyloScrollKeys")

    OnCreate { listen() }

    OnDestroy {
      ScrollKeys.targets = emptyList()
      listening?.removeExtraWindowEventListener(windows)
      listening = null
    }

    // The lists that take the keys, the one most recently put in front first (the screens they are on are in front).
    Function("setTargets") { tags: List<Int> ->
      listen()
      ScrollKeys.targets = tags.toList()
    }
  }
}
