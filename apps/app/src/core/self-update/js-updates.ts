// The device's side of js-updates-core.ts: expo-updates' own check and download when the app comes to the front, in Sylo Dev only, on Android
// and iOS. The store builds (TestFlight, Play, review) take their JavaScript at launch alone: their updates are not signed yet.
import * as Application from "expo-application";
import * as Updates from "expo-updates";
import { latestContext } from "expo-updates";
import { AppState, Platform } from "react-native";
import { JsUpdates } from "./js-updates-core.ts";

/** Sylo Dev's application id (app.config.ts), on Android and iOS alike. */
const SYLO_DEV_ID = "im.sylo.app.dev";

export const jsUpdates = new JsUpdates({
  // the web build takes no updates, whatever expo-updates' web stand-in says of itself
  enabled: Platform.OS !== "web" && Updates.isEnabled && Application.applicationId === SYLO_DEV_ID,
  pending: () => latestContext.isUpdatePending,
  native: () => ({
    checkedAt: latestContext.lastCheckForUpdateTime?.getTime(),
    failed: latestContext.checkError !== undefined || latestContext.downloadError !== undefined,
    working: latestContext.isChecking || latestContext.isDownloading,
  }),
  check: async () => (await Updates.checkForUpdateAsync()).isAvailable,
  fetch: async () => {
    await Updates.fetchUpdateAsync();
  },
  active: () => AppState.currentState === "active",
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
});
