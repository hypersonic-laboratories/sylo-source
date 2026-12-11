// The bucket commands on the web: in the desktop app's window they go to the native host through the `invoke` Tauri gives its own window, read by the hands'
// bridge (hands.web.ts), and in a browser tab nothing is sent at all. iOS and Android builds take drive-buckets.ts instead.
import { type DriveBucketBridge, type DriveBucketInvoke, driveBucketsOver } from "./drive-buckets-commands.ts";
import { tauriInvoke } from "./hands.web.ts";

/**
 * The page's bridge to the buckets. `desktop` is whether the page is the desktop app's window: anywhere else no command is sent. `standIn` is a host to try
 * the page against where the window has none, in development only.
 */
export function windowDriveBuckets(desktop: boolean, standIn?: DriveBucketInvoke): DriveBucketBridge {
  if (!desktop) {
    return driveBucketsOver(undefined);
  }
  return driveBucketsOver((command, args) => {
    const invoke = tauriInvoke() ?? standIn;
    return invoke === undefined ? Promise.resolve(undefined) : invoke(command, args);
  });
}
