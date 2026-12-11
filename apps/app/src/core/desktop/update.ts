/**
 * The desktop app's update, as the window shows it: the one quiet line over the window when there is something to do (a build ready to
 * restart into, a move to Applications, a .deb's newer version), and what "Check for updates" says once the person asked. Pure: the app
 * itself checks its feed, downloads and checks the build (apps/desktop/src-tauri/src/updates), and this only reads what it says.
 *
 *   │  ↓  A new version is ready                            Restart   ✕  │   ready
 *   │  ↓  Sylo restarts when your Mac is done                           │   Restart pressed while the Mac's hands work
 *   │  ↓  Restarting Sylo…                                              │   Restart pressed: under way until the window goes
 *   │  ↓  The app restarts when your Sylo is done                       │   the computer that hosts your Sylo waits for a run first
 *   │  ↓  Sylo is already up to date                                    │   a press that found nothing to install
 *   │  ↓  Move Sylo to Applications to update it      Move   ✕  │   run from the DMG or Downloads
 *   │  ↓  A new version is out                              Download   ✕  │   a Linux .deb
 *   │  ↓  Sylo can't replace itself here. Download …        Download   ✕  │   Restart pressed and the build couldn't go in
 *
 * The line never names the build: a staging build's name is a run number, which says nothing to the person. The version is in Settings → About.
 *
 * Nothing shows while it is current, downloading or failed (Settings says those), in a browser tab, or after ✕ until a newer version.
 */
import { t } from "@lingui/core/macro";
import type { UpdateChecked, UpdateFailure, UpdateProblem, UpdateStatus } from "./hands-commands.ts";

/** The banner's one action: restart into the held build, move Sylo to Applications, or open the download page (a .deb). */
export type BannerAction = "restart" | "move" | "download";

export interface Banner {
  readonly text: string;
  /** Undefined while there is nothing to press (it waits for the Mac). */
  readonly action: BannerAction | undefined;
  /** What ✕ hides: this status until it changes. Undefined when it can't be hidden. */
  readonly key: string | undefined;
}

export const BANNER_ACTION: Readonly<Record<BannerAction, string>> = {
  get restart() {
    return t`Restart`;
  },
  get move() {
    return t`Move`;
  },
  get download() {
    return t`Download`;
  },
};

/** How often the window asks the app while nothing moves, and while a build downloads or a press is under way (the line follows it). */
export const ASK_EVERY_MS = 30_000;
export const ASK_DOWNLOADING_MS = 2_000;

/** A press the app still reads as `ready` this long after it answered was lost on the way: Restart comes back, saying it couldn't. */
export const PRESS_LOST_MS = 10_000;
/** How long the line says a press found nothing to install. */
export const NOTHING_SHOWN_MS = 8_000;

/** The words of a press under way, and of one that found nothing. The waiting line fits the window at its narrowest (400 px). */
export const restarting = (): string => t`Restarting Sylo…`;
export const finishing = (): string => t`The app restarts when your Sylo is done`;
export const nothingNew = (): string => t`Sylo is already up to date`;

/** What the window says after its action couldn't be done: the app answered instead of going. */
const COULD_NOT: Readonly<Record<BannerAction, string>> = {
  get restart() {
    return t`Couldn’t restart just now. Try again.`;
  },
  get move() {
    return t`Couldn’t move Sylo. Drag it to Applications.`;
  },
  get download() {
    return t`Couldn’t open the download page. Try again.`;
  },
};

/** What the Restart button says while it gets the newest build, which can take a minute or two. */
export const gettingNewest = (): string => t`Getting the newest version…`;

/** What a build that couldn't be put in place says, by why, and what the banner then offers (nothing, when there is nothing to press). */
export const PROBLEM_LINE: Readonly<Record<UpdateProblem, string>> = {
  get permission() {
    return t`Sylo can’t replace itself where it is. Download the new version to update.`;
  },
  get space() {
    return t`There isn’t enough space for the new version. Free some, then press Restart.`;
  },
  get moved() {
    return t`Sylo was moved after it opened. Quit it and open it again to update.`;
  },
  get other() {
    return t`Couldn’t install the new version. Download it to update.`;
  },
};
export const PROBLEM_ACTION: Readonly<Record<UpdateProblem, BannerAction | undefined>> = {
  permission: "download",
  space: "restart",
  moved: undefined,
  other: "download",
};

/**
 * The banner for an update status, or null when there is nothing to do. `failed` is the action that just came back undone; `nothing` says a
 * press just found nothing to install.
 */
export function bannerFor(status: UpdateStatus | undefined, dismissed: string | undefined, failed?: BannerAction, nothing?: boolean): Banner | null {
  if (status === undefined) {
    return null;
  }
  if (nothing === true && status.state === "current") {
    return { text: nothingNew(), action: undefined, key: undefined };
  }
  const shown = (text: string, action: BannerAction | undefined, key: string | undefined): Banner | null =>
    key !== undefined && key === dismissed ? null : { text: action !== undefined && failed === action ? COULD_NOT[action] : text, action, key };
  // the reason a build couldn't be put in place is the line, and a Restart that came back undone doesn't take it away: it is the reason it did
  // (only a Download that couldn't open the page says so)
  const problem = (why: UpdateProblem, key: string): Banner | null => {
    const action = PROBLEM_ACTION[why];
    return key === dismissed ? null : { text: action === "download" && failed === "download" ? COULD_NOT.download : PROBLEM_LINE[why], action, key };
  };
  switch (status.state) {
    case "ready":
      // a Restart that couldn't put the build in place says why, and offers what can be done instead (the press that came back undone is that)
      return status.problem === undefined
        ? shown(t`A new version is ready`, "restart", `ready:${status.version}`)
        : problem(status.problem, `ready:${status.version}`);
    case "waiting":
      return shown(status.on === "sylo" ? finishing() : t`Sylo restarts when your Mac is done`, undefined, undefined);
    case "restarting":
      return shown(restarting(), undefined, undefined);
    case "move":
      return shown(t`Move Sylo to Applications to update it`, "move", "move");
    case "available":
      return shown(t`A new version is out`, "download", `available:${status.version}`);
    default:
      return null;
  }
}

