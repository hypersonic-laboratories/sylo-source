/**
 * What Settings › Account says about how the person signs in, kept apart from the screen so the tests can hold it to the words. The phone number
 * itself is never kept (only that, and when, it was verified), so the page can't show it and says so.
 */

import { t } from "@lingui/core/macro";
import type { AccountFacts } from "@/core/auth/account-facts";
import type { Custody } from "@/core/device/app-device";

/** What was read: still asking, the backend couldn't say, or the facts. */
export type AccountState = { readonly kind: "loading" } | { readonly kind: "unavailable" } | { readonly kind: "known"; readonly facts: AccountFacts };

export interface AccountRow {
  readonly title: string;
  /** The right-hand side, as in iOS Settings: where the row stands. */
  readonly detail: string;
  /** Under the title: the address. */
  readonly line?: string;
}

export const PHONE_NOTE = () => t`We text you a code. We keep only that your number was verified, never the number.`;

/** What an unread sign-in row says: still asking, the device is signed out at the backend's end (which is why it can't be read), or no answer. */
function unread(state: Exclude<AccountState, { kind: "known" }>, signedOut: boolean): string {
  // "Couldn't check" is the backend not answering while this device is not signed out (that has its own word)
  return state.kind === "loading" ? t`Checking…` : signedOut ? t`Signed out` : t`Couldn't check`;
}

/** Where a long address may break, after the @ rather than in the middle of a word (a zero-width space, which the page's width otherwise never offers). */
function breakable(email: string): string {
  return email.replace("@", "@\u200B");
}

/** The sign-in address, which only a dev sign-in lacks, and that it is verified: it is the address a code was sent to and read back from. */
export function emailRow(state: AccountState, signedOut = false): AccountRow {
  if (state.kind !== "known") {
    return { title: t`Email`, detail: unread(state, signedOut) };
  }
  const { email } = state.facts;
  return email === null ? { title: t`Email`, detail: t`Not added` } : { title: t`Email`, detail: t`Verified`, line: breakable(email) };
}

/** The phone number's row: whether and when it was verified. `day` words a time as "Oct 3". */
export function phoneRow(state: AccountState, day: (at: number) => string, signedOut = false): AccountRow {
  if (state.kind !== "known") {
    return { title: t`Phone number`, detail: unread(state, signedOut) };
  }
  const at = state.facts.phoneVerified;
  const verifiedOn = at === null ? "" : day(at);
  return { title: t`Phone number`, detail: at === null ? t`Not verified` : t`Verified ${verifiedOn}` };
}

/** The family a device says it is ("iPhone", "phone", "browser"), as a word in the current language: `deviceFamily` (keys/mock) holds the English the code compares against. */
export function familyWord(family: string): string {
  switch (family) {
    case "phone":
      return t`phone`;
    case "tablet":
      return t`tablet`;
    case "browser":
      return t`browser`;
    default:
      return family;
  }
}

/** What a device's keys sit in, as far as this device knows (core/device/custody-state): the platform's secure hardware, or software. */
export type KeysWhere = "secure" | "plain";

/** Where `custody`'s keys sit: only the platform's own levels other than software are secure hardware. */
export function keysWhereOf(custody: Custody | undefined): KeysWhere | undefined {
  if (custody === undefined) {
    return undefined;
  }
  return custody.keys.kind === "platform" && custody.keys.level !== "software" ? "secure" : "plain";
}

export interface KeyFacts {
  /** The sample-data build, whose prototype keys these rows describe (a build with a backend has real keys, which the prototype never made). */
  readonly sample: boolean;
  readonly keysMadeAt: number | null;
  readonly kitSavedAt: number | null;
  /** Where this device's real keys are; undefined before the app has opened the device. */
  readonly keysWhere: KeysWhere | undefined;
}

export interface KeyRow {
  readonly id: "device-keys" | "pod-key" | "passkey" | "kit";
  readonly detail: string;
}

/**
 * The Keys and security rows worth showing. The prototype's rows (Pod key, Passkey, Emergency Kit) are shown for the sample data, and where the
 * prototype's own flow stamped them; a real device that never ran it has nothing to say there, so they stay out rather than read "Not made yet". A real
 * device says where its keys are, once known.
 */
export function keyRows(facts: KeyFacts, day: (at: number) => string, where: string): KeyRow[] {
  const rows: KeyRow[] = [];
  const madeOn = facts.keysMadeAt === null ? "" : day(facts.keysMadeAt);
  const savedOn = facts.kitSavedAt === null ? "" : day(facts.kitSavedAt);
  if (!facts.sample && facts.keysWhere !== undefined) {
    rows.push({ id: "device-keys", detail: facts.keysWhere === "secure" ? t`In secure hardware` : t`In software` });
  }
  if (facts.sample || facts.keysMadeAt !== null) {
    rows.push({ id: "pod-key", detail: facts.keysMadeAt === null ? t`Not made yet` : t`Made ${madeOn}` });
    rows.push({ id: "passkey", detail: facts.keysMadeAt === null ? t`Not made yet` : where });
  }
  if (facts.sample || facts.kitSavedAt !== null) {
    rows.push({ id: "kit", detail: facts.kitSavedAt === null ? t`Not saved yet` : t`Saved ${savedOn}` });
  }
  return rows;
}
