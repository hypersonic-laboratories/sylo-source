/**
 * Where Settings' links outside the app go: the real site's pages (checked: each answers), opened in
 * the system's browser sheet on the phone and a new tab on the web (expo-web-browser). Never a link
 * without a working destination.
 */
import { openPage, openSystem } from "../../core/links/open-url";

export const SITE = {
  /** The site's questions and answers (its FAQ section). */
  answers: "https://sylo.im/#faq",
  /** The app's own standalone pages (the consent screen and Legal read these, nowhere else). */
  privacy: "https://sylo.im/app/privacy",
  terms: "https://sylo.im/app/terms",
  /** The Terms at the section on Uncensored mode. */
  termsUncensored: "https://sylo.im/app/terms#uncensored",
  /** Where "Contact us" goes: a plain email, so it opens the person's mail app. */
  contact: "mailto:hello@sylo.im",
} as const;

/**
 * Open a link outside the app. A `mailto:` belongs to the mail app, not the in-app browser sheet; when the
 * device has no mail account it cannot open, and `onMailUnavailable` is told so the address can be shown
 * instead (a tap that silently does nothing reads as a broken app).
 */
export function openSite(url: string, onMailUnavailable?: () => void) {
  if (url.startsWith("mailto:")) {
    void openSystem(url).then((opened) => {
      if (!opened) {
        onMailUnavailable?.();
      }
    });
    return;
  }
  void openPage(url).catch(() => {});
}

/** Opens a page outside the app (the usage page of a plan): in the browser sheet on the phone, a new tab on the web. */
export function openLink(url: string): void {
  openSite(url);
}
