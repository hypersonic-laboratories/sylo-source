// Debug builds only: hands a push message's data to NoticePush, as the push service does for a real push (see this module's debug manifest).
package expo.modules.sylo.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class PushInjectReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val data = mutableMapOf<String, String>()
    intent.extras?.keySet()?.forEach { key -> intent.getStringExtra(key)?.let { data[key] = it } }
    NoticePush.handle(context, data)
  }
}
