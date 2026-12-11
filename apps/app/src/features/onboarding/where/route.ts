// Pure, no imports: node tests load it by relative path.
/**
 * Where your Sylo lives, as the device where it is being made keeps the person's answers: the choice, and how far the computer's setup got.
 * Where the step opens is decided from these answers and the computer's own facts, never from a record of the last screen, so a killed app
 * comes back to the right place: waiting for the computer, never the start again. No code, key or device id is kept here: a code lives a
 * minute and every screen makes its own.
 *
 *   whereRoute(null, false, PHONE)                                        // "/where"
 *   whereRoute({ ...computer(), setUpAt: 1 }, false, PHONE)               // "/where/waiting"
 *   whereRoute({ ...computer(), on: "this", allowed: true }, false, MAC)  // "/where/keep-on"
 *   whereRoute({ ...computer(), on: "this" }, false, PC)                  // "/where/keep-on": a PC asks for no permissions
 *   whereRoute({ ...computer(), setUpAt: 1 }, false, SOON)                // "/where": Coming soon
 *
 * where PHONE is `{ holdsHere: false, computer: true, permissions: false }`, MAC and PC hold your Sylo themselves (`holdsHere`), and only the
 * Mac asks for its permissions first (`permissions`).
 */

/**
 * How a build asks where your Sylo lives (release.ts `onboarding.where`): `off` not at all (every new Sylo lives in the cloud), `soon` with
 * the computer shown as Coming soon (its card opens a sheet that says so, and the cloud is the only way on), `on` with the computer's setup.
 */
export type WhereRelease = "off" | "soon" | "on";

/**
 * The step as this build has it: `on` only where the build's environment also offers computers (host.ts `computersOffered`), else Coming
 * soon. Whether this device can hold your Sylo itself plays no part: a phone, a browser and a window that can't set up another computer.
 */
export function whereMode(release: WhereRelease, computersOffered: boolean): WhereRelease {
  if (release === "off") return "off";
  return release === "on" && computersOffered ? "on" : "soon";
}

/** The computer's setup pages under /where: shown only in a build whose mode is `on`, and redirected anywhere else (a typed address too). */
export const COMPUTER_PAGES: readonly string[] = ["which", "setup", "waiting", "approve", "connected", "allow", "chrome", "keep-on", "moving"];

/** The pages of This computer, and the question that leads to them: only for a window that can hold your Sylo itself. */
export const THIS_COMPUTER_PAGES: readonly string[] = ["which", "allow", "chrome", "keep-on", "moving"];

/**
 * This computer's pages only a Mac shows: its permissions (Computer use's own step) and Sylo in Chrome after them, which is part of Computer use.
 * A PC asks for nothing there, so its setup goes from which computer straight to Keep it on.
 */
export const PERMISSION_PAGES: readonly string[] = ["allow", "chrome"];

/**
 * The pages under /where a build hides, as its layout redirects a hidden step: every page of the computer's setup where the mode isn't `on`,
 * This computer's where this window can't hold your Sylo (a phone, a browser, Linux, a Mac or PC that can't), which set up another computer
 * only, and the permissions' pages where this computer asks none (a PC).
 */
export function hiddenWherePages(mode: WhereRelease, ctx: Pick<WhereContext, "holdsHere" | "permissions">): readonly string[] {
  if (mode !== "on") return COMPUTER_PAGES;
  if (!ctx.holdsHere) return THIS_COMPUTER_PAGES;
  return ctx.permissions ? [] : PERMISSION_PAGES;
}

/** Which computer: the one this window runs on (the desktop app on a Mac or PC that can hold it), or another one. */
export type WhichComputer = "this" | "other";

export type WhereRecord =
  /** In the cloud: nothing to set up. Settled as soon as it is chosen. */
  | { readonly where: "cloud" }
  | {
      readonly where: "computer";
      /** A window that can hold your Sylo asks which; anywhere else it is always another computer (null until asked). */
      readonly on: WhichComputer | null;
      /** When the person said they had set Sylo up on that computer ("I did it"): from then on the page waits for it. */
      readonly setUpAt: number | null;
      /** The name of the computer this device approved (the pairing's own label for it), once it joined. */
      readonly joined: string | null;
      /** This computer: went on from the permissions page, allowed or set up later (holding your Sylo needs none of them). A PC has none. */
      readonly allowed: boolean;
      /** This computer: went on from Keep it on. */
      readonly keptOn: boolean;
    };

