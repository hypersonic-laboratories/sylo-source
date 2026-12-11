/** The record's side of Use (client protocol, rule 840), as plain functions so the rules can be tested without a screen. */
import type { Soul } from "@sylo/protocol/client/apps";
import { appsSetFrameSchema } from "@sylo/protocol/client/frames";

import type { SoulEntry } from "./catalogue";
import { sha256Hex } from "./hash";

/** What the personality is now: its text, whether it is the person's own, and the soul in use if the record names one. */
export interface Personality {
  readonly text: string;
  readonly edited: boolean;
  readonly soul: Soul | undefined;
}

/**
 * The soul to record for Using `entry`: its id, its body's hash and, as `before`, the text it replaces. Going from one soul to another keeps the first
 * `before`, which is the person's own text; the soul being left is not. A person on the default has no `before`.
 */
export function soulFor(entry: SoulEntry, now: Personality): Soul {
  // The text still is the soul's body: what it replaced is kept. If the person has changed it since, their text is the one to keep.
  const before = now.soul !== undefined && isSoulText(now.soul, now.text) ? now.soul.before : now.edited ? now.text : undefined;
  return { entry: entry.id, hash: entry.hash, ...(before === undefined ? {} : { before }) };
}

/** Whether `text` is exactly the body the recorded soul names: the body's hash is its name (hub spec, rule 3), so no catalogue entry is needed to know. */
export function isSoulText(soul: Soul, text: string): boolean {
  return sha256Hex(new TextEncoder().encode(text)) === soul.hash;
}

/** What Going back puts in the personality: the text the soul replaced, or null for the default. */
export function textAfterGoingBack(soul: Soul): string | null {
  return soul.before ?? null;
}

/**
 * Whether the soul in the record is no longer the personality: the person edited the text, so the record is told and their text stays (rule 840). A text that is
 * some soul's body is never an edit: another device's Use arrives as two messages, the text and then the soul, and between them the two disagree.
 */
export function soulWasEdited(soul: Soul, souls: readonly SoulEntry[], text: string): boolean {
  return !isSoulText(soul, text) && !souls.some((each) => each.body === text);
}

/** What the automatic end of a soul looks at. */
export interface EditHere {
  readonly soul: Soul;
  /** The souls this device's Hub lists. */
  readonly souls: readonly SoulEntry[];
  readonly text: string;
  readonly defaultText: string;
  /** What this device itself last saved as the personality (`null`: the default), or undefined when it has saved nothing. */
  readonly savedHere: string | null | undefined;
  /** A browser holds no keys, and the record refuses its change (rule 836). */
  readonly isCompanion: boolean;
}

/**
 * Whether this device should end the soul in the record because the person just edited the personality here. Not in a browser, which would only be refused. Not
 * for a soul this device's Hub can't list, and not for a text this device didn't save: another device's Use arrives as a text and then the record, and a
 * device that took the text for an edit would clear the soul that was on its way.
 */
export function soulEndedByEditHere(here: EditHere): boolean {
  if (here.isCompanion || !here.souls.some((each) => each.id === here.soul.entry)) {
    return false;
  }
  const mine = here.savedHere === here.text || (here.savedHere === null && here.text === here.defaultText);
  return mine && soulWasEdited(here.soul, here.souls, here.text);
}

/** Whether the soul can be sent as the record's, by the frame's own schema (a `before` is a personality text): or the server would refuse it and the text would change for nothing. */
export function soulFits(soul: Soul): boolean {
  return appsSetFrameSchema.safeParse({ type: "apps_set", soul }).success;
}

export type WhyUseIsOff = "signed_out" | "browser" | "waiting" | undefined;

/**
 * Why Use and Go back are off on this device. A browser logged in through a phone (the chat's `isCompanion`) holds no keys and only a full device may change the
 * personality (rule 836), so it is told so before the tap, whatever else is still loading.
 */
export function whyUseIsOff(here: { readonly signedIn: boolean; readonly isCompanion: boolean; readonly ready: boolean }): WhyUseIsOff {
  if (!here.signedIn) {
    return "signed_out";
  }
  if (here.isCompanion) {
    return "browser";
  }
  return here.ready ? undefined : "waiting";
}
