/**
 * What the update-required screen's one button does (./UpdateRequired.tsx), by where this build runs: a phone opens its store (the link host's
 * `/p`, which sends an iPhone to the App Store and an Android phone to Google Play, or a testers' route until the app is listed), the desktop
 * app opens the download page in the browser, and the web build reloads onto the newest deploy. Pure, so a test reads every case.
 */
import { t } from "@lingui/core/macro";

export type UpdateRequiredAction =
  | { readonly kind: "store"; readonly url: string; readonly store: "app_store" | "google_play" }
  | { readonly kind: "download"; readonly url: string }
  | { readonly kind: "reload" };

/**
 * The button for `os` (`Platform.OS`), in the desktop app's window when `desktop`, with this environment's download page (`Endpoints.downloadPage`,
 * on the link host). Undefined where there is nowhere to send the person: a phone or the desktop app with no download page known.
 */
export function updateRequiredAction(os: string, desktop: boolean, downloadPage: string | undefined): UpdateRequiredAction | undefined {
  if (os === "web" && !desktop) {
    return { kind: "reload" };
  }
  const page = downloadPage === undefined ? undefined : httpsUrl(downloadPage);
  if (page === undefined) {
    return undefined;
  }
  if (desktop) {
    return { kind: "download", url: page.href };
  }
  if (os === "ios" || os === "android") {
    return { kind: "store", url: new URL("/p", page.origin).href, store: os === "ios" ? "app_store" : "google_play" };
  }
  return undefined;
}

/** The button's words: its label and what a screen reader says it does. */
export function updateRequiredActionWords(action: UpdateRequiredAction): { readonly label: string; readonly hint: string } {
  switch (action.kind) {
    case "store":
      return action.store === "app_store"
        ? { label: t`Open the App Store`, hint: t`Opens Sylo's page in the store` }
        : { label: t`Open Google Play`, hint: t`Opens Sylo's page in the store` };
    case "download":
      return { label: t`Get the new version`, hint: t`Opens the download page in your browser` };
    default:
      return { label: t`Reload`, hint: t`Loads the newest version of Sylo` };
  }
}

function httpsUrl(text: string): URL | undefined {
  try {
    const url = new URL(text);
    return url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
