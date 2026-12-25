/**
 * What the People pages draw, from what the People object gives (core/people/people.ts), kept apart from the screens so a test can hold every
 * state: the first read, a problem, and the list with its parts. Pure: no React, no words but the ones passed through.
 */
import type { ContactKeys, MyCard, OpenInvite, PeopleContact, PeopleView, SafetyCode } from "@/core/people/people";
import type { Notice } from "@/core/people/removal";

/** Why the page has no list: no answer came, or this device can't read one just now. */
export type PeopleProblem = "offline" | "unavailable";

export type PeoplePage =
  | { readonly kind: "loading" }
  | { readonly kind: "problem"; readonly problem: PeopleProblem }
  | {
      readonly kind: "ready";
      /** Where this device is: a phone makes invites; the desktop app changes contacts; a web device only reads. */
      readonly place: "phone" | "desktop" | "web";
      readonly myCard: MyCard | undefined;
      /** Contacts who joined through the person's invite and whom they haven't answered yet (Not them / OK), on a phone. */
      readonly review: readonly PeopleContact[];
      readonly contacts: readonly PeopleContact[];
      readonly invites: readonly OpenInvite[];
      readonly stopping: boolean;
      readonly notices: readonly Notice[];
      /** A link waits for the person's Sylo, which is connected but too old to finish it: "Update Sylo on … first." */
      readonly syloTooOld?: boolean;
      /** Nobody linked and no invite open. */
      readonly empty: boolean;
    };

/** A problem code as the page reads it. */
export function problemOf(code: string): PeopleProblem {
  return code === "network" ? "offline" : "unavailable";
}

/** Whether `contact` is one the person may still answer "Not them" for, and hasn't answered (rule 52): the inviter's side, on a phone. */
export function inReview(contact: PeopleContact, canLink: boolean, now: number): boolean {
  return canLink && contact.notThemUntil !== undefined && now <= contact.notThemUntil && !contact.asked.accepted;
}

/** The page for a read of the People object (`undefined` while the first read is out). */
export function peoplePage(view: PeopleView | undefined, now: number): PeoplePage {
  if (view === undefined) {
    return { kind: "loading" };
  }
  if (view.state === "problem") {
    return { kind: "problem", problem: problemOf(view.code) };
  }
  const review = view.contacts.filter((each) => inReview(each, view.canLink, now));
  const contacts = view.contacts.filter((each) => !inReview(each, view.canLink, now));
  return {
    kind: "ready",
    place: view.place,
    myCard: view.myCard,
    review,
    contacts,
    invites: view.invites,
    stopping: view.stopping,
    notices: view.notices,
    syloTooOld: view.syloTooOld === true,
    empty: view.contacts.length === 0 && view.invites.length === 0,
  };
}

/** What a contact's page says of their keys (the Sylo's contacts list, rule 35): nothing while they're fine or being signed again. */
export function keysNotice(keys: ContactKeys | undefined): "moved" | "changed" | undefined {
  return keys === "moved" || keys === "changed" ? keys : undefined;
}

/** What the safety code row opens to: the digits, or why there are none. */
export type CodeShown = { readonly text: string } | { readonly why: "loading" | "moved" | "changed" | "not_ready" | "none" };

/**
 * The safety code's digits come from the safety code's read alone; why there are none, from the contact's keys first. A pin this device
 * can't check yet (`no_pin`) while the contact is fine is the person's own pin gone stale after they locked a device out, which the pin
 * keeper signs again: "not ready yet", nothing alarming. A device that holds no pins (a web device) shows none.
 */
export function codeShown(code: SafetyCode | undefined, keys: ContactKeys | undefined): CodeShown {
  if (keys === "changed") {
    return { why: "changed" };
  }
  if (code === undefined) {
    return { why: "loading" };
  }
  if (code.ok) {
    return { text: code.text };
  }
  if (keys === "moved") {
    return { why: "moved" };
  }
  return code.code === "use_phone" || code.code === "read_only" ? { why: "none" } : { why: "not_ready" };
}

/** The contact of `id` in a read, or `gone` once the list no longer holds it (removed, blocked, or the link went away: rule 60). */
export function contactOf(view: PeopleView | undefined, id: string): PeopleContact | "gone" | "loading" | { readonly problem: PeopleProblem } {
  if (view === undefined) {
    return "loading";
  }
  if (view.state === "problem") {
    return { problem: problemOf(view.code) };
  }
  return view.contacts.find((each) => each.id === id) ?? "gone";
}

/** A card birthday (`MM-DD` or `YYYY-MM-DD`, rule 55) from a personal-info birthday (`YYYY-MM-DD` or `--MM-DD`), or none. */
export function cardBirthday(detail: string | undefined): string | undefined {
  if (detail === undefined) {
    return undefined;
  }
  const match = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/u.exec(detail);
  if (match === null) {
    return undefined;
  }
  return match[1] === undefined ? `${match[2]}-${match[3]}` : `${match[1]}-${match[2]}-${match[3]}`;
}

/** A card birthday written as personal info writes one, for the words that show it (`--MM-DD` when there's no year). */
export function detailBirthday(card: string): string {
  return card.length === 5 ? `--${card}` : card;
}
