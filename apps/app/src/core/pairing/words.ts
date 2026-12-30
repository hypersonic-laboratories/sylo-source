// What the pairing screens say, written on this device: every way a pairing ends as a plain sentence, what a typed code that doesn't read
// gets, and what the approving phone shows before the person approves a new device or a web login (backend API spec, rule 135), from what it
// holds itself: the label the offer carried, as the joiner's own word, and the place the edge's token gave. Never from text a server sent.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { OpenedWebOffer } from "@sylo/crypto";
import type { PairingCodeError } from "@sylo/protocol/pairing-code";
import { setupLine } from "../auth/setup-words.ts";
import { deviceProblemOf } from "../device/enroll.ts";
import { addFromPhoneLine, lineTroubleLine } from "../people/line-words.ts";
import { LINE_TROUBLE, USE_PHONE } from "../people/own-line.ts";
import type { Place } from "./backend.ts";
import type { WebLength } from "./devices.ts";
import { browserName } from "./model-name.ts";

/**
 * Which side a sentence is for: a new device joining, the phone approving it, a browser logging in, or the phone approving that. A browser's
 * sides say their own words where they differ, and a device's sides' otherwise.
 */
export type PairingSideName = "joiner" | "approver" | "browser" | "web-approver";

const DEVICE_SIDE: Readonly<Record<PairingSideName, "joiner" | "approver">> = Object.freeze({
  joiner: "joiner",
  approver: "approver",
  browser: "joiner",
  "web-approver": "approver",
});

/** Why a pairing ended, as a code (a backend's, the crypto core's, or the app's own) and the sentence the person reads. */
export interface PairingEnd {
  readonly code: string;
  readonly line: string;
}

const safe = (): string => t`Your devices couldn't check each other safely, so nothing was added. Start again.`;
const again = (): string => t`Something went wrong, so nothing was added. Start again.`;

/** The crypto core's refusals of a handshake, an offer or a transfer: the two sides didn't hold the same code, or something in between changed a message. */
const REFUSED_SAFELY: ReadonlySet<string> = new Set([
  "invalid_share",
  "wrong_pairing",
  "open_failed",
  "invalid_object",
  "invalid_key",
  "wrong_device",
  "key_mismatch",
  "chain_broken",
  "bad_signature",
  "unknown_key",
  "change_mismatch",
  "wrong_key_role",
  "wrong_head",
  "dev_device",
]);

type DeviceSide = "joiner" | "approver";

/** A sentence that ends in "scan the code again" when this device scanned, and in "try again for a new code" when it showed the code. */
const scanAgain = (how: "scan" | "show", scan: () => string, show: () => string): string => (how === "show" ? show() : scan());

/** What a pairing's ending says on either side of a device's pairing: the sentences that are the same for the joiner and the approver. */
function sharedLine(key: string): string | undefined {
  switch (key) {
    case "not_found":
      return t`No device is showing that code right now. Check it, or ask for a new one.`;
    case "pairing_taken":
      return t`Another device already answered that code. Ask for a new one and try again.`;
    case "not_chrome":
      return t`That code wasn't from Sylo in Chrome, so it was declined and nothing was added.`;
    case "update_chrome":
      return t`Update Sylo in Chrome to connect. Nothing was added.`;
    case "guest_mark":
      return t`Sylo couldn't set that browser up as a guest, so nothing was added. Try again.`;
    case "wrong_code":
      return t`The two devices didn't have the same code, so nothing was added. Start again.`;
    case "head_missing":
      return t`This device couldn't finish joining your account. Start again.`;
    case "lapsed":
      return t`A computer's 30 days ran out and Sylo couldn't clear it just now, so nothing was added. Try again.`;
    case "stale_statement":
      return t`That took too long, so nothing was added. Start again.`;
    case "head_used":
      return t`That approval was already used, so nothing was added. Start again.`;
    case "claim_lapsed":
      return t`The new device didn't finish joining. If it isn't in your list of devices, add it again.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "rate_limited":
      return t`Too many tries just now. Wait a minute, then try again.`;
    default:
      return undefined;
  }
}

/** The sentences about this phone's own keys and clock, the same on both sides. */
function keysLineOf(key: string): string | undefined {
  switch (key) {
    case "no_check":
      return t`Set a screen lock on this phone first: Sylo keeps your keys behind it.`;
    case "keys":
      return t`This device couldn't make its keys. Try again.`;
    // no "Try again": a phone with no secure hardware for its keys never makes them (the sign-in's own sentence)
    case "no_secure_hardware":
      return setupLine("no_secure_hardware");
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode on this phone to approve.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "stale_request":
      return t`This device's clock looks wrong. Set it to the right time, then start again.`;
    default:
      return undefined;
  }
}

