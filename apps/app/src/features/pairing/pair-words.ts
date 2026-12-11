import { t } from "@lingui/core/macro";
// Pure, no imports: node tests load it by relative path.
/**
 * Every word of pairing the screens say themselves, in one place: the same word for the same state on a phone, the web and the desktop
 * app, whichever side of the pairing the device is. Short on purpose: a title and at most one line. The sentences a pairing's endings and
 * the approval sheet's facts are written in src/core/pairing/words.ts; this file is only what the screens add around them.
 */

/** Which side of a pairing a screen is on: `add`, a device on the account adding another; `use`, a new device using one on the account. */
export type PairSide = "add" | "use";

export const PAIR = {
  get title() {
    return { add: t`Add a device`, use: t`Use another device` };
  },
  get show() {
    return t`Show a code`;
  },
  get scan() {
    return t`Scan a code`;
  },
  get type() {
    return t`Type a code`;
  },
  // the code on show: the other device scans a QR where the build has a link host, and otherwise types
  get showQr() {
    return t`Scan this on your other device`;
  },
  get showCode() {
    return t`Type this on your other device`;
  },
  get scanTitle() {
    return t`Scan a code`;
  },
  get scanLine() {
    return t`Point the camera at the code on your other device.`;
  },
  get typeTitle() {
    return t`Type the code`;
  },
  get typeLine() {
    return t`It's on your other device.`;
  },
  // inside Scan, and the way back to it
  get typeInstead() {
    return t`Type the code`;
  },
  get scanInstead() {
    return t`Scan instead`;
  },
  get showInstead() {
    return t`Show a code instead`;
  },
  get scanAgain() {
    return t`Scan again`;
  },
  get checking() {
    return t`Checking the code…`;
  },
  get waitingToAdd() {
    return t`Waiting for your other device…`;
  },
  get approveThere() {
    return t`Approve on your other device`;
  },
  get adding() {
    return { add: t`Adding the device…`, use: t`Adding this device…` };
  },
  get added() {
    return t`Device added`;
  },
  get joined() {
    return t`You're in`;
  },
  get tryAgain() {
    return t`Try again`;
  },
  // the fifth computer: trying again only repeats the refusal, so the way on is the list the person removes one from
  get openDevices() {
    return t`Open Devices`;
  },
  get notNow() {
    return t`Not now`;
  },
  get back() {
    return t`Back`;
  },
  get cannot() {
    return { add: t`Sign in on this device first.`, use: t`This device can't join an account here. Try the app on your phone.` };
  },
};

/** What an ended pairing's main button does: an ending only Devices can mend (a fifth computer, which trying again would only repeat) opens Devices where it can. */
export function endedAction(code: string | undefined, canOpenDevices: boolean): "devices" | "again" {
  return code === "web_limit" && canOpenDevices ? "devices" : "again";
}

/**
 * What a code on show offers under it: Scan instead where this device has a camera, and Type a code where it has none (a Mac, a browser), so
 * the other device's code can still be entered here. Never both: the scanner has its own way to the field.
 */
export function showingChoice(
  onScan: (() => void) | undefined,
  onType: () => void,
): { readonly label: string; readonly hint: string; readonly onPress: () => void } {
  return onScan
    ? { label: PAIR.scanInstead, hint: t`Opens the camera, to scan the QR code your other device shows`, onPress: onScan }
    : { label: PAIR.type, hint: t`Opens a field, to type the code your other device shows`, onPress: onType };
}

/**
 * A device asked to join (the join notice, backend API spec, rules 154 to 156): Add a device opened from its notification on a phone, and the
 * sheet over the conversation in the desktop app. What the notice is, true whoever caused it; nothing here approves, the code and the
 * person's presence still do.
 */
export const ASKED = {
  get title() {
    return t`A device wants to join`;
  },
  line: (scans: boolean) =>
    scans
      ? t`It signed in with your account. Scan or type the code it shows to approve it. This lets it open your Sylo's data.`
      : t`It signed in with your account. Type the code it shows to approve it. This lets it open your Sylo's data.`,
  get scan() {
    return t`Scan the code`;
  },
  get type() {
    return t`Type the code`;
  },
  get next() {
    return t`Next, you'll see what it says it is and confirm it's you.`;
  },
  get notMine() {
    return t`Not mine`;
  },
  get notYou() {
    return t`Didn't just sign in on another device? Choose Not mine.`;
  },
  get continue() {
    return t`Continue`;
  },
  /** The desktop app's system notification, while the person isn't looking at its window. */
  get notice() {
    return t`A device wants to join your Sylo`;
  },
};