export type ComputerRecord = Extract<WhereRecord, { where: "computer" }>;

/** A computer chosen, nothing done yet. */
export function computer(on: WhichComputer | null = null): ComputerRecord {
  return { where: "computer", on, setUpAt: null, joined: null, allowed: false, keptOn: false };
}

export interface WhereContext {
  /** This window can hold your Sylo itself (the desktop app on a Mac or PC that can): it alone is asked which computer. */
  readonly holdsHere: boolean;
  /** This computer asks for permissions before it holds your Sylo: a Mac, whose Computer use's own step comes first. A PC asks none. */
  readonly permissions: boolean;
  /** The computer's setup is live in this build (`whereMode` is `on`): where it isn't, a computer kept from before reopens the choice. */
  readonly computer: boolean;
}

/** The page the step opens on, or null once it is settled (the cloud chosen, or the person went on from the computer's last page). */
export function whereRoute(record: WhereRecord | null, settled: boolean, ctx: WhereContext): string | null {
  if (settled) return null;
  if (record === null) return "/where";
  if (record.where === "cloud") return null;
  if (!ctx.computer) return "/where";
  const on: WhichComputer | null = ctx.holdsHere ? record.on : "other";
  if (on === null) return "/where/which";
  if (on === "this") {
    if (!record.allowed && ctx.permissions) return "/where/allow";
    if (!record.keptOn) return "/where/keep-on";
    return "/where/moving";
  }
  if (record.joined !== null) return "/where/connected";
  if (record.setUpAt !== null) return "/where/waiting";
  return "/where/setup";
}

/**
 * The page after the permissions page: Sylo in Chrome where this build adds it (an optional page of its own, skippable, not kept in the record:
 * a relaunch on it opens Keep it on, which loses nothing), else Keep it on.
 */
export function afterAllow(chromeStep: boolean): string {
  return chromeStep ? "/where/chrome" : "/where/keep-on";
}

/** The page after Sylo in Chrome, whether it was done or skipped. */
export const AFTER_CHROME = "/where/keep-on";

/** How the permissions page was left: Continue with both allowed, or Set up later (holding your Sylo needs none of them). */
export type AllowAnswer = "allowed" | "later";

/**
 * Computer use's own offer on this Mac (features/hands macState.ts `FirstRunAnswer`), which opens over the app once after sign-in unless it
 * was answered. Set up later answers it "later", so it isn't asked again over the app. Continue answers nothing: it only allowed the
 * permissions, and the offer is still how the Mac gets linked and its folders chosen (it skips the permissions page already granted).
 */
export type FirstRunKept = "later";

/**
 * Where the permissions page leads, and the answer it keeps for Computer use's offer. Set up later goes straight to Keep it on: Sylo in
 * Chrome is part of Computer use, so it waits for the same later (Settings has both).
 */
export function pastAllow(answer: AllowAnswer, chromeStep: boolean): { readonly route: string; readonly firstRun: FirstRunKept | null } {
  if (answer === "later") return { route: AFTER_CHROME, firstRun: "later" };
  return { route: afterAllow(chromeStep), firstRun: null };
}

/**
 * How long a wait reads as picked up again, rather than just begun: a page that comes back after this long says so ("Picked up where you
 * left off"), so a person who closed the app knows nothing was lost.
 */
export const PICKED_UP_MS = 60_000;

/**
 * Whether the waiting page is a return to a wait begun before (the app was killed and opened on it, or put away a while), or the wait just
 * begun with "I did it".
 */
export function pickedUp(setUpAt: number | null, openedAt: number, openedByLaunch: boolean): boolean {
  return setUpAt !== null && (openedByLaunch || openedAt - setUpAt >= PICKED_UP_MS);
}

/** A computer's name as a sentence says it: the pairing's label up to what it runs on ("MacBook Air on macOS 27" is "MacBook Air"). */
export function shortName(label: string): string {
  const name = label.split(" on ")[0]?.trim();
  return name === undefined || name === "" ? label : name;
}