/** What a device's pairing ending says to the joiner. */
function joinerLine(key: string): string | undefined {
  switch (key) {
    case "declined":
      return t`Your other device said no, so this one wasn't added.`;
    case "expired":
      return t`That took too long, so this code stopped working. Start again for a new one.`;
    case "withdrawn":
    case "stalled":
    case "web_limit":
      return again();
    case "wrong_role":
      return t`That code is from a device that's joining too. Type the code your signed-in device shows.`;
    case "wrong_kind":
      return t`That code is for a web login, not for this device. Type the code your signed-in device shows.`;
    // the joiner's own refusal of a session for someone other than who signed in here; to the approver (and a browser) it stays the core's refusal
    case "wrong_account":
      return t`The device that approved is on another account, so nothing was added. Approve from a device on the account you signed in with.`;
    case "head_conflict":
      return t`Your account changed while this device was joining. Start again.`;
    case "no_device":
      return t`This device can't join an account. Try another device.`;
    default:
      return undefined;
  }
}

/** What a device's pairing ending says to the phone approving it. */
function approverLine(key: string, how: "scan" | "show"): string | undefined {
  switch (key) {
    case "declined":
      return t`You said no. Nothing was added.`;
    case "expired":
      return scanAgain(
        how,
        () => t`This request expired. Scan the code again.`,
        () => t`This request expired. Try again for a new code.`,
      );
    case "withdrawn":
      return scanAgain(
        how,
        () => t`The other device stopped waiting, so nothing was added. Scan the code again.`,
        () => t`The other device stopped waiting, so nothing was added. Try again for a new code.`,
      );
    case "stalled":
      return scanAgain(
        how,
        () => t`That didn't finish, so nothing was added. Scan the code again.`,
        () => t`That didn't finish, so nothing was added. Try again for a new code.`,
      );
    case "wrong_role":
      return t`That code is from a device that's already signed in. Type the code the new device shows.`;
    case "wrong_kind":
      return t`What asked to join isn't what its code was for, so nothing was added. Start again.`;
    case "wrong_account":
      return safe();
    case "head_conflict":
      return t`Your account changed while you were approving. Start again.`;
    case "no_device":
      return t`This device can't add another one right now.`;
    // a fifth computer (crypto objects spec, rule 246): nothing was signed
    case "web_limit":
      return t`Four computers can already sign in for you, the most there can be. Remove one in Devices, then try again.`;
    default:
      return undefined;
  }
}

/** What a device's pairing ending says on `side`, or undefined for a code with no sentence of its own. */
function deviceLine(key: string, side: DeviceSide, how: "scan" | "show"): string | undefined {
  const own = side === "joiner" ? joinerLine(key) : approverLine(key, how);
  return own ?? sharedLine(key) ?? keysLineOf(key);
}

/** What a web login's ending says to the browser, where a device's sentence would be wrong. */
function browserLine(key: string): string | undefined {
  switch (key) {
    case "declined":
      return t`Your phone said no, so this browser isn't logged in.`;
    case "wrong_code":
      return t`The code didn't match on both sides, so this browser isn't logged in. Start again.`;
    case "wrong_account":
      return safe();
    case "no_device":
      return t`This browser can't run what Sylo's login needs. Try another browser.`;
    case "no_core":
      return t`Sylo's login code didn't load in this browser. Reload the page to try again.`;
    // a build that wasn't given its backend's address: not the browser's fault, and no retry helps
    case "no_backend":
      return t`This copy of Sylo wasn't built with an address to connect to, so it can't pair. Install a fresh copy.`;
    case "no_key_store":
      return t`This browser can't keep a login, as in a private window. Try a normal window.`;
    default:
      return undefined;
  }
}

