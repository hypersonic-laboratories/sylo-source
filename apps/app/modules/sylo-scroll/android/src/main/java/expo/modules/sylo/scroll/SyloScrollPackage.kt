// Answers the view name RCTScrollView with SyloScrollViewManager. The bridgeless view manager resolver (ReactInstance.BridgelessViewManagerResolver.getLazyViewManager) takes the
// first on-demand package that answers a name, and React Native's own MainReactPackage answers RCTScrollView, so this package is put FIRST in MainApplication's list
// (plugins/with-sylo-android-scroll.js).
package expo.modules.sylo.scroll

import com.facebook.react.BaseReactPackage
import com.facebook.react.ViewManagerOnDemandReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager

class SyloScrollPackage : BaseReactPackage(), ViewManagerOnDemandReactPackage {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? = null

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider { emptyMap() }

  override fun getViewManagerNames(reactContext: ReactApplicationContext): Collection<String> = listOf(NAME)

  override fun createViewManager(reactContext: ReactApplicationContext, viewManagerName: String): ViewManager<*, *>? =
      if (viewManagerName == NAME) SyloScrollViewManager() else null

  private companion object {
    const val NAME = "RCTScrollView"
  }
}
