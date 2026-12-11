// Notification previews are always on: a notification says what your Sylo wrote (backend API spec, rule 109 keeps the fixed words for a notice a
// device can't open). There is no setting for it. A phone's notification module and the desktop app still keep an on/off value (their push handler
// and notifier read it before anything is opened), and an earlier version of Settings let the person turn it off, so a device that was left off is
// put back on once the app is open, and nothing turns it off again.
import { SyloNotify } from "../../../modules/sylo-notify/index.ts";
import { readDesktopPreviews, setDesktopPreviews } from "../desktop/app.ts";

/**
 * Puts this device's notification previews on if an earlier version left them off. `desktop` is whether the page is the desktop app's window
 * (the app keeps its own value). Safe to call again; it writes only when the value is off.
 */
export async function keepPreviewsOn(desktop = false): Promise<void> {
  if (desktop) {
    if ((await readDesktopPreviews()) === false) {
      await setDesktopPreviews(true);
    }
    return;
  }
  if (SyloNotify !== null && typeof SyloNotify.previews === "function" && !SyloNotify.previews()) {
    SyloNotify.setPreviews(true);
  }
}