/** What a web login's ending says to the phone approving it, where a device's sentence would be wrong. */
function webApproverLine(key: string, how: "scan" | "show"): string | undefined {
  switch (key) {
    case "declined":
      return t`You said no. The browser isn't logged in.`;
    case "withdrawn":
      return scanAgain(
        how,
        () => t`The browser stopped waiting, so it isn't logged in. Scan the code again.`,
        () => t`The browser stopped waiting, so it isn't logged in. Try again for a new code.`,
      );
    case "claim_lapsed":
      return t`The browser didn't finish logging in. If it doesn't show your chat, start again there.`;
    case "no_device":
      return t`This device can't approve a web login right now.`;
    case "no_key_set":
      return t`This version can't approve a web login yet. Update the app, then try again.`;
    case "no_current_epoch":
      return t`Your account is still setting up its keys. Try again in a moment.`;
    default:
      return undefined;
  }
}

/**
 * The code shown, as a screen reader says it: each character on its own, so it is spelled rather than read as a word, and its two groups
 * with a pause between (`K7MPQ-9WX4J` is "Code K 7 M P Q, 9 W X 4 J"). The dash only shows where the groups part; said, it was "dash".
 */
export function codeLabel(code: string): string {
  const groups = code.split("-").filter((group) => group !== "");
  const spelled = groups.map((group) => [...group].join(" ")).join(", ");
  return t`Code ${spelled}`;
}

/** Codes said as another's: a pairing the backend no longer holds has lapsed. */
const ALIASES: Readonly<Record<string, string>> = Object.freeze({ pairing_not_found: "expired" });

/** A web login's own sentence for `key` on `side`; undefined on a device's side, or where the device's sentence is right. */
function webLineOn(key: string, side: PairingSideName, how: "scan" | "show"): string | undefined {
  if (side === "browser") {
    return browserLine(key);
  }
  return side === "web-approver" ? webApproverLine(key, how) : undefined;
}

/** The sentence for a pairing that ended with `code`, on `side`. */
export function endLine(code: string, side: PairingSideName, how: "scan" | "show" = "scan"): string {
  if (REFUSED_SAFELY.has(code)) {
    return safe();
  }
  const key = ownOf(ALIASES, code) ?? (code.startsWith("keys:") ? keysLine(code) : code);
  const web = webLineOn(key, side, how);
  if (web !== undefined) {
    return web;
  }
  // a phone that showed the code starts again by showing a new one, not by scanning
  return deviceLine(key, DEVICE_SIDE[side], how) ?? again();
}

/** Why it ended, with its sentence. */
export function ended(code: string, side: PairingSideName, how: "scan" | "show" = "scan"): PairingEnd {
  return { code, line: endLine(code, side, how) };
}

/**
 * A presence check on the approval sheet that signed nothing, said while the sheet stays up: the check dismissed (`cancelled`), none set up
 * (`unavailable`), or this phone's keys still moving to its hardware (`keys_moving`). Undefined for any other code, which ends the pairing.
 */
export function askingProblem(code: string): string | undefined {
  switch (code) {
    case "cancelled":
      return t`Approving needs Face ID, your fingerprint or your passcode. Try again, or say no.`;
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode on this phone to approve.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    // a computer or a browser signs no line statement (crypto objects spec, rule 357): the sheet stays up, and the person approves on their phone
    case USE_PHONE:
      return addFromPhoneLine();
    default:
      // a served line this phone didn't take, for an approval that needed it: the sheet stays up, and nothing was signed
      return LINE_TROUBLE.has(code) ? lineTroubleLine() : undefined;
  }
}