/**
 * Whether the app has a version for the person to act on (a build ready to restart into, or a .deb's newer one): the sidebar's button carries a dot
 * for it, so the update is seen from every screen even after ✕ hid the line over the window.
 */
export function updateWaiting(status: UpdateStatus | undefined): boolean {
  return status?.state === "ready" || status?.state === "available";
}

/** How long until the window asks again: often while something moves (a download, a press under way), seldom otherwise. */
export function askAgainIn(status: UpdateStatus | undefined, pressed = false): number {
  const moving = status?.state === "downloading" || status?.state === "restarting" || status?.state === "waiting";
  return moving || pressed ? ASK_DOWNLOADING_MS : ASK_EVERY_MS;
}

/** The window's own side of a press of Restart: from the press until the window goes, unless the app says it came to nothing. */
export interface Press {
  /** Pressed, and not yet come to anything: no Restart to press again. */
  readonly pressed: boolean;
  /** When the app answered the press (undefined while its answer is awaited). */
  readonly answeredAt: number | undefined;
  /** The press found nothing to install, and when it was told. */
  readonly nothingAt: number | undefined;
  /** The action that came back undone. */
  readonly failed: BannerAction | undefined;
}

export const NO_PRESS: Press = { pressed: false, answeredAt: undefined, nothingAt: undefined, failed: undefined };

/**
 * What a press comes to as the app's state arrives. It holds while the app reads it as under way (restarting, waiting, downloading the build it
 * installs), and for `PRESS_LOST_MS` of `ready` after the answer. It ends when the app says current (nothing to install), failed or stuck
 * (the state says why), or still ready past that (lost: Restart comes back, saying it couldn't).
 */
export function settlePress(press: Press, status: UpdateStatus | undefined, now: number): Press {
  const nothing = press.nothingAt !== undefined && now - press.nothingAt < NOTHING_SHOWN_MS ? press : { ...press, nothingAt: undefined };
  if (!press.pressed || status === undefined) {
    return nothing;
  }
  switch (status.state) {
    case "restarting":
    case "waiting":
    case "downloading":
      return nothing;
    case "ready":
      if (status.problem !== undefined) {
        return { ...nothing, pressed: false };
      }
      return press.answeredAt !== undefined && now - press.answeredAt >= PRESS_LOST_MS ? { ...nothing, pressed: false, failed: "restart" } : nothing;
    case "current":
      return { pressed: false, answeredAt: undefined, nothingAt: now, failed: undefined };
    default:
      return { ...nothing, pressed: false };
  }
}

/**
 * The state as the window shows it: a press the app hasn't caught up with yet reads as under way, never as a Restart to press again, and so does
 * the download a press with nothing ready started (the banner shows nothing for a download).
 */
export function shownStatus(status: UpdateStatus | undefined, press: Press): UpdateStatus | undefined {
  if (press.pressed && ((status?.state === "ready" && status.problem === undefined) || status?.state === "downloading")) {
    return { state: "restarting", version: status.version };
  }
  return status;
}

/** What a stopped update says, by why. */
export const FAILED_LINE: Readonly<Record<UpdateFailure, string>> = {
  get download() {
    return t`Couldn’t download the new version. Sylo tries again later.`;
  },
  get signature() {
    return t`The new version didn’t pass its checks, so it wasn’t installed.`;
  },
  get publisher() {
    return t`The new version didn’t pass its checks, so it wasn’t installed.`;
  },
  get install() {
    return t`Couldn’t install the new version. Try again.`;
  },
  // biome-ignore lint/style/useNamingConvention: the key is the failure code the updater reports
  get not_writable() {
    return t`Sylo can’t update itself where it is. Move it to a folder you can change.`;
  },
  get move() {
    return t`Couldn’t move Sylo. Drag it to Applications.`;
  },
};

/** What "Check for updates" says: while it asks, and what the answer came to, with the state after. */
export function checkLine(asking: boolean, answer: { readonly checked: UpdateChecked; readonly status: UpdateStatus } | undefined): string | undefined {
  if (asking) {
    return t`Checking…`;
  }
  if (answer === undefined) {
    return undefined;
  }
  const { checked, status } = answer;
  if (status.state === "move") {
    return t`Move Sylo to Applications first.`;
  }
  if (checked === "failed") {
    return t`Couldn’t check just now. Try again later.`;
  }
  switch (status.state) {
    case "downloading": {
      const version = status.version;
      return t`Downloading Sylo ${version}…`;
    }
    case "ready": {
      const version = status.version;
      return status.problem === undefined ? t`Sylo ${version} is ready.` : PROBLEM_LINE[status.problem];
    }
    case "waiting": {
      const version = status.version;
      return t`Sylo ${version} is ready.`;
    }
    case "restarting":
      return restarting();
    case "available": {
      const version = status.version;
      return t`Sylo ${version} is out.`;
    }
    case "failed":
      return FAILED_LINE[status.code];
    default:
      return t`Sylo is up to date.`;
  }
}
