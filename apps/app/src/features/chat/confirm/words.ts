/**
 * A confirm card as the designed card shows it (client protocol, rules 228 to 231): at Conservative your Sylo asks before each change to
 * what it keeps and before it starts work, and the person answers Allow or Not now. This file writes every word on the card, as an `Ask`
 * the approval card draws (../approval/ActionApprovalCard), from what the card carries and nothing else: the action's catalogue name and
 * its flags, or a routine's id. Your Sylo sends no words of its own for it (rule 228); the flags the model wrote are shown as data, each
 * under its name, with any character that could turn the text around taken out.
 *
 *   const ask = confirmAsk({ card, changed, answered, past, name, now, onAllow, onNotNow, where });
 *   confirmWhere(card, here, titleOf)    // which chat or task it is from, when not the chat on screen
 *
 * WHAT IT MAY SAY: what your Sylo wants to do, in plain words, and every flag it would do it with that changes what is done (a flag that only
 * weighs a fact, or a switch left off, is not shown); that nothing is done until a yes, and
 * that a card left unanswered does nothing. WHAT IT MAY NOT: that Allow approves a send or a payment, or signs anything (a confirm is a yes
 * for this one action, never an approval: rule 231); that the person can't still say no.
 *
 * A settled card shows how it ended (rule 229), in place: allowed, not done, out of time, or withdrawn. An answer this device gave after
 * the card had already ended shows the card as it ended, and says the answer came too late.
 */

import { t } from "@lingui/core/macro";
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import { i18n } from "@/i18n";
import { type Ask, type AskGlyph, type AskRow, askLabel } from "../approval/ask";
import type { ReceiptSpec } from "../cards/CardShell";

/** What a confirm card can become: on its way (this device's answer sent), or how it ended. */
export type ConfirmOutcome = "allowing" | "declining" | "confirmed" | "declined" | "expired" | "closed" | "late";

/** How the card stands on this device. */
export interface ConfirmInput {
  readonly card: ConfirmCardFrame;
  /** It came again changed while open (rule 228): no yes goes under it, only Not now. */
  readonly changed: boolean;
  /** This device's answer, once given: true for Allow. */
  readonly answered?: boolean;
  /** Its time has passed on this device's clock: Allow is off, Not now still answers. */
  readonly past: boolean;
  readonly name: string;
  readonly now: number;
  readonly onAllow: () => void;
  readonly onNotNow: () => void;
  /** Which chat or task it is from, when not the chat on screen (`confirmWhere`): the card's first rows. */
  readonly where?: readonly AskRow[];
}

/** One action's words: what your Sylo wants to do, as the card's title, as the Allow button's label and as the receipt once allowed, its glyph, and the flag shown whole under the rows. */
type ActionWords = {
  readonly title: (name: string) => string;
  readonly act: (name: string) => string;
  readonly allowed: (name: string) => string;
  readonly glyph: AskGlyph;
  readonly detail?: string;
};