/** `table`'s own member `name`, never one it inherits. */
function ownOf<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** What a typed code that doesn't read gets (the pairing code spec, rule 6), said once the person is done or 10 symbols are in. */
export function typedLine(problem: PairingCodeError): string {
  switch (problem) {
    case "bad_character":
      return t`Codes use only the letters and digits shown, with no 0, 1, I, L or O. Check what you typed.`;
    case "wrong_length":
      return t`A code has 10 letters and digits.`;
    case "bad_check":
      return t`That code has a typo. Check each letter and digit.`;
  }
}

/** What a presence check says on the approving phone's sheet: for a device, the statement adding it, which is the one thing the person confirms. */
export const PROMPTS = Object.freeze({
  get statement(): string {
    return t`Confirm it's you to add a new device to your account`;
  },
  get webStatement(): string {
    return t`Confirm it's you to let this computer sign in for you`;
  },
});

/** What each length is called on the sheet (backend API spec, rule 135). */
export const WEB_LENGTHS: Readonly<Record<WebLength, string>> = Object.freeze({
  get shared(): string {
    return t`Shared computer, 12 hours`;
  },
  get mine(): string {
    return t`My computer, 30 days`;
  },
});

/** What the approving phone shows before the person approves a new device (rule 135), every line written here. */
export interface AskingWords {
  readonly title: string;
  /** What is joining. */
  readonly what: string;
  /** The joiner's label, as its own word: the sentence a screen reader says for the card. */
  readonly says: string;
  /** The joiner's label in quotes, the card's main line, always drawn under `claim`: the quotes keep it the joiner's word, never the sheet's. */
  readonly name: string;
  /** The small label over `name` that marks it as what the joiner says of itself: nothing checked it. */
  readonly claim: string;
  /** Where our servers saw it, or that it isn't known. */
  readonly where: string;
  readonly warning: string;
}

/** The label over a claimed name on the approval card: the name is the joiner's own word, never checked. */
function claimLabel(): string {
  return t`It says it's`;
}

/** A claimed name as the card's main line: in quotes, so a label that reads like the sheet's own words still reads as what the joiner says. */
function quotedName(name: string): string {
  return t`“${name}”`;
}

/** The approval sheet's words for a new device whose offer says `label`, seen at `place`. */
export function askingWords(label: string, place: Place | undefined): AskingWords {
  const called = browserName(plainText(label));
  return {
    title: t`Add this device?`,
    what: t`A new device is asking to join your account. It will hold all your keys.`,
    says: t`It says it's “${called}”.`,
    name: quotedName(called),
    claim: claimLabel(),
    where: placeLine(place),
    warning: t`Approve only a device you're setting up right now, in your hands. Never approve because someone sent you a code or a site showed you one.`,
  };
}

/** `names` as a sentence's list: "a", "a and b", "a, b and c". */
function listed(names: readonly string[]): string {
  if (names.length < 2) {
    return names.join("");
  }
  const head = names.slice(0, -1).join(", ");
  const last = names.at(-1) ?? "";
  return t`${head} and ${last}`;
}

/** The scopes of a web device's join, in the words a person reads; `vault` has its own sentence. */
function scopeWord(scope: string): string | undefined {
  switch (scope) {
    case "connectors":
      return t`connected accounts`;
    case "conversation":
      return t`chats`;
    case "core":
      return t`settings`;
    case "files":
      return t`files`;
    case "profile":
      return t`profile`;
    default:
      return undefined;
  }
}

/** How long a web device lasts, and when it locks (crypto objects spec, rule 251; client protocol, rule 917). */
const WEB_DEVICE_DAYS = 30;

/** What the sheet for a computer that asks to sign in for the person says; `ending` holds the lines under the card. */
export interface WebDeviceAskingWords extends AskingWords {
  readonly ending: string;
}

/** Whether the computer's passkey is synced to the person's other computers, as the join proof's flags say (crypto objects spec, rules 249 and 259). */
function syncLine(web: Pick<OpenedWebOffer, "be" | "bs">): string {
  if (web.bs) {
    return t`Its passkey is synced to your other computers.`;
  }
  return web.be ? t`Its passkey may be synced to your other computers.` : t`Its passkey stays on this computer.`;
}

