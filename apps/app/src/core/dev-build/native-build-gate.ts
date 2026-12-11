/**
 * Sylo Dev (the side-by-side development build, package im.sylo.app.dev) is a plain debug build that loads its JavaScript from a Metro
 * that follows main. When main's JavaScript needs a native module the installed build lacks, the app used to open on red boxes and then a
 * white screen. The preview's sync script numbers each native build (the Android versionCode, via SYLO_DEV_BUILD in app.config.ts) and
 * tells Metro the lowest build number the current JavaScript runs on (EXPO_PUBLIC_SYLO_DEV_MIN_BUILD). A build below it shows one
 * "Update Sylo Dev" screen, which installs the newest build itself when this build can (core/self-update, the same steps as the update card)
 * and otherwise sends the person to the preview's download page. Every other build, including production, has no such variable, so nothing
 * here changes it.
 */

import type { UpdatePhase } from "../self-update/updater-core.ts";

export const DEV_APPLICATION_ID = "im.sylo.app.dev";

export interface NativeBuild {
  readonly applicationId: string | null;
  /** The native build number (Android versionCode, iOS build number) as the platform reports it, a string. */
  readonly nativeBuildVersion: string | null;
  /** The lowest build number this JavaScript runs on, from Metro's environment; undefined when Metro was not told. */
  readonly minBuild: string | undefined;
}

export interface NativeUpdateNeed {
  readonly have: number;
  readonly need: number;
}

function wholeNumber(text: string | null | undefined): number | undefined {
  if (text === null || text === undefined || !/^\d+$/.test(text.trim())) {
    return undefined;
  }
  return Number(text.trim());
}

/** What the installed build lacks, or null when it is fine, when this is not Sylo Dev, or when Metro stated no minimum. */
export function nativeUpdateNeed(build: NativeBuild): NativeUpdateNeed | null {
  if (build.applicationId !== DEV_APPLICATION_ID) {
    return null;
  }
  const need = wholeNumber(build.minBuild);
  if (need === undefined) {
    return null;
  }
  // A build that cannot say its number predates the numbering: it needs the update too.
  const have = wholeNumber(build.nativeBuildVersion) ?? 0;
  return have < need ? { have, need } : null;
}

/** The update page, on the same host that serves the JavaScript (the preview's tunnel); null when the bundle came from somewhere unknown. */
export function updatePageUrl(scriptUrl: string | null | undefined): string | null {
  if (scriptUrl === null || scriptUrl === undefined) {
    return null;
  }
  // A local or LAN Metro has no update page; only the preview's own https host does.
  if (!scriptUrl.startsWith("https://")) {
    return null;
  }
  const authority = scriptUrl.slice("https://".length).split(/[/?#]/, 1)[0] ?? "";
  return authority.length === 0 ? null : `https://${authority}/update`;
}

/** What the Update screen knows about the in-app update (core/self-update), in the few fields it decides on. */
export interface InAppUpdate {
  /** This build can fetch and install an update itself: the module is there, and so is the address of the newest build. */
  readonly enabled: boolean;
  readonly phase: UpdatePhase;
  /** The versionCode of the newest published build, once known. */
  readonly published: number | undefined;
  readonly progress: number;
  readonly error: string | undefined;
  readonly checkError: string | undefined;
}

export type GateAction = "update" | "install" | "openPermission" | "check" | "openPage";

export interface GateView {
  /** The sentence under the title that says where things stand. */
  readonly status: string;
  readonly action?: { readonly kind: GateAction; readonly label: string } | undefined;
  /** The page to fall back to, offered beside the in-app action when a download page exists. */
  readonly page: boolean;
  /** Something is under way: the action (if any) waits. */
  readonly busy: boolean;
}

/**
 * What the Update screen shows. A build that can install updates itself does so, here, with the same steps as the card; one that cannot
 * (built before the updater, or nothing to read from) sends the person to the update page as before.
 */
export function gateView(need: NativeUpdateNeed, update: InAppUpdate, hasPage: boolean): GateView {
  const page = hasPage ? { kind: "openPage" as const, label: "Open the update page" } : undefined;
  if (!update.enabled) {
    return { status: "Open the update page, install the newest file, then open Sylo Dev again.", action: page, page: false, busy: false };
  }
  const tooOld = update.published !== undefined && update.published < need.need;
  switch (update.phase) {
    case "available":
      return tooOld
        ? waiting(update, hasPage)
        : { status: `Build ${update.published} is ready.`, action: { kind: "update", label: "Update Sylo Dev" }, page: hasPage, busy: false };
    case "current":
      return waiting(update, hasPage);
    case "downloading":
      return { status: `Downloading the update · ${Math.round(update.progress * 100)}%`, page: false, busy: true };
    case "verifying":
      return { status: "Checking the download…", page: false, busy: true };
    case "ready":
      return { status: "The update is downloaded.", action: { kind: "install", label: "Install" }, page: false, busy: false };
    case "permission":
      return {
        status: "Android needs you to allow Sylo Dev to install updates, once.",
        action: { kind: "openPermission", label: "Open Settings" },
        page: false,
        busy: false,
      };
    case "installing":
      return { status: "Installing the update…", page: false, busy: true };
    case "error":
      return { status: update.error ?? "The update didn't work.", action: { kind: "update", label: "Try again" }, page: hasPage, busy: false };
    case "checking":
      return { status: "Looking for the newest build…", page: false, busy: true };
    default:
      return update.checkError === undefined
        ? { status: "Looking for the newest build…", page: false, busy: true }
        : { status: update.checkError, action: { kind: "check", label: "Try again" }, page: hasPage, busy: false };
  }
}

/** The newest published build is not new enough for this JavaScript yet: it is being made. */
function waiting(update: InAppUpdate, hasPage: boolean): GateView {
  const known = update.published === undefined ? "" : ` The newest finished one is build ${update.published}.`;
  return {
    status: `The build this needs is being made.${known} Check again in a few minutes.`,
    action: { kind: "check", label: "Check again" },
    page: hasPage,
    busy: false,
  };
}
