// The OS's notifications on iOS and Android, through expo-notifications: the permission, the device's own APNs or FCM token, taps and the
// notifications shown. Only the device token is read here: getExpoPushTokenAsync would send it to Expo's push service, and is never called.
// The web build takes push-module.ts instead.
import { t } from "@lingui/core/macro";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { createMMKV, type MMKV } from "react-native-mmkv";
import { SyloKeys } from "../../../modules/sylo-keys/index.ts";
import { SyloNotify } from "../../../modules/sylo-notify/index.ts";
import { UPDATE_NOTICE_KIND } from "../self-update/words.ts";
import { noticeKeysHost } from "./notice-keys.ts";
import { type PushModule, tappedKind } from "./notifications-core.ts";
import { permissionRead } from "./push-permission.ts";

/** The Android channel FCM's notifications go to: app.config.ts names it as the default, and it's made here whenever the permission is read or asked. */
export const CHANNEL_ID = "default";
/** The channel's name, which Android's settings show: a plain default, the UI owner's to change. */

// Whether the system's prompt was shown on this device already (./push-permission.ts): one flag in the app's own storage. Storage that
// throws reads as asked, so a phone is never prompted over and over.
let kv: MMKV | undefined;
function wasAsked(): boolean {
  try {
    kv ??= createMMKV({ id: "sylo-push" });
    return kv.getBoolean("asked") === true;
  } catch {
    return true;
  }
}

function markAsked(): void {
  try {
    kv ??= createMMKV({ id: "sylo-push" });
    kv.set("asked", true);
  } catch {
    // nowhere to remember it: the read above then says asked
  }
}

const os = Platform.OS === "android" ? "android" : "ios";

// Android before 13 shows no prompt and allows notifications from install, so a phone that is never asked still needs its channel; Android 13 and
// later show the prompt only once a channel exists. Made whenever the permission is read, which is not asking anyone anything.
async function ensureChannel(): Promise<void> {
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, { name: t`Messages from your Sylo`, importance: Notifications.AndroidImportance.HIGH });
  }
}

export function pushModule(): PushModule {
  // A notification that arrives while the app is open isn't shown: the person is looking at the conversation already. The one exception is
  // the note that a newer build is ready (features/update): it joins the shade without a banner, so it is still there when the phone is put down.
  Notifications.setNotificationHandler({
    handleNotification: (n) =>
      Promise.resolve({
        shouldShowBanner: false,
        shouldShowList: tappedKind(n.request.content.data, undefined) === UPDATE_NOTICE_KIND,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
  });
  // An iPhone opens a sealed notice in its notification extension, from the notice keys the app keeps for it (./notice-keys.ts), in a build that
  // has the extension; Android's app opens one itself (modules/sylo-notify).
  const noticeKeys = Platform.OS === "ios" ? noticeKeysHost(SyloKeys) : undefined;
  return {
    permission: async () => {
      await ensureChannel().catch(() => undefined);
      const read = await Notifications.getPermissionsAsync();
      return { status: permissionRead(read, os, wasAsked()), canAskAgain: read.canAskAgain };
    },
    ask: async () => {
      await ensureChannel();
      const asked = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } });
      markAsked();
      return permissionRead(asked, os, true);
    },
    token: async () => {
      const token = await Notifications.getDevicePushTokenAsync();
      if (typeof token.data !== "string") {
        throw new Error("no device token on this platform");
      }
      return token.data;
    },
    onToken: (listener) => {
      const subscription = Notifications.addPushTokenListener((token) => {
        if (typeof token.data === "string") {
          listener(token.data);
        }
      });
      return () => subscription.remove();
    },
    onOpen: (listener) => {
      const subscription = Notifications.addNotificationResponseReceivedListener((response) => listener(kindOf(response), idOf(response)));
      // The tap that started the app came before anything listened: the module keeps it as its last response. Told here, and held by
      // the session until the app can open it (./tap-routing.ts), which also opens it once if the listener tells it as well.
      const last = Notifications.getLastNotificationResponse();
      if (last !== null) {
        Notifications.clearLastNotificationResponse();
        listener(kindOf(last), idOf(last));
      }
      return () => subscription.remove();
    },
    dismissAll: async () => {
      SyloNotify?.clear();
      await Notifications.dismissAllNotificationsAsync();
    },
    // a binary built before the module had the function has none to call
    forgetConversations: () => {
      if (SyloNotify !== null && typeof SyloNotify.forget === "function") {
        SyloNotify.forget();
      }
    },
    opensSealedNotices: (Platform.OS === "android" && SyloNotify !== null) || noticeKeys !== undefined,
    ...(noticeKeys === undefined ? {} : { noticeKeys }),
  };
}

/**
 * Removes an iPhone's notice keys and the extension's key (./notice-keys.ts) at once, and once more as each write the key module has under way
 * ends: run whenever a session ends (auth/endSession.ts: Log out, the account deleted, its keys erased after another device removed this one,
 * onboarding's sign-outs), so nothing this account handed the extension stays. Nothing on Android or in a build with no extension; never throws.
 */
export function wipeNoticeKeys(): void {
  try {
    (Platform.OS === "ios" ? noticeKeysHost(SyloKeys) : undefined)?.wipe();
  } catch {
    // a failing key module doesn't keep the session from ending; a keeper's next write wipes again where it finds this device removed
  }
}

function idOf(response: Notifications.NotificationResponse): string {
  return response.notification.request.identifier;
}

function kindOf(response: Notifications.NotificationResponse): string | undefined {
  const { content, trigger } = response.notification.request;
  return tappedKind(content.data, typeof trigger === "object" && trigger !== null ? Reflect.get(trigger, "payload") : undefined);
}