/** The write-class actions the command line asks first about at Conservative (rules 72 and 74), in plain words. Words are read when a card draws, never at import. */
const actions = (): Readonly<Record<string, ActionWords>> => ({
  "note add": {
    title: (name) => t`${name} wants to save a fact`,
    act: (name) => t`Allow ${name} to save a fact`,
    allowed: (name) => t`Allowed. ${name} can save a fact.`,
    glyph: "other",
    detail: t`text`,
  },
  "note edit": {
    title: (name) => t`${name} wants to change a fact`,
    act: (name) => t`Allow ${name} to change a fact`,
    allowed: (name) => t`Allowed. ${name} can change a fact.`,
    glyph: "other",
    detail: t`text`,
  },
  "note remove": {
    title: (name) => t`${name} wants to forget a fact`,
    act: (name) => t`Allow ${name} to forget a fact`,
    allowed: (name) => t`Allowed. ${name} can forget a fact.`,
    glyph: "delete",
  },
  "page write": {
    title: (name) => t`${name} wants to write on a page`,
    act: (name) => t`Allow ${name} to write on a page`,
    allowed: (name) => t`Allowed. ${name} can write on a page.`,
    glyph: "other",
    detail: t`text`,
  },
  "page correct": {
    title: (name) => t`${name} wants to correct a page`,
    act: (name) => t`Allow ${name} to correct a page`,
    allowed: (name) => t`Allowed. ${name} can correct a page.`,
    glyph: "other",
    detail: t`text`,
  },
  "page forget": {
    title: (name) => t`${name} wants to forget a page`,
    act: (name) => t`Allow ${name} to forget a page`,
    allowed: (name) => t`Allowed. ${name} can forget a page.`,
    glyph: "delete",
  },
  "task start": {
    title: (name) => t`${name} wants to start a task`,
    act: (name) => t`Allow ${name} to start a task`,
    allowed: (name) => t`Allowed. ${name} can start a task.`,
    glyph: "other",
    detail: t`brief`,
  },
  "task steer": {
    title: (name) => t`${name} wants to pass something on to a task`,
    act: (name) => t`Allow ${name} to pass something on to a task`,
    allowed: (name) => t`Allowed. ${name} can pass something on to a task.`,
    glyph: "other",
    detail: t`text`,
  },
  "task cancel": {
    title: (name) => t`${name} wants to stop a task`,
    act: (name) => t`Allow ${name} to stop a task`,
    allowed: (name) => t`Allowed. ${name} can stop a task.`,
    glyph: "delete",
  },
  "schedule cancel": {
    title: (name) => t`${name} wants to cancel a routine`,
    act: (name) => t`Allow ${name} to cancel a routine`,
    allowed: (name) => t`Allowed. ${name} can cancel a routine.`,
    glyph: "delete",
  },
  "schedule pause": {
    title: (name) => t`${name} wants to pause a routine`,
    act: (name) => t`Allow ${name} to pause a routine`,
    allowed: (name) => t`Allowed. ${name} can pause a routine.`,
    glyph: "calendar",
  },
  "schedule resume": {
    title: (name) => t`${name} wants to resume a routine`,
    act: (name) => t`Allow ${name} to resume a routine`,
    allowed: (name) => t`Allowed. ${name} can resume a routine.`,
    glyph: "calendar",
  },
  "mail draft": {
    title: (name) => t`${name} wants to save an email draft`,
    act: (name) => t`Allow ${name} to save an email draft`,
    allowed: (name) => t`Allowed. ${name} can save an email draft.`,
    glyph: "other",
    detail: t`body`,
  },
  "chat act": {
    title: (name) => t`${name} wants to act on your reaction`,
    act: (name) => t`Allow ${name} to act on your reaction`,
    allowed: (name) => t`Allowed. ${name} can act on your reaction.`,
    glyph: "other",
  },
  "remind add": {
    title: (name) => t`${name} wants to set a reminder`,
    act: (name) => t`Allow ${name} to set a reminder`,
    allowed: (name) => t`Allowed. ${name} can set a reminder.`,
    glyph: "calendar",
    detail: t`text`,
  },
  "remind change": {
    title: (name) => t`${name} wants to change a reminder`,
    act: (name) => t`Allow ${name} to change a reminder`,
    allowed: (name) => t`Allowed. ${name} can change a reminder.`,
    glyph: "calendar",
    detail: t`text`,
  },
  "remind cancel": {
    title: (name) => t`${name} wants to cancel a reminder`,
    act: (name) => t`Allow ${name} to cancel a reminder`,
    allowed: (name) => t`Allowed. ${name} can cancel a reminder.`,
    glyph: "delete",
  },
  "todo add": {
    title: (name) => t`${name} wants to add to your to-do list`,
    act: (name) => t`Allow ${name} to add to your to-do list`,
    allowed: (name) => t`Allowed. ${name} can add to your to-do list.`,
    glyph: "other",
    detail: t`title`,
  },
  "details add": {
    title: (name) => t`${name} wants to save a detail`,
    act: (name) => t`Allow ${name} to save a detail`,
    allowed: (name) => t`Allowed. ${name} can save a detail.`,
    glyph: "other",
    detail: t`value`,
  },
  "details remove": {
    title: (name) => t`${name} wants to remove a detail`,
    act: (name) => t`Allow ${name} to remove a detail`,
    allowed: (name) => t`Allowed. ${name} can remove a detail.`,
    glyph: "delete",
  },
});

