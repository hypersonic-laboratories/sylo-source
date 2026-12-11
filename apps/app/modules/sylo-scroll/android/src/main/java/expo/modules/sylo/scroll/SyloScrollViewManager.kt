// React Native's scroll view manager, creating SyloScrollView. Its name stays RCTScrollView: the component is React Native's own ScrollView (its C++ component, props and
// state are unchanged); only the Android view class differs.
package expo.modules.sylo.scroll

import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.views.scroll.ReactScrollViewManager

class SyloScrollViewManager : ReactScrollViewManager() {
  override fun createViewInstance(context: ThemedReactContext): SyloScrollView = SyloScrollView(context, null)
}
