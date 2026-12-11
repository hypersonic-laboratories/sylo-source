// The system notification for a newer build of a build that updates itself (Android): posted once, when the build is first seen, so a phone that
// is put down with the card unanswered still says so in the shade. Local to the device, on a channel of its own that Settings can silence.
// It never asks for the permission (the app asks once, in its own words, elsewhere): without it nothing is posted and the card is the whole offer.
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { noticeWords, UPDATE_NOTICE_KIND } from "@/core/self-update/words";

const CHANNEL_ID = "updates";

export async function announceUpdate(app: string, build: number): Promise<void> {
  if (Platform.OS !== "android") return;
  try {
    const { granted } = await Notifications.getPermissionsAsync();
    if (!granted) return;
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name: "App updates", importance: Notifications.AndroidImportance.DEFAULT });
    const { title, body } = noticeWords(app, build);
    await Notifications.scheduleNotificationAsync({
      identifier: `app-update-${build}`,
      content: { title, body, data: { kind: UPDATE_NOTICE_KIND } },
      trigger: { channelId: CHANNEL_ID },
    });
  } catch {
    // a notification that can't be posted costs nothing: the card on screen is the offer
  }
}
