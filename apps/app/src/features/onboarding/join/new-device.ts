// Pure, no imports but types: node tests load it by relative path.
/**
 * The new-device page, apart from how it looks (NewDevice.tsx draws it): a device signed in to an account it isn't on yet shows its own
 * pairing code at once, for a device on the account to type or scan, with where it stands as three steps. Its words, those steps from the
 * pairing's own step (core/pairing/joiner.ts), and the offer of the recovery words, which is quiet at first and promoted once the code has
 * been up a minute with no device answering ("No other device nearby?"). The offer only ever changes how it looks: the page goes to the
 * words when the person picks them, never by itself.
 *
 * Nothing of the code is kept here: the joiner holds it in memory while the page is up, and a page opened again makes a fresh one.
 */

import { t } from "@lingui/core/macro";
import type { JoinStep } from "../../../core/pairing/joiner";

/** How long the code is up with nobody answering before the recovery words are offered as the way on. */
export const PROMOTE_MS = 60_000;

/** What this device is called on its page: "phone" on a phone, "Mac" or "PC" or "computer" in the desktop app, "device" anywhere else. */
export type DeviceNoun = string;

/** One whole message per noun, so word order and gender are the translator's; a name that is none of them (an iPad) is spliced as given. */
type NounForms = {
  readonly Mac: string;
  readonly PC: string;
  readonly computer: string;
  readonly phone: string;
  readonly device: string;
  readonly other: string;
};
function byNoun(noun: DeviceNoun, forms: NounForms): string {
  return noun === "Mac" || noun === "PC" || noun === "computer" || noun === "phone" || noun === "device" ? forms[noun] : forms.other;
}

export const NEW_DEVICE = {
  title: (noun: DeviceNoun) =>
    byNoun(noun, {
      Mac: t`This Mac is new here.`,
      PC: t`This PC is new here.`,
      computer: t`This computer is new here.`,
      phone: t`This phone is new here.`,
      device: t`This device is new here.`,
      other: t`This ${noun} is new here.`,
    }),
  lede: (noun: DeviceNoun) =>
    byNoun(noun, {
      Mac: t`Approve this Mac once, from another device you use Sylo on.`,
      PC: t`Approve this PC once, from another device you use Sylo on.`,
      computer: t`Approve this computer once, from another device you use Sylo on.`,
      phone: t`Approve this phone once, from another device you use Sylo on.`,
      device: t`Approve this device once, from another device you use Sylo on.`,
      other: t`Approve this ${noun} once, from another device you use Sylo on.`,
    }),
  get codeLabel() {
    return t`Your code`;
  },
  get codeLine() {
    return t`Type it on your other device. It changes every minute.`;
  },
  get qrLine() {
    return t`Scan it with your other device, or type the code. It changes every minute.`;
  },
  get showQr() {
    return t`Show a QR code`;
  },
  get showCode() {
    return t`Show only the code`;
  },
  get newCode() {
    return t`Show a new code`;
  },
  get gettingCode() {
    return t`Getting a code…`;
  },
  get words() {
    return t`Use my recovery words instead`;
  },
  get nearby() {
    return t`No other device nearby?`;
  },
  get otherEmail() {
    return t`Use another email`;
  },
  get cannot() {
    return t`This device can't show a code here. Use your recovery words to add it.`;
  },
} as const;

/** Where one step of the list stands: done, under way now, still to come, or stopped (the pairing ended before it). */
export type RowState = "done" | "now" | "next" | "stopped";

export interface StepRow {
  readonly key: "signed-in" | "approve" | "connected";
  readonly title: string;
  /** A line under the title, while it helps. */
  readonly line?: string;
  readonly state: RowState;
}

const signedInOn = (noun: DeviceNoun): string =>
  byNoun(noun, {
    Mac: t`Signed in on this Mac`,
    PC: t`Signed in on this PC`,
    computer: t`Signed in on this computer`,
    phone: t`Signed in on this phone`,
    device: t`Signed in on this device`,
    other: t`Signed in on this ${noun}`,
  });

const addPath = () => t`Open Sylo there, then Settings, Devices, Add a device, and enter this code.`;
/** Once a push service took the join notice for at least one other device (backend API spec, rule 154). */
const told = () => t`We let your other devices know. Enter this code on one of them.`;

/**
 * The three steps, from where the pairing stands. Signing in is behind the page, so it is always done. `asked` is whether the other devices
 * were told (core/pairing/joiner.ts): only `sent` says they were; anything else gives the way there by hand, which is true either way.
 */
export function newDeviceSteps(step: JoinStep, noun: DeviceNoun, asked?: "sent" | "none"): readonly StepRow[] {
  const signedIn: StepRow = { key: "signed-in", title: signedInOn(noun), state: "done" };
  const connected = (state: RowState): StepRow => ({ key: "connected", title: state === "now" ? t`Connecting…` : t`Connected`, state });
  switch (step) {
    case "finding":
    case "waiting":
      return [
        signedIn,
        { key: "approve", title: t`Approve on your other device`, line: t`It asks you to confirm it's you there.`, state: "now" },
        connected("next"),
      ];
    case "joining":
      return [signedIn, { key: "approve", title: t`Approved on your other device`, state: "done" }, connected("now")];
    case "joined":
      return [signedIn, { key: "approve", title: t`Approved on your other device`, state: "done" }, connected("done")];
    case "ended":
      return [signedIn, { key: "approve", title: t`Not added this time`, state: "stopped" }, connected("next")];
    default:
      return [
        signedIn,
        { key: "approve", title: t`Waiting for your other device`, line: asked === "sent" ? told() : addPath(), state: "now" },
        connected("next"),
      ];
  }
}

/** What a step's row says to a screen reader: its title, then where it stands. */
export function rowLabel(row: StepRow): string {
  const title = row.title;
  const line = row.line ?? "";
  const state = { done: t`done`, now: t`in progress`, next: t`not yet`, stopped: t`stopped` }[row.state];
  return row.line ? t`${title}, ${state}. ${line}` : t`${title}, ${state}`;
}

/** The pairing steps in which the other device has taken the code: from then on the words aren't pressed on the person. */
const ANSWERED: ReadonlySet<JoinStep> = new Set(["finding", "waiting", "joining", "joined"]);

export interface OfferClock {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

const REAL_CLOCK: OfferClock = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * The offer of the recovery words on the page: quiet until the page has been up `PROMOTE_MS`, then promoted, and promoted it stays (a code
 * renewing, or the other device stepping in and out, doesn't take it back). It is shown as promoted only while no device has taken the code.
 * `choose()` is the only way to the words: the timer changes how the offer looks and nothing else.
 */
export class WordsOffer {
  readonly #clock: OfferClock;
  readonly #onWords: () => void;
  readonly #listeners = new Set<() => void>();
  #timer: unknown;
  #promoted = false;

  constructor(onWords: () => void, clock: OfferClock = REAL_CLOCK) {
    this.#onWords = onWords;
    this.#clock = clock;
  }

  /** The page is up: the minute starts. */
  start(): void {
    if (this.#timer !== undefined || this.#promoted) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      this.#promoted = true;
      for (const listener of this.#listeners) listener();
    }, PROMOTE_MS);
  }

  /** The page went away: the timer with it. */
  stop(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#listeners.clear();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly isPromoted = (): boolean => this.#promoted;

  /** How the offer shows with the pairing at `step`: promoted after the minute, unless the other device has the code now. */
  shows(step: JoinStep): "quiet" | "promoted" {
    return this.#promoted && !ANSWERED.has(step) ? "promoted" : "quiet";
  }

  /** The person picked the words. */
  choose(): void {
    this.#onWords();
  }
}
