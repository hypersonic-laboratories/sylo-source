/**
 * What the Locked folder says and checks before anything is sent (spec 2.3.3 and 2.3.6): its words, the password's rules and what a try's answer comes to
 * in plain words. No key and no content is here; the keyed work is the crypto core's.
 */
import { plural, t } from "@lingui/core/macro";
import type { LockPwResultFrame } from "@sylo/protocol/client/drive-locked-pw";
import type { LockWhy } from "@/core/device/app-device";

/** The one line of the offer, in the device's own word for its check (`checkName()`: Face ID on an iPhone, the fingerprint or screen lock on Android). */
export const setupLine = (check: string): string => t`Only you can open it, with ${check}. Your Sylo can’t see inside.`;
export const passwordSetupLine = (check: string): string =>
  t`Use a password you don’t use anywhere else. If you forget it, you can still open Locked with ${check} on your phone.`;

/** Locked closes after this long with no touch (spec 2.3.3, step 7). */
export const LOCK_IDLE_MS = 5 * 60_000;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

export const lockWords = {
  get name() {
    return t`Locked folder`;
  },
  /** The small line under a folder's title inside Locked: the name of the place. */
  get lockedBadge() {
    return t({ message: "Locked", context: "the lock beside a folder title in Locked" });
  },
  get setupTitle() {
    return t`Set up Locked folder`;
  },
  get moveOut() {
    return t`This takes it out of Locked.`;
  },
  get phone() {
    return t`Do this from the app on your phone or computer.`;
  },
  get webWrite() {
    return t`To add or move files in Locked, use your phone, your computer, or a browser with your passkey.`;
  },
  get passkeyCannotChange() {
    return t`Do this from the app on your phone or computer. A browser can’t set, change or remove the password.`;
  },
  get empty() {
    return t`Nothing in Locked yet. Move things in, or upload them here.`;
  },
  get emptyReadOnly() {
    return t`Nothing in Locked yet.`;
  },
  get readOnlyHere() {
    return t`Locked is read-only on this phone. To add or change things, use a phone or computer that has a screen lock.`;
  },
};

/** Why this phone has no check for Locked, in the person's words, with the one path left (spec 2.3.9): its password where one is set. */
export function whyWords(why: LockWhy, hasPassword: boolean): string {
  switch (why) {
    case "no_lock":
      return t`Locked needs a screen lock on this phone. Add one in Settings, then come back.`;
    case "asks_nobody":
    case "invalidated":
      return t`This phone joined before it had a screen lock, so Locked can’t use it. Sign this phone in again to use Locked here.`;
    case "no_hardware":
      return hasPassword
        ? t`This phone can’t keep Locked’s keys in secure hardware. Open Locked here with its password.`
        : t`This phone can’t keep Locked’s keys in secure hardware. Set up Locked on your phone or computer.`;
    case "keys_moving":
      return t`This phone’s keys are still being set up. Try again in a minute.`;
  }
}

const WHYS: readonly string[] = ["no_lock", "asks_nobody", "invalidated", "no_hardware", "keys_moving"] satisfies readonly LockWhy[];

/**
 * What a write's failed signature says, or undefined for nothing (the person dismissed the check). Each reason has its own words; none is folded into "Locked stayed closed.", which
 * is only for an open that did not open. A core's or the edge's code says the plain default.
 */
export function signedWords(reason: string, input: { readonly check: string; readonly hasPassword: boolean }): string | undefined {
  if (reason === "cancelled") return undefined;
  if (WHYS.includes(reason)) return whyWords(reason as LockWhy, input.hasPassword);
  switch (reason) {
    case "failed": {
      const capitalised = `${input.check.charAt(0).toUpperCase()}${input.check.slice(1)}`;
      return t`${capitalised} didn’t go through. Try again.`;
    }
    case "unavailable":
      return t`Couldn’t ask for ${input.check}. Try again.`;
    case "closed":
      return t`Locked stayed closed.`;
    default:
      return t`Couldn’t do that. Try again.`;
  }
}

/** What an empty Locked says: a view that cannot write (a browser opened by the password, or with no passkey) has already said where to add files, and does not offer to. */
export const emptyWords = (canWrite: boolean): string => (canWrite ? lockWords.empty : lockWords.emptyReadOnly);

