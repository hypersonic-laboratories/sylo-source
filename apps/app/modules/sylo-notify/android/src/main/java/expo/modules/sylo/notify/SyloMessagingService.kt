// The push messages of the app. A message carrying a sealed notice (`nid` and `notice`, backend API spec rule 109) is opened on the phone, by a
// headless task, so a notification shows the message itself while Google sees only ciphertext; every other message goes to expo-notifications.
package expo.modules.sylo.notify

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

class SyloMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    if (!NoticePush.handle(this, remoteMessage.data)) {
      super.onMessageReceived(remoteMessage)
    }
  }
}