/**
 * The approval sheet's words for a computer whose browser asks to be one of the person's devices (backend API spec, rule 152), written only from what the
 * core verified of its join (`web`: its scopes, whether its passkey may sync, and when it ends) and the label and place the sheet quotes as the offer's own
 * words: that it can sign in for them with the saved logins in their Vault, once unlocked with this computer's passkey; that it stays 30 days and locks
 * after 15 minutes without use; whether the passkey is synced to their other computers; and what an extension allowed to read Sylo's pages on that computer, or someone holding both
 * the passkey account and a copy of the profile, could do.
 */
export function webDeviceAskingWords(label: string, place: Place | undefined, web: Pick<OpenedWebOffer, "scopes" | "be" | "bs">): WebDeviceAskingWords {
  const also = web.scopes.flatMap((scope) => scopeWord(scope) ?? []);
  const vault = web.scopes.includes("vault")
    ? t`Once you unlock it with this computer's passkey, it can sign in for you with the saved logins in your Vault. At Transcendence it signs in without asking you about each site.`
    : "";
  const held = listed(also);
  const reads = also.length === 0 ? "" : t`It will also hold your ${held}.`;
  const called = browserName(plainText(label));
  const days = WEB_DEVICE_DAYS;
  return {
    title: t`Let this computer sign in for you?`,
    what: [vault, reads].filter((part) => part !== "").join(" "),
    says: t`It says it's “${called}”.`,
    name: quotedName(called),
    claim: claimLabel(),
    where: placeLine(place),
    warning: t`Approve only a computer you're setting up right now, in front of you. Never approve because someone sent you a code or a site showed you one.`,
    ending: [
      t`It stays on your account for ${days} days and locks after 15 minutes without use. You can renew it from your phone or remove it any time in Devices.`,
      syncLine(web),
      t`A browser extension allowed to read Sylo's pages on that computer can see what it holds while it's unlocked, and anyone who has both your passkey account and a copy of this browser's profile can open it.`,
    ].join("\n\n"),
  };
}

/**
 * The approval sheet's one line for a computer asking to sign in for the person, where the build has chats (backend API spec, rule 152; the chats spec, rule 55):
 * that this browser gets their chats too, can read and send in them once unlocked, and that a browser extension allowed on that page can read them while it is.
 */
export function webDeviceTalkWords(): { readonly label: string; readonly line: string } {
  return {
    label: t`Chats with people`,
    line: t`This browser gets your chats too. Once it's unlocked it can read and send in them, and a browser extension allowed on that page can read them while it's unlocked.`,
  };
}

/** The approval sheet's words for a browser whose offer says `label`, seen at `place`: the device's, with how long and how it ends. */
export interface WebAskingWords extends AskingWords {
  /** The two lengths to pick from, by name. */
  readonly lengths: Readonly<Record<WebLength, string>>;
  /** That any of the person's devices can end it. */
  readonly ending: string;
}

/** The approval sheet's words for a web login whose offer says `label`, seen at `place` (rule 135), every line written here. */
export function webAskingWords(label: string, place: Place | undefined): WebAskingWords {
  const called = browserName(plainText(label));
  return {
    title: t`Log in on the web?`,
    // the title says a browser is asking to log in; this says what the login reaches and that it never holds a key
    what: t`While it's open it can read and chat with your Sylo, and watch and take over your Sylo's browser. It never holds your keys.`,
    says: t`It says it's “${called}”.`,
    name: quotedName(called),
    claim: claimLabel(),
    where: placeLine(place),
    // worded as the other asks' warnings are: "Approve only …", then "Never approve because …"
    warning: t`Approve only if you're logging in right now, on a screen in front of you. Never approve because someone sent you a code or a site you didn't open showed you one.`,
    lengths: WEB_LENGTHS,
    ending: t`Any of your devices can end it.`,
  };
}

/** The approval sheet's words for the Chrome extension, which holds no data and has no lengths to pick from. */
export interface HandsAskingWords extends AskingWords {
  /** That it stays until the person ends it (7 days for an extension of an older version), and that any of their devices can end it. */
  readonly ending: string;
  /** What the sheet says once it is done. */
  readonly done: string;
}

