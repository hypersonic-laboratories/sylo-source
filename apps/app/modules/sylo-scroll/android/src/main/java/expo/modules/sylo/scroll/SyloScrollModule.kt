// Says this binary has the scroll view that applies its opening offset at content layout (SyloScrollView), so a list may rely on it (index.ts `offsetAtContentLayout`).
package expo.modules.sylo.scroll

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloScrollModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SyloScroll")

    Constants("offsetAtContentLayout" to true)
  }
}