/** A flag's name as a row's label: the known ones in words, any other as it is named, its first letter raised. */
const labels = (): Readonly<Record<string, string>> => ({
  id: t`Which`,
  text: t`Words`,
  topic: t`Topic`,
  "no-topic": t`No topic`,
  about: t`About`,
  "no-about": t`No subjects`,
  page: t`Page`,
  section: t`Section`,
  fact: t`Fact`,
  link: t`Link`,
  title: t`Title`,
  brief: t`Brief`,
  to: t`To`,
  cc: t`Cc`,
  subject: t`Subject`,
  body: t`Message`,
  reply: t`In reply to`,
  account: t`Account`,
});

/**
 * Flags that mean nothing to the person: a version check the model copies from a read. A switch the model set to No says nothing either: it is
 * what leaving the flag out does. How much a fact weighs shows only when it is low, because a low one can be archived as faded later; medium and
 * high only keep it longer, which is what leaving the flag out does too.
 */
const UNSHOWN: ReadonlySet<string> = new Set(["check"]);

/** A fact marked low: what that lets happen to it. */
const lowImportance = (): AskRow => ({ label: t`Importance`, value: t`Low: may fade if it doesn’t come up again` });

/** What a switch the model turned on does for `note add`, in the person's words: the row's name and what it says. A flag of another command is shown as it is. */
const switches = (): Readonly<Record<string, Readonly<Record<string, AskRow>>>> => ({
  "note add": {
    sensitive: { label: t`Sensitive`, value: t`Hidden on your screens until you show it` },
    short: { label: t`Short-lived`, value: t`Archived after about three weeks` },
  },
});

/**
 * Text written by the model, made safe to draw: the characters that turn text around or hide it (bidirectional overrides and isolates,
 * the marks, zero-width joiners and the like) taken out, so what is shown is what it says.
 */
export function plain(text: string): string {
  return text.replace(/[؜​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "");
}

/** A flag's value as text: words as they are, a number, Yes for a switch, a list joined. */
function valueText(value: unknown): string {
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  if (typeof value === "boolean") return value ? t`Yes` : t`No`;
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return plain(value);
  return "";
}

/** The first of a flag's values: a flag the command takes once may still arrive as a list of one. */
function firstText(value: unknown): string {
  return valueText(Array.isArray(value) ? value[0] : value);
}

const WALL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The zone's city in words: "Europe/Lisbon" is "Lisbon", "America/New_York" is "New York". */
function cityOf(zone: string): string {
  return plain(zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " "));
}

/**
 * When a reminder fires, as the person says it. `at` is the wall time on the clock of `zone`, as the reminder takes it; one that is not a wall
 * time is shown as it is, so the card never says a time the command does not hold.
 * - With a `zone`: "Tomorrow, 9:00 AM", or "Thursday, Oct 29, 9:00 AM" any later day, the day counted on that zone's clock, and the zone's city
 *   whenever it is not this device's, or when this device cannot read the zone (then it names the zone and no relative day).
 * - Without one the command uses the zone your Sylo holds for the person, which this device does not know and which may not be its own (a trip,
 *   another device): the day is named in full, never as today or tomorrow, and the card says the time is in that zone.
 */