/**
 * The approval sheet's words for the Chrome extension, seen at `place`: one tap, no name to fill in. The offer's computer name, cleaned to one line, is
 * what the grant carries (the person renames it later in Devices) and is always quoted as what the Chrome says. It is put in the question and the
 * done line only when `onThisComputer`: the code came by this Mac's own host and the name is the one the host read from the system. Every other line
 * is written here, never from text the extension sent.
 */
export function handsAskingWords(said: string, place: Place | undefined, onThisComputer = false, lasting = true): HandsAskingWords {
  const called = computerName(said) ?? t`this computer`;
  const quoted = plainText(said);
  // The offer's word is put in the question only when this Mac's own name vouches for it; from a phone or a scanned code it is only quoted.
  return {
    title: onThisComputer ? t`Let Chrome on ${called} use your Sylo?` : t`Let a new Chrome use your Sylo?`,
    what: t`Your Sylo can open the sites you allow in Chrome, read them, click and type. It can't read your passwords or cookies. Payments and sign-ins wait for you.`,
    says: t`It calls itself “${quoted}”.`,
    name: quotedName(quoted),
    claim: t`It calls itself`,
    where: placeLine(place),
    warning: t`Approve only a Chrome you're setting up right now, on a screen in front of you. Never approve because someone sent you a code or a site you didn't open yourself showed you one.`,
    // An extension that does not say it accepts a grant that lasts (one built before) gets the week it always did, and the sheet says so.
    ending: lasting
      ? t`It stays until you end it. Any of your devices can end it. You can rename it in Settings, Devices.`
      : t`It lasts 7 days. Any of your devices can end it. You can rename it in Settings, Devices.`,
    done: onThisComputer ? t`Your Sylo can use Chrome on ${called}` : t`Your Sylo can use that Chrome`,
  };
}

/** The most code points a computer's name holds, as a grant's `ext.label` does. */
export const MAX_COMPUTER_NAME = 64;
const LINE_BREAKS = /[\p{Cc}\u2028\u2029]/gu;
/** The invisible formatting characters (Cf): the direction marks and isolates among them, which would reorder the text around a name. */
const FORMATTING = /\p{Cf}/gu;

/** Text from another party as one plain line: no control or line characters, and none of the invisible formatting that reorders what is around it. */
export function plainText(text: string): string {
  return text.replaceAll(LINE_BREAKS, " ").replaceAll(FORMATTING, "").trim().replaceAll(/\s+/g, " ");
}

/** A name the person gave a computer, as the grant holds it: one line of 1 to 64 code points with no control or formatting characters; undefined when none is left. */
export function computerName(text: string): string | undefined {
  const clean = [...plainText(text)].slice(0, MAX_COMPUTER_NAME).join("").trim();
  return clean === "" ? undefined : clean;
}

/** Where our servers saw the device, by its city, region and country as the token gave them, or that it isn't known (rule 135). */
export function placeLine(place: Place | undefined): string {
  if (place === undefined || place.country === "XX") {
    return t`Where it is isn't known.`;
  }
  if (place.country === "T1") {
    return t`It's connecting through Tor, so where it is isn't known.`;
  }
  const parts = [place.city, place.region, countryName(place.country)].filter((part): part is string => part !== undefined && part !== "");
  // a region named as its city, as Mexico City is, said once; a country named as its city too (Singapore)
  const named = parts.filter((part, at) => parts.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === at);
  const near = named.join(", ");
  return t`Our servers saw it near ${near}.`;
}

/** A country's name in the language on screen where this runtime can say it, else its code. */
export function countryName(code: string): string {
  try {
    const names = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames([i18n.locale], { type: "region" }) : undefined;
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** A failure making this device's keys: one with no secure hardware for them, which trying again can't mend, or any other. */
function keysLine(code: string): "no_secure_hardware" | "keys" {
  return deviceProblemOf(code) === "no_secure_hardware" ? "no_secure_hardware" : "keys";
}
