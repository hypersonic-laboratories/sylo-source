/**
 * The one way into a Settings page from outside Settings:
 *
 *   openSettingsPage("unlock-log");                          // a routine's page → the Unlock Log
 *   openSettingsPage("vault/add-login", { site: "x.com" });  // a page that takes a parameter
 *
 * The page opens alone over where the person was, so Back (on screen, or the system's) returns there: a page takes no Back of its own for where it was
 * opened from. The router's queue makes that so for any link to a Settings page (nav/settings-links.ts says how and why); this is the typed door the
 * callers use, and `tools/src/settings-entry.guard.test.ts` keeps them on it. Inside an open Settings the page is the next one on its stack, as ever.
 */
import { type Href, router } from "expo-router";

export type SettingsPageParams = Record<string, string>;

/** The page's address (`vault/add-login` with a site → `/settings/vault/add-login?site=x.com`). */
export function settingsPageHref(page: string, params?: SettingsPageParams): string {
  const query = new URLSearchParams(params).toString();
  return `/settings/${page}${query ? `?${query}` : ""}`;
}

export function openSettingsPage(page: string, params?: SettingsPageParams): void {
  router.push(settingsPageHref(page, params) as Href);
}