/** The 12-or-longer passwords people pick most: a UX guard in front of the Worker's limits, not the threat model (the 12-character minimum is). */
const COMMON = new Set([
  "123456789012",
  "1234567890123",
  "12345678901234",
  "123456789abc",
  "abcdefghijkl",
  "qwertyuiop12",
  "qwertyuiopas",
  "qwertyuiopasdf",
  "asdfghjkl123",
  "asdfghjklqwe",
  "zxcvbnm12345",
  "password1234",
  "password12345",
  "password123456",
  "passw0rd1234",
  "p@ssw0rd1234",
  "letmein12345",
  "iloveyou1234",
  "iloveyou12345",
  "welcome12345",
  "welcome123456",
  "administrator",
  "changeme1234",
  "changemenow",
  "1q2w3e4r5t6y",
  "1qaz2wsx3edc",
  "1qaz2wsx3edc4rfv",
  "qazwsxedcrfv",
  "trustno1trustno1",
  "monkey123456",
  "dragon123456",
  "football1234",
  "baseball1234",
  "superman1234",
  "princess1234",
  "sunshine1234",
  "internet1234",
  "computer1234",
  "starwars1234",
  "whatever1234",
  "mypassword123",
  "mypassword1234",
  "thisismypassword",
  "correcthorsebatterystaple",
  "aaaaaaaaaaaa",
  "000000000000",
  "111111111111",
]);

/** Why a password can't be used, in the person's words, or null when it can. Checked after NFC, as the core hashes it. */
export function passwordProblem(password: string): string | null {
  const text = password.normalize("NFC");
  const length = [...text].length;
  if (length < PASSWORD_MIN) return t`Use at least ${PASSWORD_MIN} characters.`;
  if (length > PASSWORD_MAX) return t`Use at most ${PASSWORD_MAX} characters.`;
  // Any Cc character (U+0000 to U+001F, U+007F to U+009F), so a password cannot end in characters a shorter guess could stand for.
  if (/\p{Cc}/u.test(text)) return t`Use letters, numbers and symbols only, with no control characters.`;
  const folded = text.toLowerCase();
  if (COMMON.has(folded) || new Set(folded).size <= 2) return t`That’s a very common password. Pick one only you would think of.`;
  return null;
}

/** A wait, said the way a person would: "1 minute", "45 seconds", "1 hour". */
export function waitWords(seconds: number): string {
  if (seconds >= 3600) return plural(Math.ceil(seconds / 3600), { one: "# hour", other: "# hours" });
  if (seconds >= 60) return plural(Math.ceil(seconds / 60), { one: "# minute", other: "# minutes" });
  return plural(Math.max(1, seconds), { one: "# second", other: "# seconds" });
}

/** What a password try came to. */
export type PasswordTry =
  | { kind: "ok" }
  | { kind: "wrong"; left: number }
  | { kind: "wait"; seconds: number }
  | { kind: "off" }
  | { kind: "not_set" }
  | { kind: "failed" };

/** `lock_pw_result` for a try, as the sheet reads it. An answer that is not one of these is a failure to try again, never an open Locked. */
export function triedAs(result: Pick<LockPwResultFrame, "outcome" | "left" | "seconds">): PasswordTry {
  switch (result.outcome) {
    case "ok":
      return { kind: "ok" };
    case "wrong":
      return { kind: "wrong", left: result.left ?? 0 };
    case "wait":
      return { kind: "wait", seconds: result.seconds ?? 60 };
    case "off":
      return { kind: "off" };
    case "not_set":
      return { kind: "not_set" };
    default:
      return { kind: "failed" };
  }
}

export function passwordWords(tried: Exclude<PasswordTry, { kind: "ok" }>): string {
  switch (tried.kind) {
    case "wrong":
      return tried.left > 0
        ? t`That’s not it. ${plural(tried.left, { one: "# try", other: "# tries" })} left before the password turns off.`
        : t`That’s not it.`;
    case "wait":
      return t`Too many tries. Wait ${waitWords(tried.seconds)} and try again.`;
    case "off":
      return t`The password is turned off after too many wrong tries. Open Locked on your phone to turn it back on.`;
    case "not_set":
      return t`Locked has no password. Open it on your phone, with Face ID or your passcode.`;
    default:
      return t`Couldn’t check it. Try again.`;
  }
}
