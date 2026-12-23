// How this page logs in: as a browser holding no keys, through a phone or the desktop app (a companion), or as the web build's interim
// device, its keys in the page. A switch decides it for browsers alone. The desktop app's window runs the same web build and keeps its
// device whatever the switch says, until its keys are the system's own; a phone build never runs this as a browser.
import { buildSettings, webCompanionSetting } from "../config/build-settings.ts";

/** `companion`: a browser logging in through one of the person's full devices. `device`: this page makes and keeps a device of its own. */
export type PageLogin = "companion" | "device";

/** The environments whose browsers log in through a phone unless the build says otherwise; elsewhere a browser keeps its device. */
export const COMPANION_ENVIRONMENTS: readonly string[] = ["staging", "production"];

/** Where a page was loaded from, as `location` gives it. */
export interface PageAddress {
  readonly protocol: string;
  readonly hostname: string;
}

export interface PageFacts {
  /** The build's own say (`EXPO_PUBLIC_SYLO_WEB_COMPANION`): `1` on, `0` off; anything else leaves it to the environment. */
  readonly setting: string | undefined;
  /** The environment the build is for (`EXPO_PUBLIC_SYLO_ENV`), `local` when it names none. */
  readonly environment: string | undefined;
  /** The platform the build runs on, as React Native names it. */
  readonly platform: string;
  /** The page's address; none where there is no page. */
  readonly address: PageAddress | undefined;
}

/**
 * How a page with these facts logs in: a companion only in a browser the switch is on for, never in the desktop window or on a phone. The
 * switch is on where the build says `1`, or says nothing and its environment is one of `environments`.
 */
export function pageLoginOf(facts: PageFacts, environments: readonly string[] = COMPANION_ENVIRONMENTS): PageLogin {
  const environment = facts.environment === undefined || facts.environment === "" ? "local" : facts.environment;
  const isOn = facts.setting === "1" || (facts.setting !== "0" && environments.includes(environment));
  return facts.platform === "web" && isOn && !isDesktopWindow(facts.address) ? "companion" : "device";
}

/**
 * The desktop app's window: Tauri serves the web build as `tauri://localhost` on macOS and Linux and `https://tauri.localhost` on Windows
 * (apps/desktop's `may_load`). Read as loosely as the window's other checks read it, so the window is never taken for a browser.
 */
export function isDesktopWindow(address: PageAddress | undefined): boolean {
  return address !== undefined && (address.protocol === "tauri:" || address.hostname === "tauri.localhost");
}

/** This page's login, from the build's switch and environment and the page's own address. */
export function thisPageLogin(platform: string): PageLogin {
  return pageLoginOf({ setting: webCompanionSetting(), environment: buildSettings().env, platform, address: pageAddress() });
}

/** Whether this page is the desktop app's window, by its own address (`isDesktopWindow`); false where there is no page. */
export function inDesktopWindow(): boolean {
  return isDesktopWindow(pageAddress());
}

function pageAddress(): PageAddress | undefined {
  const address: unknown = Reflect.get(globalThis, "location");
  if (typeof address !== "object" || address === null) {
    return undefined;
  }
  const protocol: unknown = Reflect.get(address, "protocol");
  const hostname: unknown = Reflect.get(address, "hostname");
  return typeof protocol === "string" && typeof hostname === "string" ? { protocol, hostname } : undefined;
}