/** The first screen of a new computer or browser: its own code, at once, for a phone to scan. */
export const HERE = {
  // the noun stays English for the code that compares it; each one is a whole message so gender and word order are the translator's
  qr: (noun: string) => {
    switch (noun) {
      case "Mac":
        return t`Scan with your phone to add this Mac`;
      case "PC":
        return t`Scan with your phone to add this PC`;
      case "computer":
        return t`Scan with your phone to add this computer`;
      case "phone":
        return t`Scan with your phone to add this phone`;
      case "device":
        return t`Scan with your phone to add this device`;
      default:
        return t`Scan with your phone to add this ${noun}`;
    }
  },
  code: (noun: string) => {
    switch (noun) {
      case "Mac":
        return t`Add this Mac`;
      case "PC":
        return t`Add this PC`;
      case "computer":
        return t`Add this computer`;
      case "phone":
        return t`Add this phone`;
      case "device":
        return t`Add this device`;
      default:
        return t`Add this ${noun}`;
    }
  },
  get codeLine() {
    return t`On your phone, open Add a device and type this code.`;
  },
  // one way out for someone with no Sylo on any phone yet, and for someone who would rather type: it covers signing up and signing in
  get email() {
    return t`New to Sylo? Continue with email`;
  },
  get approve() {
    return t`Approve on your phone`;
  },
  adding: (noun: string) => {
    switch (noun) {
      case "Mac":
        return t`Adding this Mac…`;
      case "PC":
        return t`Adding this PC…`;
      case "computer":
        return t`Adding this computer…`;
      case "phone":
        return t`Adding this phone…`;
      case "device":
        return t`Adding this device…`;
      default:
        return t`Adding this ${noun}…`;
    }
  },
  get joined() {
    return t`You're in`;
  },
  get notAdded() {
    return t`Not added`;
  },
  get cannot() {
    return t`This build can't add a device yet.`;
  },
  // a browser logging in through a phone holds no keys and has no sign-up of its own
  login: {
    get qr() {
      return t`Scan with your phone to log in`;
    },
    get code() {
      return t`Log in with your phone`;
    },
    get adding() {
      return t`Logging in…`;
    },
    get done() {
      return t`You're logged in`;
    },
    get notIn() {
      return t`Not logged in`;
    },
    get cannot() {
      return t`This build has no way to log in yet.`;
    },
    // under the code: the way on for someone who has no Sylo yet, or no phone with them
    get noApp() {
      return t`No Sylo yet, or no phone with you?`;
    },
    get getPhone() {
      return t`Get Sylo for your phone`;
    },
    get getComputer() {
      return t`Get Sylo for your computer`;
    },
  },
};

/** What a computer is called on its own screen: "Mac", "PC", else "computer". `system` is a User-Agent, or the platform's name. */
export function computerNoun(system: string): string {
  if (/\bMacintosh\b|\bMac OS X\b|\bmacOS\b|\bMac OS\b|\bDarwin\b/i.test(system)) return "Mac";
  if (/\bWindows\b/i.test(system)) return "PC";
  return "computer";
}

/** A sentence as a line on a card: the full stop an identity or a place doesn't need at the end of a line of its own. */
export function lineOf(sentence: string): string {
  return sentence.endsWith(".") ? sentence.slice(0, -1) : sentence;
}

/** A web login's length as the two columns of its choice, who it's for and how long: "Shared computer, 12 hours" is "Shared computer" and "12 hours". */
export function lengthParts(length: string): { readonly name: string; readonly time?: string } {
  const at = length.lastIndexOf(", ");
  return at < 0 ? { name: length } : { name: length.slice(0, at), time: length.slice(at + 2) };
}

/** What the approval card draws. */
export interface CardLines {
  readonly claim: string;
  readonly name: string;
  readonly says: string;
  readonly where: string;
  readonly warning: string;
}

/**
 * The lines of the approval card, in the order they are read: what it says it is (the small `claim` label over its `name`, and `says`, the whole
 * sentence a screen reader hears), where our servers saw it, and what to do about it.
 */
export function cardLines(words: CardLines): CardLines {
  return { claim: words.claim, name: words.name, says: lineOf(words.says), where: lineOf(words.where), warning: words.warning };
}

/** At most this high is a pinned Approve and Not now (two buttons and their gaps). */
export const PINNED_H = 132;
const PAGE_TOP_GAP = 24;
const MIN_BOTTOM_GAP = 16;

/**
 * Whether Approve and Not now may be pinned under the words: only on a narrow window, and only when every word of the page (its measured height
 * `bodyH`, under the top inset and gap) fits above the buttons. Otherwise the buttons follow the words, so the warning is never scrolled out of
 * sight behind a button that can be pressed. Not measured yet is not pinned.
 */
export function fitsPinned(page: {
  readonly bodyH: number | undefined;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly wide: boolean;
}): boolean {
  const { bodyH, top, bottom, height, wide } = page;
  return !wide && bodyH !== undefined && bodyH + top + PAGE_TOP_GAP + PINNED_H + Math.max(bottom, MIN_BOTTOM_GAP) <= height;
}
