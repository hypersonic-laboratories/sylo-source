// What the popup says, from the pairing's state: plain data a page draws, so the words are tested apart from the drawing. Every line is written
// here; nothing the service worker or a page sends is shown as a sentence.
import type { CopyKey } from "@sylo/protocol/box/chrome-config";
import type { ConnectionStatus, PopupState } from "./pair-host.ts";

/** The line the extension says of itself: the manifest's description and the popup's, one sentence. */
export const TAGLINE = "Let your Sylo control your browser.";

/** What this computer is called when no Sylo app names it: the platform Chrome says it runs on. */
export function platformName(os: string): string {
  switch (os) {
    case "mac":
      return "Mac";
    case "win":
      return "Windows";
    case "linux":
      return "Linux";
    case "cros":
      return "ChromeOS";
    default:
      return "Computer";
  }
}

export interface View {
  readonly kind: "starting" | "code" | "elsewhere" | "waiting" | "ended" | "connected";
  readonly title: string;
  readonly body: string;
  /** The words under the code: where else it can be typed. */
  readonly also?: string;
  /** The one button of a view that says this computer's Sylo is not the one to approve with: it shows the phone's code and QR after all. */
  readonly phone?: { readonly button: string };
  /** The code and the link a QR holds, while a code is shown. */
  readonly code?: string;
  readonly link?: string;
  /** Whole seconds until a code shown is replaced. */
  readonly secondsLeft?: number;
  /** Connected: how the link stands. Left out when the title already says it, so a line is never said twice. */
  readonly standing?: string;
  /** A short line under the buttons: how long an Undo lasts, or when a Disconnect finishes. */
  readonly hint?: string;
  readonly isOnline?: boolean;
  /** The words of the one button of a view that has one to start again; "Try again" without it. */
  readonly again?: string;
  /** Connected: the button that disconnects, which does it at once. */
  readonly disconnect?: { readonly button: string };
  /** Just disconnected: the button that undoes it, there until its few seconds pass. */
  readonly undo?: { readonly button: string };
  /** Connected: which Sylo this joined. */
  readonly joined?: string;
  /** Connected: a web login is watching a task here, and until when. Said as long as it is so, so the person can see it. */
  readonly watching?: string;
}

const STANDING: Readonly<Record<ConnectionStatus, string>> = Object.freeze({
  connecting: "Connecting…",
  online: "Online",
  offline: "Offline",
  ended: "Disconnected",
});

/** `technical`: a development build also says which backend and account the link joined; a customer's popup never does. */
export interface ViewOptions {
  readonly technical?: boolean;
  /** The person asked for the phone's code on a view that offered it as a choice. */
  readonly phone?: boolean;
  /** The zone the time of a watching web login is said in: the person's own unless a test says. */
  readonly timeZone?: string;
  /**
   * Lines the cloud worded (remote-config.ts), by key; a line it did not word is this file's. The words that ask the person to approve a pairing, what a
   * pairing that ended says, whether Sylo is connected, and the Disconnect and Undo buttons are written here alone.
   */
  readonly copy?: Readonly<Partial<Record<CopyKey, string>>>;
}

export function viewOf(state: PopupState, now: number, options: ViewOptions = {}): View {
  const say = (key: CopyKey, own: string): string => options.copy?.[key] ?? own;
  if (state.phase === "paired" && state.undoUntil !== undefined && state.undoUntil > now) {
    return {
      kind: "connected",
      title: say("undo.title", "Disconnected"),
      body: say("undo.body", "Your Sylo can no longer use this Chrome. You can connect it again later."),
      isOnline: false,
      undo: { button: "Undo" },
      hint: say("undo.hint", "Undo is there for a few seconds."),
    };
  }
  if (state.phase === "paired" && state.leaving === true) {
    // The time to undo has passed and the edge is yet to be told: the link is cut already, so no button is offered. The computer may well be online (the
    // tell takes a moment), so the words promise nothing about being offline.
    return {
      kind: "connected",
      title: say("leaving.title", "Disconnecting…"),
      body: say("leaving.body", "Your Sylo can no longer use this Chrome."),
      isOnline: false,
      hint: say("leaving.hint", "This finishes as soon as Chrome can reach Sylo."),
    };
  }
  if (state.phase === "paired") {
    return {
      kind: "connected",
      // The computer's name is not said here: the person may have renamed it since (Settings, Devices), and this page only knows what was signed.
      title: say("connected.title", "Connected to your Sylo"),
      body: say("connected.body", "Your Sylo works in tab groups of its own, and waits for you at payments and sign-ins."),
      standing: STANDING[state.connection],
      isOnline: state.connection === "online",
      disconnect: { button: "Disconnect" },
      ...(options.technical !== true || state.sylo === undefined || state.sylo.host === "" ? {} : { joined: joinedLine(state.sylo) }),
      ...(state.watchedUntil === undefined || state.watchedUntil <= now ? {} : { watching: watchingLine(state.watchedUntil, options.timeZone) }),
    };
  }
  if (state.phase === "idle") {
    return idleView(state.ended?.line, say("tagline", TAGLINE));
  }
  return pairingView(state, now, say("tagline", TAGLINE), options.phone === true);
}

