import * as Application from "expo-application";
import { Linking, Platform } from "react-native";

/** Opens the phone's settings where notifications are allowed: Android's own page for them, else (iOS, or a phone with no such page) the app's page. */
export async function openNotificationSettings(): Promise<void> {
  if (Platform.OS === "android" && Application.applicationId) {
    try {
      await Linking.sendIntent("android.settings.APP_NOTIFICATION_SETTINGS", [{ key: "android.provider.extra.APP_PACKAGE", value: Application.applicationId }]);
      return;
    } catch {
      // no such page on this phone: the app's own page has the switch too
    }
  }
  await Linking.openSettings();
}
