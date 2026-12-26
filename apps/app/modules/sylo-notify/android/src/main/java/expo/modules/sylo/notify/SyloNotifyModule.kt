package expo.modules.sylo.notify

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SyloNotifyModule : Module() {
  override fun definition() =
    ModuleDefinition {
      Name("SyloNotify")

      AsyncFunction("show") { spec: NoticeSpec -> NoticeNotifier.show(context(), spec) }

      AsyncFunction("showChat") { spec: ChatAlertSpec -> NoticeNotifier.showChat(context(), spec) }

      AsyncFunction("showGeneric") { kind: String, nid: String? ->
        nid?.let { NoticeNotifier.settle(it) }
        NoticeNotifier.showGeneric(context(), kind, nid)
      }

      Function("settle") { nid: String -> NoticeNotifier.settle(nid) }

      Function("clear") { NoticeNotifier.clear(context()) }

      Function("forget") { NoticeNotifier.forget(context()) }

      Function("previews") { NoticePrefs.previews(context()) }

      Function("setPreviews") { on: Boolean -> NoticePrefs.setPreviews(context(), on) }

      Function("setLook") { look: String -> NoticePrefs.setLook(context(), look) }
    }

  private fun context() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
}