function idleView(ended: string | undefined, tagline: string): View {
  if (ended === undefined) {
    return { kind: "starting", title: "Connecting…", body: tagline };
  }
  return { kind: "ended", title: "Not connected", body: ended, again: "Connect again" };
}

function pairingView(state: Extract<PopupState, { phase: "pairing" }>, now: number, tagline: string, phone: boolean): View {
  if (state.step === "ended") {
    return { kind: "ended", title: "Not connected", body: state.ended?.line ?? "That didn't work. Try again." };
  }
  if (state.step === "showing" && state.app === true) {
    // The app holds the code, but when its approval is not in front of the person (the app asks nothing, or is somewhere else) the code is the way
    // through: one button shows it, to be typed in the app.
    if (state.code !== undefined && phone) {
      return codeView(state, state.code, now, true);
    }
    return {
      kind: "waiting",
      title: "Approve it in Sylo on this computer",
      body: `Sylo asks if Chrome on ${state.label} may use your Sylo.`,
      ...(state.code === undefined ? {} : { phone: { button: "Show the code instead" } }),
    };
  }
  if (state.step === "showing" && state.code !== undefined) {
    return codeView(state, state.code, now, phone);
  }
  if (state.step === "waiting") {
    // The approver has the code and is looking at it: where it asked is where the person looks.
    return state.app === true
      ? { kind: "waiting", title: "Approve it in Sylo on this computer", body: `Sylo asks if Chrome on ${state.label} may use your Sylo.` }
      : { kind: "waiting", title: "Approve it in Sylo", body: "Your Sylo is asking you to approve this Chrome." };
  }
  return { kind: "starting", title: "Connecting…", body: tagline };
}

/** The view of a code being shown: the phone's QR and code, with the words about an app on this computer that did not take it. */
function codeView(state: Extract<PopupState, { phase: "pairing" }>, code: string, now: number, phone: boolean): View {
  if (state.host === "elsewhere" && !phone) {
    // An app runs here, but for another Sylo than this extension's: said in words, since a phone's QR would send the person away from an app that is right there.
    return {
      kind: "elsewhere",
      title: "This Mac has a different Sylo",
      body: "The Sylo app here connects to a different Sylo than this Chrome extension does, so it can't approve this one. Install the matching Sylo app, or use your phone.",
      phone: { button: "Use my phone" },
    };
  }
  const here = state.host === "closed";
  if (state.app === true) {
    return {
      kind: "code",
      title: "Type this code in Sylo",
      body: "Type it in Sylo on this computer, where it asks for a code. Or scan this with your phone's camera, then approve.",
      code,
      ...(state.link === undefined ? {} : { link: state.link }),
      ...(state.expires === undefined ? {} : { secondsLeft: Math.max(0, Math.ceil((state.expires - now) / 1000)) }),
    };
  }
  return {
    kind: "code",
    title: here ? "Open Sylo to approve" : "Approve on your phone",
    body: here
      ? "Open Sylo on this Mac and approve there. Or scan this with your phone's camera, then approve."
      : "Scan this with your phone's camera, then approve.",
    also: "Or in Sylo on a device you're signed in on: Settings, Devices, Add a device, then type this code.",
    code,
    ...(state.link === undefined ? {} : { link: state.link }),
    ...(state.expires === undefined ? {} : { secondsLeft: Math.max(0, Math.ceil((state.expires - now) / 1000)) }),
  };
}

/** Crypto objects rule 287: a view under a web grant ends at the grant's end, which the person is told. */
function watchingLine(until: number, timeZone: string | undefined): string {
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", ...(timeZone === undefined ? {} : { timeZone }) }).format(until);
  return `Watched from a web login, until ${time}.`;
}

function joinedLine(sylo: { readonly host: string; readonly tag?: string }): string {
  return sylo.tag === undefined ? `Joined to the Sylo at ${sylo.host}.` : `Joined to the Sylo at ${sylo.host}, account ${sylo.tag}.`;
}