export function reminderWhen(at: string, zone: string | undefined, now: number): string {
  const wall = WALL.exec(at);
  if (wall === null) return plain(at);
  const [year, month, day, hour, minute] = wall.slice(1).map(Number) as [number, number, number, number, number];
  const moment = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const time = i18n.date(moment, { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  const date = i18n.date(moment, { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" });
  if (zone === undefined) return t`${date}, ${time} (your time zone)`;
  const own = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  let today: string | undefined;
  try {
    today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    today = undefined;
  }
  const city = cityOf(zone);
  if (today === undefined) return t`${date}, ${time} (${city} time)`;
  const ahead = Math.round((Date.UTC(year, month - 1, day) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const dayWords = ahead === 0 ? t`Today` : ahead === 1 ? t`Tomorrow` : date;
  return zone === own ? t`${dayWords}, ${time}` : t`${dayWords}, ${time} (${city} time)`;
}

const repeats = (): Readonly<Record<string, string>> => ({ daily: t`Every day`, weekdays: t`Every weekday`, weekly: t`Every week` });

/** A routine's id in words: "morningBriefOnWeekdays" reads "Morning brief on weekdays". */
export function routineWords(id: string): string {
  const spaced = plain(id)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** What your Sylo wants to do, after its name: "save a fact", or the action by its name for one this app doesn't know. */
export function confirmWhat(card: ConfirmCardFrame): ActionWords {
  if (card.what === "routine") {
    return {
      title: (name) => t`${name} wants to run a routine`,
      act: (name) => t`Allow ${name} to run a routine`,
      allowed: (name) => t`Allowed. ${name} can run a routine.`,
      glyph: "calendar",
    };
  }
  const known = actions()[card.command ?? ""];
  if (known !== undefined) return known;
  const command = plain(card.command ?? "");
  return {
    title: (name) => t`${name} wants to run sylo ${command}`,
    act: (name) => t`Allow ${name} to run sylo ${command}`,
    allowed: (name) => t`Allowed. ${name} can run sylo ${command}.`,
    glyph: "other",
  };
}

/** Every flag but the one shown whole, as rows, in the order the card carries them. */
export function confirmRows(card: ConfirmCardFrame, detail: string | undefined, now = Date.now()): AskRow[] {
  if (card.what === "routine") return [{ label: t`Routine`, value: routineWords(card.routine ?? "") }];
  const rows: AskRow[] = [];
  const flags = card.flags ?? {};
  for (const [flag, value] of Object.entries(flags)) {
    if (flag === detail || UNSHOWN.has(flag) || value === false) continue;
    if (flag === "importance") {
      if ((Array.isArray(value) ? value : [value]).some((one) => one === "low")) rows.push(lowImportance());
      continue;
    }
    // a reminder's time and zone are one row, its repeat another: the clock the command holds, said as a day and a time
    if (card.command === "remind add" && flag === "zone") continue;
    if (card.command === "remind add" && flag === "at") {
      rows.push({ label: t`When`, value: reminderWhen(firstText(value), flags.zone === undefined ? undefined : firstText(flags.zone), now) });
      continue;
    }
    if (card.command === "remind add" && flag === "repeat") {
      rows.push({ label: t`Repeats`, value: repeats()[firstText(value)] ?? valueText(value) });
      continue;
    }
    const switched = value === true ? switches()[card.command ?? ""]?.[flag] : undefined;
    if (switched !== undefined) {
      rows.push(switched);
      continue;
    }
    const text = flag === "about" ? aboutWords(value) : valueText(value);
    if (text === "") continue;
    const label = labels()[flag] ?? plain(flag).charAt(0).toUpperCase() + plain(flag).slice(1).replace(/-/g, " ");
    rows.push({ label, value: flag === "id" && card.command?.startsWith("note ") ? `#${text}` : text });
  }
  return rows;
}

/** A note's subjects, each written kind:Name, as the names alone: "person:Ana, place:Lisbon" is "Ana, Lisbon". */
function aboutWords(value: unknown): string {
  const each = Array.isArray(value) ? value : [value];
  return each
    .map((one) => valueText(one))
    .map((one) => one.slice(one.indexOf(":") + 1).trim())
    .filter((one) => one !== "")
    .join(", ");
}

/**
 * Where a card comes from, as rows, when it isn't plainly the chat on screen: every open card shows on every chat (it waits 3 minutes at
 * most and must stay in reach), so one asked in another chat names it, and one a background task asked says so. `here` is the side chat
 * on screen (null: the main chat); `titleOf` a side chat's title, as this device lists it. A routine's card already names its routine.
 */
export function confirmWhere(card: ConfirmCardFrame, here: string | null, titleOf: (thread: string) => string | undefined): AskRow[] {
  if (card.what === "routine") return [];
  const rows: AskRow[] = [];
  const thread = card.thread ?? null;
  if (thread !== here) rows.push({ label: t`Chat`, value: thread === null ? t`Main chat` : (titleOf(thread) ?? t`Another chat`) });
  if (card.runId !== undefined) rows.push({ label: t`From`, value: t`A task` });
  return rows;
}

/** A moment as the card says it: the time today, the day too on any other. */
export function whenWords(at: number, now: number): string {
  const moment = new Date(at);
  const time = i18n.date(moment, { hour: "numeric", minute: "2-digit" });
  const sameDay = moment.toDateString() === new Date(now).toDateString();
  if (sameDay) return time;
  const day = i18n.date(moment, { month: "short", day: "numeric" });
  return t`${day}, ${time}`;
}

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What each outcome reads as, once the card has one. */
export function confirmReceipts(name: string, what: ActionWords): Record<ConfirmOutcome, ReceiptSpec> {
  const Name = capital(name);
  return {
    allowing: { mark: "working", text: t`Telling ${name} yes…` },
    declining: { mark: "working", text: t`Telling ${name} not now…` },
    confirmed: { mark: "done", text: what.allowed(Name) },
    declined: { mark: "neutral", text: t`Not now. Nothing was done.` },
    expired: { mark: "neutral", text: t`Out of time. Nothing was done.` },
    closed: { mark: "neutral", text: t`${Name} stopped asking. Nothing was done.` },
    late: { mark: "neutral", text: t`Your answer came too late. Nothing was done.` },
  };
}

/** Which receipt the card shows, or null while it waits for an answer. */
export function confirmOutcome(card: ConfirmCardFrame, answered: boolean | undefined): ConfirmOutcome | null {
  switch (card.state) {
    case "open":
      return answered === undefined ? null : answered ? "allowing" : "declining";
    case "confirmed":
      return "confirmed";
    case "declined":
      return "declined";
    // answered here, and ended without that answer: it came too late (rule 229)
    case "expired":
    case "closed":
      return answered === true ? "late" : card.state;
  }
}

export function confirmAsk(input: ConfirmInput): Ask {
  const { card, name } = input;
  const what = confirmWhat(card);
  const title = what.title(capital(name));
  const detailValue = what.detail === undefined ? undefined : card.flags?.[what.detail];
  const detail = detailValue === undefined ? undefined : valueText(detailValue) || undefined;
  const rows = [...(input.where ?? []), ...confirmRows(card, detail === undefined ? undefined : what.detail, input.now)];
  const outcome = confirmOutcome(card, input.answered);
  const keeps = t`Nothing is done.`;
  const waitsUntil = whenWords(card.expires, input.now);
  const Name = capital(name);
  const until = card.state === "open" ? t`${Name} waits until ${waitsUntil}. Unanswered, nothing is done.` : undefined;
  const receipts = confirmReceipts(name, what);
  if (input.changed) {
    const problem = t`This changed while it waited, so only Not now is left.`;
    return {
      id: card.cardId,
      title,
      glyph: what.glyph,
      // what it asked is no longer shown (it changed); where it is from still is
      rows: [...(input.where ?? [])],
      until,
      problem,
      notNow: { keeps, onDecline: input.onNotNow },
      outcome,
      receipts,
      label: askLabel({ title, rows: [...(input.where ?? [])], until, problem }),
    };
  }
  const problem = input.past && card.state === "open" ? t`Its time has passed.` : undefined;
  return {
    id: card.cardId,
    title,
    glyph: what.glyph,
    rows,
    ...(detail === undefined ? {} : { detail }),
    until,
    ...(problem === undefined ? {} : { problem }),
    answers: {
      commit: t`Allow`,
      hold: false,
      act: what.act(name),
      // a yes for this one action: not an approval, and it signs nothing (rule 231)
      commitHint: t`A yes for this once. Sending or paying still asks for your approval.`,
      keeps,
      yesOff: input.past,
      onApprove: input.onAllow,
      onDecline: input.onNotNow,
    },
    outcome,
    receipts,
    label: askLabel({ title, rows, detail, until, problem }),
  };
}
