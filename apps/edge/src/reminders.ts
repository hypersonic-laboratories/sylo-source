// The person's reminders (client protocol, rules 877 to 881; commands spec, rule 195): a line of their own words shown to them at a time, once or
// repeating. A reminder runs no model turn and no command, reads nothing and reaches nobody, so no device signs it. The person's own turn sets
// one with `sylo remind add`; at its time the alarm finds it due without keys, which is the whole point: when none are held the notification is a
// notice sealed ahead, while keys were held, and the chat message is owed to the next time keys come.
//
// Storage holds in the clear only what the alarm needs without keys, as a routine's schedule is kept (its id, next time, zone, repeat and
// schedule, the times a notice was sealed for, the time a one-time reminder fired), and the words sealed to `core`. One made from a contact's card (rule 1173)
// holds the fixed words, and beside them the id of the card's record, sealed too: what is in the clear of it is that there is one. A notice is an envelope the
// backend and the push service carry and cannot open (backend API spec, rules 108 and 109). A one-time reminder that fired stays, sealed as it was,
// for `FIRED_KEPT_MS`, so the model reads it as fired and not as never set (rule 878); the alarm deletes it after that.

import type {
  AskedAnswer,
  FiredReminderLine,
  ReminderAdded,
  ReminderBook,
  ReminderChanged,
  ReminderDraft,
  ReminderEdit,
  ReminderLine,
  ReminderSchedule,
} from "@sylo/cli/context";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { NOTICE_LINE_CHARS, NOTICE_MAX_AGE_MS, type Notice } from "@sylo/protocol/client/notice";
import {
  FIRED_KEPT_MS,
  type ListedReminder,
  listedReminderSchema,
  MAX_REMINDERS,
  REMINDER_ID,
  type ReminderRepeat,
  type RemindersFrame,
  reminderRepeats,
} from "@sylo/protocol/client/reminders";
import { REQUEST_ID, REQUEST_TITLE } from "@sylo/protocol/client/requests";
import type { Schedule } from "@sylo/protocol/keyrelease/schedule";
import { checkSchedule, DATES_GAP_DAYS, occurrences } from "@sylo/protocol/keyrelease/schedule";
import { errorName, type Log, logEvent } from "./log.ts";
import type { ReminderChangeAsk } from "./model/reminder-change-judge.ts";
import type { SealedNotice } from "./notifier.ts";
import { proactiveWords } from "./proactive-words.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";
import type { Placed } from "./todo-list.ts";

/**
 * Which check refused a write, for `command.ran`'s `why` (content-free): `owner` (not the person's own live turn), `swept` (an outside read swept it), `not_asked` (their words asked for
 * no such thing), `skill` (work held to a skill's steps), `follow_up` (the one more turn a claim earned), `limit` (as many as one turn sets),
 * `question` (the plan said the question needs no command, so the turn's commands are refused), `code` (lab: only code takes a reminder or a to-do off, from the person's own words).
 */
export type RefusalWhy = "owner" | "swept" | "not_asked" | "skill" | "follow_up" | "limit" | "question" | "code";

/**
 * The reason a command's end carries: the note kept for its work only when it is a to-do, reminder or note add or edit command that was refused or failed. A command that ran, or any other, sets no
 * reason, so a note a write left behind never reaches a later `command.ran`.
 */
export function whyOfEnd(report: { readonly action: string | undefined; readonly outcome: string }, kept: RefusalWhy | undefined): RefusalWhy | undefined {
  const failed = report.outcome === "error" || report.outcome === "refused";
  return failed && report.action !== undefined && /^(?:(?:todo|remind) |note (?:add|edit)$)/u.test(report.action) ? kept : undefined;
}

/** What a turn's book asks of the turn (`ReminderDesk.bookFor`). */
export interface ReminderTurn {
  /** Told which check refused a write, as the write is refused: the host keeps it for the log of that command (`why`). Never changes what is refused. */
  readonly refused?: (why: RefusalWhy) => void;
  /** Which of `owner`, `swept`, `skill` or `follow_up` is the reason the turn is not the person's own for a write (`owner` when absent). */
  readonly notOwner?: () => RefusalWhy;
  /**
   * Refuses every cancel of this writer, whatever words it holds and whichever turn, task or follow-up it is. Lab no longer sets it (the model cancels there); kept for a writer that must never cancel.
   * Absent: the writer cancels as before.
   */
  readonly codeRemoves?: () => boolean;
  /** Whether the work may change a reminder the person has (`model/reminder-change-judge.ts`); `"owner"` when it is not their own work. Absent: it changes none. */
  readonly changes?: (change: ReminderChangeAsk) => Promise<AskedAnswer | "owner">;
}

const REPEAT_TEXT: Readonly<Record<ReminderRepeat, string>> = Object.freeze({ daily: "every day", weekdays: "every weekday", weekly: "every week" });

/** The time as the person reads it on the clock of `zone`: `2026-10-31 15:00`. */
function clockText(at: number, zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(at))
      .map((part): [string, string] => [part.type, part.value]);
    const wall = Object.fromEntries(parts);
    return `${wall.year}-${wall.month}-${wall.day} ${wall.hour}:${wall.minute}`;
  } catch {
    return new Date(at).toISOString();
  }
}

/** A schedule as the check of who asked reads it, whole: `every day at 08:00, 10:00`, `on days 1, 15, last of the month at 09:00`. */
function scheduleText(schedule: ReminderSchedule): string {
  const times = schedule.at.map((minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`).join(", ");
  return `${daysText(schedule)} at ${times}`;
}

function daysText(schedule: ReminderSchedule): string {
  if (schedule.dates !== undefined) {
    return `on days ${schedule.dates.map((date) => (date === -1 ? "last" : String(date))).join(", ")} of every month`;
  }
  if (schedule.days === undefined || schedule.days.length === 7) {
    return "every day";
  }
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  return `on ${schedule.days.map((day) => names[day - 1] ?? "").join(", ")}`;
}

/** How a draft repeats, as the person is shown it: the word it was given, or its schedule in words. */
function repeatsText(draft: ReminderDraft, schedule: ReminderSchedule | undefined): string {
  if (schedule === undefined) {
    return "no, once";
  }
  return draft.schedule === undefined && draft.repeat !== undefined ? REPEAT_TEXT[draft.repeat] : scheduleText(schedule);
}

/** A reminder as the check of a change reads it: its words, its time and how it repeats. */
function shownLine(each: ReminderDraft): string {
  return `${each.text}; ${firesText(each)}`;
}

/** Each time a reminder fires in a week, on its own clock, by weekday from 1 (Monday) to 7 and minutes from midnight; for days of the month, its first. */
export function fireTimes(draft: ReminderDraft): readonly { readonly day: number; readonly minutes: number }[] {
  try {
    const first = scheduleOf(draft.at, draft.zone, "weekly");
    const schedule = draft.schedule ?? (draft.repeat === undefined ? first : scheduleOf(draft.at, draft.zone, draft.repeat));
    const days = schedule.days ?? (schedule.dates === undefined ? [1, 2, 3, 4, 5, 6, 7] : (first.days ?? []));
    return days.flatMap((day) => schedule.at.map((minutes) => ({ day, minutes })));
  } catch {
    return [];
  }
}

/** When a reminder fires, on its own clock: `2026-12-02 08:00 (UTC); repeats: no, once`. Two drafts that fire alike read alike. */
export function firesText(each: ReminderDraft): string {
  const schedule = each.schedule ?? (each.repeat === undefined ? undefined : scheduleOf(each.at, each.zone, each.repeat));
  return `${clockText(each.at, each.zone)} (${each.zone}); repeats: ${repeatsText(each, schedule)}`;
}

/** How many times of a repeating reminder a notice is sealed ahead for (rule 880): a fortnight of days, a quarter of weeks. */
export const NOTICES_AHEAD = 14;
const RECORD_KIND = "reminder";
/** The kind the id of a contact's record is sealed under, beside the words. */
const REQUEST_KIND = "reminder-request";
// biome-ignore lint/security/noSecrets: the alphabet of an id, not a secret.
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz234567";
/** The most a reminder's text is cut to in a notice: its prefix leaves the rest of a line. */
const FALLBACK_AGENT = "Your Sylo";
const NAME_CHARS = 40;
/** How long a reminder that failed to be shown waits for its next try. */
export const RETRY_MS = 60_000;
/** How long the backend is given to take the ask for a notification: the alarm waits for it beside its other work, never past this. */
export const ASK_TIMEOUT_MS = 10_000;
const DAY_MS = 86_400_000;
/** How late a message is before it says when the reminder was due: one written at once on the alarm does not, one owed to keys that came back does. */
const LATE_MS = 5 * 60_000;

/** The id of the message a reminder owes for the time `owedAt`: fixed, so a write cut short and tried again is the same message, and the place kept for it is found. */
function messageIdOf(id: string, owedAt: number): string {
  return `reminder-${id}-${owedAt}`;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('active', 'fired')),
    zone TEXT NOT NULL,
    repeat TEXT CHECK (repeat IN ('daily', 'weekdays', 'weekly')),
    schedule TEXT,
    next INTEGER,
    owed_at INTEGER,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    fired_at INTEGER,
    request BLOB
  );
  CREATE TABLE IF NOT EXISTS reminder_notices (
    id TEXT NOT NULL,
    fire_at INTEGER NOT NULL,
    nid TEXT NOT NULL,
    envelope TEXT NOT NULL,
    era TEXT NOT NULL,
    PRIMARY KEY (id, fire_at)
  );
  CREATE TABLE IF NOT EXISTS reminder_turns (
    turn TEXT PRIMARY KEY,
    n INTEGER NOT NULL,
    at INTEGER NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const REMINDER_TABLES = ["reminders", "reminder_notices", "reminder_turns"] as const;

export interface ReminderHost {
  readonly storage: DurableObjectStorage;
  readonly keys: Sealer;
  readonly log?: Log;
  now(): number;
  /** Whether the object holds the person's keys now, so it can write in the chat itself. */
  held(): boolean;
  /** Seals a notice to the person's devices under a fresh id; none while no key allows it or it does not fit (backend API spec, rule 108). */
  sealNotice(notice: Notice): SealedNotice | undefined;
  /**
   * Which keys a notice sealed now would be sealed under, content-free: the epochs the account's pinned chain lists for the scopes a notice is sealed
   * under. Notices sealed under another are sealed again (a device removal or a rotation changes it); none while it is not known.
   */
  era(): string | undefined;
  /** How long the ask for a notification is waited for; `ASK_TIMEOUT_MS` when absent. */
  readonly askTimeoutMs?: number;
  /** The language the person set their app to (lab only), which the words a reminder is said in follow; none says them in English. */
  language?(): string | undefined;
  /** The name the person gave their Sylo, which a notice's title is; none until they gave one. */
  agent(): string | undefined;
  /** Asks the backend to notify the person, with the notice when there is one; whether it took the ask. */
  ask(notice: SealedNotice | undefined): Promise<boolean>;
  /**
   * Writes your Sylo's own message in the main thread, which needs keys, in the words `words` gives for the time it is written at: its kept place's
   * when it fills that, else now. A `messageId` a second time is the same message, not another.
   */
  say(words: (at: number) => string, messageId: string): Promise<void>;
  /** Sends every connection that reads reminders a frame. */
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** Asks to be called back at `at`, durably: an alarm. */
  wakeAt(at: number): void;
  failed(error: unknown): void;
  /** Whether this mode keeps a reminder's place in the chat at its due time while no keys are held (lab); off, the message is written when keys come, as it always was. */
  keepsPlace(): boolean;
  /** The chat's places for the messages owed: ids and times only, never words (the sealed store's `keepPlace`, `dropPlace` and `dropPlaces`). */
  readonly place: {
    keep(messageId: string, at: number): boolean;
    drop(messageId: string): void;
    dropAll(): void;
  };
}

interface Row {
  readonly id: string;
  readonly state: "active" | "fired";
  readonly zone: string;
  readonly repeat: ReminderRepeat | undefined;
  readonly schedule: Schedule | undefined;
  readonly next: number | undefined;
  readonly owedAt: number | undefined;
  /** When a one-time reminder fired; none while it is active, or for one that fired before this was kept. */
  readonly firedAt: number | undefined;
  readonly sealed: Uint8Array;
  /** For one made from a contact's card: the id of the card's record, sealed. */
  readonly request: Uint8Array | undefined;
}

/**
 * Whether two reminder texts say the same thing as a person reads them: letters in one form and case, quotes and brackets as spaces, a full stop, comma,
 * colon or the like that ends a word as a space, and any run of spaces as one. "Check the build" and "check  the build." are one reminder. What changes
 * the meaning stays: a digit, a sign or a symbol (`-5`, `#2`, `$5`, `3.5`, `10-12`, `9:30`) still tells words apart.
 */
export function sameWords(a: string | undefined, b: string): boolean {
  if (a === undefined) {
    return false;
  }
  const read = (text: string): string =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\p{Pi}\p{Pf}\p{Ps}\p{Pe}"']+/gu, " ")
      .replace(/[.,;:!?…。！？]+(?=\s|$)/gu, " ")
      .replace(/[\p{Z}\s]+/gu, " ")
      .trim();
  return read(a) === read(b);
}

/** Whether `row` fires at these times: in the same zone, at the same schedule, or once at the same instant. */
function sameTimes(row: Row, zone: string, schedule: Schedule | undefined, first: number): boolean {
  return (
    row.zone === zone && (row.schedule === undefined ? schedule === undefined && row.next === first : JSON.stringify(row.schedule) === JSON.stringify(schedule))
  );
}

export class ReminderDesk {
  readonly #host: ReminderHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  /** The `reminders` frame last told every connection, as text: a change that changes nothing of it tells nothing. */
  #told: string | undefined;
  /** The reminders whose message is being written now, so a second writer (keys that came while the alarm wrote) waits for it rather than write it twice. */
  readonly #writing = new Map<string, Promise<boolean>>();

  constructor(host: ReminderHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    // A table made before a fired one-time reminder was kept, or before a contact's card could make one, lacks its column.
    const columns = new Set(
      this.#sql
        .exec("PRAGMA table_info(reminders)")
        .toArray()
        .map((column) => column.name),
    );
    for (const [name, type] of [
      ["fired_at", "INTEGER"],
      ["request", "BLOB"],
    ] as const) {
      if (!columns.has(name)) {
        this.#sql.exec(`ALTER TABLE reminders ADD COLUMN ${name} ${type}`);
      }
    }
  }

  /** How many reminders are active, content-free. */
  activeCount(): number {
    return Number(this.#sql.exec("SELECT count(*) AS n FROM reminders WHERE state = 'active'").one().n);
  }

  /**
   * One turn's book (`sylo remind`): the model sets and cancels whichever work it is in, and no words are read for it.
   */
  bookFor(turn: ReminderTurn, _turnId?: string): ReminderBook {
    // A reminder is set or cancelled by whichever turn or task the work is in, and neither reads the person's words; the day's list size stays.
    const notOwners = (): void => turn.refused?.(turn.notOwner?.() ?? "owner");
    // An unasked write is refused for one of two reasons, and only a check that found no ask (not one that could not run) names itself as the predicate.
    const unasked = (asked: "unchecked" | false): "unchecked" | "not_asked" => {
      if (asked === "unchecked") {
        return "unchecked";
      }
      turn.refused?.("not_asked");
      return "not_asked";
    };
    return {
      add: async (draft) => {
        // No words are read: the model's own set goes, and the same write meets "It is already set." (`#twin`) when code set it first.
        return this.add(draft);
      },
      list: async () => this.lines(),
      fired: async () => this.fired(),
      cancel: async (id) => {
        if (turn.codeRemoves?.() === true) {
          turn.refused?.("code");
          return "not_allowed";
        }
        return this.cancel(id);
      },
      ...(turn.changes === undefined ? {} : { change: this.#changer(turn.changes, notOwners, unasked) }),
    };
  }

  /** A book's `change`: what `may` lets through, in place (`change`). */
  #changer(
    may: (change: ReminderChangeAsk) => Promise<AskedAnswer | "owner">,
    notOwners: () => void,
    unasked: (asked: "unchecked" | false) => "unchecked" | "not_asked",
  ): NonNullable<ReminderBook["change"]> {
    return async (id, draft) => {
      // A message still owed for a time it fired at is said first, with the words it fired with: nothing is awaited between the check and the write.
      await this.#payFirst(id);
      const lines = this.lines();
      const was = lines === "unavailable" ? undefined : lines.find((line) => line.id === id);
      if (was === undefined) {
        return { ok: false, reason: lines === "unavailable" ? "unavailable" : "unknown" };
      }
      const change: ReminderChangeAsk = { was: shownLine(was), will: shownLine(draft) };
      // A check that gave no answer is asked once more, as an add's is.
      const first = await may(change);
      const asked = first === "unchecked" ? await may(change) : first;
      if (asked === "owner") {
        notOwners();
        return { ok: false, reason: "not_allowed" };
      }
      return asked === true ? this.change(id, draft) : { ok: false, reason: unasked(asked) };
    };
  }

  /** The turn `turn` ended: its count of reminders set is not needed again. */
  endTurn(turn: string): void {
    this.#sql.exec("DELETE FROM reminder_turns WHERE turn = ?", turn);
  }

  /** Sets a reminder; the caller has checked the turn is the person's own. */
  async add(draft: ReminderDraft): Promise<ReminderAdded> {
    return this.#set(draft);
  }

  /**
   * Sets a reminder made from a contact's card (rule 1173), once at `at`: the fixed words with the record's id `request` sealed beside them, and nothing of what
   * the contact wrote, which is not taken here at all. `made` too for one set already for the same card at the same time. For the caller that closes the card with
   * it and has checked how far ahead `at` may be, in that caller's transaction: it calls `tell` once that is kept, and never for one that was undone.
   */
  placeRequest(request: string, when: { readonly at: number; readonly zone: string }): Placed {
    const added = REQUEST_ID.test(request) ? this.#put({ text: REQUEST_TITLE, at: when.at, zone: when.zone }, request) : undefined;
    if (added?.ok !== true) {
      return { outcome: added?.reason === "full" ? "full" : "unavailable", tell: () => undefined };
    }
    return { outcome: "made", tell: () => (added.already === true ? undefined : this.#wasSet({ repeats: false })) };
  }

  /** The record of the contact's card each coming reminder was made from; none without the keys to read them. */
  requests(): ReadonlySet<string> | undefined {
    const lines = this.lines();
    return lines === "unavailable" ? undefined : new Set(lines.flatMap((line) => (line.request === undefined ? [] : [line.request])));
  }

  /**
   * Lets go of the id of each record `gone` says is no longer kept, in every reminder: coming, fired or still owed its message. The words stay. Whether it
   * could be done: without keys no id can be read, so a false is asked again when they come. Doing it twice changes nothing.
   */
  dropRequests(gone: (request: string) => boolean): boolean {
    if (!this.#host.keys.unlocked) {
      return false;
    }
    let dropped = false;
    for (const row of this.#sql.exec("SELECT * FROM reminders WHERE request IS NOT NULL").toArray().map(rowOf)) {
      const words = this.#open(row);
      const request = this.#requestOf(row);
      // An id beside other words stands for no card (code from before layout 40 may have reworded the row), so it goes too.
      if ((words !== undefined && words !== REQUEST_TITLE) || (request !== undefined && gone(request))) {
        this.#sql.exec("UPDATE reminders SET request = NULL WHERE id = ?", row.id);
        dropped = true;
      }
    }
    if (dropped) {
      this.#tell();
    }
    return true;
  }

  #set(draft: ReminderDraft): ReminderAdded {
    const added = this.#put(draft);
    if (added.ok && added.already !== true) {
      this.#wasSet({ repeats: draft.repeat !== undefined || draft.schedule !== undefined });
    }
    return added;
  }

  /** A reminder was set and is kept: the connections are told, and the alarm is asked for. */
  #wasSet({ repeats }: { readonly repeats: boolean }): void {
    this.#log("reminder.set", { active: this.activeCount(), repeats });
    this.#tell();
    this.wake();
  }

  /** Writes a reminder and tells nobody: whoever calls says it was set (`#wasSet`) once it is kept. */
  #put(draft: ReminderDraft, request?: string): ReminderAdded {
    if (!this.#host.keys.unlocked) {
      return { ok: false, reason: "unavailable" };
    }
    if (this.activeCount() >= MAX_REMINDERS) {
      return { ok: false, reason: "full" };
    }
    const id = newId();
    let first: number;
    try {
      const settled = this.#settled(id, draft);
      if (settled === undefined) {
        return { ok: false, reason: "unavailable" };
      }
      const { schedule, repeat } = settled;
      first = settled.first;
      // The person's own reminder, set already: the same words at the same times is one, not two.
      const twin = this.#twin({ text: draft.text, request }, draft.zone, schedule, first);
      if (twin !== undefined) {
        return { ok: true, id: twin.id, at: twin.next ?? first, already: true };
      }
      const sealed = this.#host.keys.seal(contextOf(id), new TextEncoder().encode(draft.text));
      const next = first;
      // The row and the notices sealed ahead for it are kept together or not at all.
      this.#host.storage.transactionSync(() => {
        this.#sql.exec(
          "INSERT INTO reminders (id, state, zone, repeat, schedule, next, owed_at, sealed, created_at, request) VALUES (?, 'active', ?, ?, ?, ?, NULL, ?, ?, ?)",
          id,
          draft.zone,
          repeat ?? null,
          schedule === undefined ? null : JSON.stringify(schedule),
          next,
          sealed,
          this.#host.now(),
          request === undefined ? null : this.#host.keys.seal(requestContextOf(id), new TextEncoder().encode(request)),
        );
        this.#refill(this.#row(id), draft.text);
      });
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "set" });
      return { ok: false, reason: "unavailable" };
    }
    return { ok: true, id, at: first };
  }

  /** A draft as it is kept: its schedule, the repeat word it is nearest to and the instant it first fires; none for one the wire cannot carry or that has no time ahead. */
  #settled(
    id: string,
    draft: ReminderDraft,
  ): { readonly first: number; readonly schedule: Schedule | undefined; readonly repeat: ReminderRepeat | undefined } | undefined {
    const schedule = scheduleOfDraft(draft);
    const first = schedule === undefined ? draft.at : occurrences(schedule, draft.at, 1)[0];
    const repeat = draft.repeat ?? (schedule === undefined ? undefined : coarseRepeat(schedule));
    // What the wire takes: a row the frame cannot carry would stop every connection's sync, so it is never kept.
    const listed = listedReminderSchema.safeParse({
      id,
      at: first,
      zone: draft.zone,
      ...(repeat === undefined ? {} : { repeat }),
      ...(schedule === undefined ? {} : { schedule: wireSchedule(schedule) }),
      text: draft.text,
    });
    return first === undefined || first <= this.#host.now() || !listed.success ? undefined : { first, schedule, repeat };
  }

  async #payFirst(id: string): Promise<void> {
    try {
      if (this.#row(id)?.owedAt !== undefined) {
        await this.#pay(id);
      }
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "owed" });
    }
  }

  /**
   * Makes the active reminder `id` what `draft` says, in place: one row, its id kept, its notices sealed again. The caller has checked the work may change it.
   * The record of the contact's card it was made from stays only where the draft names it with the fixed words, so new words are the person's own.
   */
  change(id: string, draft: ReminderEdit): ReminderChanged {
    if (!this.#host.keys.unlocked) {
      return { ok: false, reason: "unavailable" };
    }
    try {
      return this.#changed(id, draft);
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "change" });
      return { ok: false, reason: "unavailable" };
    }
  }

  #changed(id: string, draft: ReminderEdit): ReminderChanged {
    const row = REMINDER_ID.test(id) ? this.#row(id) : undefined;
    if (row === undefined || row.state !== "active") {
      return { ok: false, reason: "unknown" };
    }
    const settled = this.#settled(id, draft);
    if (settled === undefined || row.owedAt !== undefined) {
      return { ok: false, reason: "unavailable" };
    }
    const { first, schedule, repeat } = settled;
    const held = this.#requestOf(row);
    const request = draft.text === REQUEST_TITLE && draft.request === held ? held : undefined;
    if (this.#twin({ text: draft.text, request }, draft.zone, schedule, first, id) !== undefined) {
      return { ok: false, reason: "present" };
    }
    if (this.#open(row) === draft.text && request === held && row.next === first && sameTimes(row, draft.zone, schedule, first)) {
      return { ok: true, at: first, already: true };
    }
    const sealed = this.#host.keys.seal(contextOf(id), new TextEncoder().encode(draft.text));
    // The row and the notices sealed ahead for it change together or not at all; a notice for an old time, or with the old words, is never shown.
    this.#host.storage.transactionSync(() => {
      this.#sql.exec("DELETE FROM reminder_notices WHERE id = ?", id);
      this.#sql.exec(
        "UPDATE reminders SET zone = ?, repeat = ?, schedule = ?, next = ?, sealed = ?, request = ? WHERE id = ?",
        draft.zone,
        repeat ?? null,
        schedule === undefined ? null : JSON.stringify(schedule),
        first,
        sealed,
        request === undefined ? null : (row.request ?? null),
        id,
      );
      this.#refill(this.#row(id), draft.text);
    });
    this.#log("reminder.changed", { active: this.activeCount(), repeats: schedule !== undefined });
    this.#tell();
    this.wake();
    return { ok: true, at: first };
  }

  /** Cancels a reminder, whether or not keys are held. */
  cancel(id: string): "cancelled" | "unknown" {
    if (!REMINDER_ID.test(id) || this.#row(id) === undefined) {
      return "unknown";
    }
    this.#drop(id);
    this.#log("reminder.cancelled", { active: this.activeCount() });
    this.#tell();
    return "cancelled";
  }

  /** A device's `reminder_cancel` (rule 879): done whether or not the id is held, then everyone is told the list as it is. */
  cancelFrom(socket: WebSocket, id: string): void {
    if (this.cancel(id) === "unknown") {
      this.#host.sendTo(socket, this.frame());
    }
  }

  /** The active reminders with their words, soonest first; none when the words cannot be opened. */
  lines(): readonly ReminderLine[] | "unavailable" {
    if (!this.#host.keys.unlocked) {
      return "unavailable";
    }
    try {
      return this.#active().flatMap((row): ReminderLine[] => {
        const text = this.#open(row);
        const request = this.#requestOf(row);
        return text === undefined || row.next === undefined
          ? []
          : [
              {
                id: row.id,
                at: row.next,
                zone: row.zone,
                ...(row.repeat === undefined ? {} : { repeat: row.repeat }),
                ...(row.schedule === undefined ? {} : { schedule: wireSchedule(row.schedule) }),
                text,
                ...(request === undefined ? {} : { request }),
              },
            ];
      });
    } catch {
      return "unavailable";
    }
  }

  /** The one-time reminders that fired in the last `FIRED_KEPT_MS`, the latest first, with their words; none when the words cannot be opened. */
  fired(): readonly FiredReminderLine[] | "unavailable" {
    if (!this.#host.keys.unlocked) {
      return "unavailable";
    }
    try {
      return this.#sql
        .exec(
          "SELECT * FROM reminders WHERE state = 'fired' AND coalesce(fired_at, owed_at) > ? ORDER BY coalesce(fired_at, owed_at) DESC, id",
          this.#host.now() - FIRED_KEPT_MS,
        )
        .toArray()
        .map(rowOf)
        .flatMap((row): FiredReminderLine[] => {
          // A row fired before the time it fired was kept has only the time it owes.
          const at = row.firedAt ?? row.owedAt;
          const text = this.#open(row);
          const request = this.#requestOf(row);
          return text === undefined || at === undefined ? [] : [{ id: row.id, at, zone: row.zone, text, ...(request === undefined ? {} : { request }) }];
        });
    } catch {
      return "unavailable";
    }
  }

  /** `reminders` (rule 878): every active reminder, soonest first, with its words once keys can open them. */
  frame(): RemindersFrame & { readonly type: "reminders" } {
    const words = this.#host.keys.unlocked;
    return {
      type: "reminders",
      reminders: this.#active().flatMap((row): ListedReminder[] => {
        if (row.next === undefined) {
          return [];
        }
        const text = words ? this.#open(row) : undefined;
        const request = this.#requestOf(row);
        const listed = listedReminderSchema.safeParse({
          id: row.id,
          at: row.next,
          zone: row.zone,
          ...(row.repeat === undefined ? {} : { repeat: row.repeat }),
          ...(row.schedule === undefined ? {} : { schedule: wireSchedule(row.schedule) }),
          ...(text === undefined ? {} : { text }),
          ...(request === undefined ? {} : { request }),
        });
        // A row the wire cannot carry is left out rather than stopping every connection's sync; it still fires.
        return listed.success ? [listed.data] : [];
      }),
    };
  }

  /**
   * The alarm: every reminder whose time has come is shown to the person (rule 880). Needs no keys to find them. What it writes it writes here;
   * what it asks of the backend it returns, to be sent once the queue is free, so a slow backend holds nothing up. A reminder moves on before
   * anything is said or sent for it, so a failure after that never shows it twice: what could not be said is owed, and tried again shortly.
   */
  async due(now: number): Promise<readonly (() => Promise<void>)[]> {
    const sends: (() => Promise<void>)[] = [];
    let failed = false;
    const fail = (error: unknown, step: string): void => {
      failed = true;
      // The failure is told to the error tracker without its words.
      this.#log("reminder.failed", { error: errorName(error), step });
      this.#host.failed(error);
    };
    if (this.#host.held()) {
      await this.#payOwed().catch((error: unknown) => fail(error, "owed"));
      this.#dropPlaces();
    }
    this.#prune(now);
    const due = this.#sql.exec("SELECT id FROM reminders WHERE state = 'active' AND next IS NOT NULL AND next <= ? ORDER BY next", now).toArray();
    for (const { id } of due) {
      try {
        // Read again: a cancel while an earlier one was shown has removed it.
        const row = this.#row(String(id));
        if (row === undefined || row.state !== "active" || row.next === undefined || row.next > now) {
          continue;
        }
        await this.#fire(row, now, sends);
      } catch (error) {
        fail(error, "fire");
      }
    }
    this.#tell();
    if (failed) {
      // What could not be shown is tried again after a pause, not at once: the alarm is never asked for a time already past.
      this.#host.wakeAt(now + RETRY_MS);
    }
    this.wake(failed ? now + RETRY_MS : undefined);
    return sends;
  }

  /** Keys came: the messages owed are written, notices are sealed ahead for what has none, and the list is told with its words. */
  async recover(): Promise<void> {
    if (!this.#host.keys.unlocked) {
      return;
    }
    const now = this.#host.now();
    try {
      await this.#payOwed();
    } catch (error) {
      // What could not be written stays owed and is tried again shortly; the rest of what keys coming does carries on.
      this.#log("reminder.failed", { error: errorName(error), step: "owed" });
      this.#host.failed(error);
      this.#host.wakeAt(now + RETRY_MS);
    }
    this.#dropPlaces();
    this.#prune(now);
    this.refill();
    this.#told = undefined;
    this.#tell();
    this.wake();
  }

  /**
   * Seals notices ahead for every active reminder: those under keys no longer current are deleted (which needs no key, only the chain's word for
   * which epochs are current) and sealed again as far as keys are held, and what has none is given them. A reminder left with none asks for a
   * notification with no words of the person's, and its message is written when keys come.
   */
  refill(): void {
    const era = this.#host.era();
    if (era !== undefined) {
      this.#sql.exec("DELETE FROM reminder_notices WHERE era <> ?", era);
    }
    for (const row of this.#active()) {
      try {
        this.#refill(row, this.#open(row));
      } catch (error) {
        // Keys of an earlier epoch cannot seal for the new one: those notices wait for the keys that can.
        this.#log("reminder.failed", { error: errorName(error), step: "refill" });
      }
    }
  }

  /** The keys went: what connections were told is no longer known to be what the next session reads. */
  forget(): void {
    this.#told = undefined;
  }

  /** Asks for the alarm at the earliest time any reminder is due, or a fired one's `FIRED_KEPT_MS` ends. */
  wake(notBefore?: number): void {
    const due = this.#sql.exec("SELECT min(next) AS at FROM reminders WHERE state = 'active' AND next IS NOT NULL").one().at;
    const ends = this.#sql.exec("SELECT min(fired_at) AS at FROM reminders WHERE state = 'fired' AND owed_at IS NULL").one().at;
    const times = [due, typeof ends === "number" ? ends + FIRED_KEPT_MS : undefined].filter((at): at is number => typeof at === "number");
    const next = times.length === 0 ? undefined : Math.min(...times);
    if (next !== undefined) {
      // After a failure the next try waits, or the alarm would be asked for a time already past, again and again.
      this.#host.wakeAt(notBefore === undefined ? next : Math.max(next, notBefore));
    }
  }

  async #fire(row: Row, now: number, sends: (() => Promise<void>)[]): Promise<void> {
    const dueAt = this.#latestDue(row, now);
    const held = this.#host.held();
    // What is asked of the backend is read before the row moves, since moving it takes the notices of this time away.
    const notice = held ? undefined : this.#noticeFor(row, dueAt);
    const placed = this.#advance(row, dueAt, now, !held && this.#host.keepsPlace());
    if (!held) {
      // The message is owed to the next keys; the person is told by the notice, unless it is long past (then only the message waits).
      if (now - dueAt > NOTICE_MAX_AGE_MS) {
        this.#log("reminder.unnotified", { late: true });
      } else {
        sends.push(async () => {
          const taken = await this.#ask(notice);
          this.#log("reminder.fired", { noticed: notice !== undefined, taken, placed });
        });
      }
      return;
    }
    // Written like any message of its own: the connections hear it, or the person's devices are notified (backend API spec, rule 111).
    let failure: { readonly error: unknown } | undefined;
    try {
      const written = await this.#pay(row.id);
      this.#log("reminder.fired", { written });
    } catch (error) {
      failure = { error };
    }
    // The stock of notices is made good now, not only when keys next come.
    this.#refillAfter(row.id);
    if (failure !== undefined) {
      throw failure.error;
    }
  }

  /**
   * The time a due reminder fires as: its next time, or for a repeat whose times passed while the alarm did not come (a computer asleep, an
   * object not woken for days), the latest of them up to now, so it is notified and said as the time just missed, once, and not as the oldest.
   */
  #latestDue(row: Row, now: number): number {
    const next = row.next ?? now;
    if (row.schedule === undefined || next >= now) {
      return next;
    }
    try {
      // Every schedule has a time in any span of more than `DATES_GAP_DAYS` days, so the latest up to now is in this one.
      const from = Math.max(next, now - (DATES_GAP_DAYS + 1) * DAY_MS);
      const days = Math.ceil((now - from) / DAY_MS) + 2;
      return occurrences(row.schedule, from, days * row.schedule.at.length, now).at(-1) ?? next;
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "next" });
      return next;
    }
  }

  /** Asks the backend to notify the person, waiting no longer than the host allows; whether it took the ask. */
  async #ask(notice: SealedNotice | undefined): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.#host.askTimeoutMs ?? ASK_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.#host.ask(notice).catch(() => false), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The notice sealed ahead for the reminder's time `at`, when it was made. */
  #noticeFor(row: Row, at: number): SealedNotice | undefined {
    const made = this.#sql.exec("SELECT nid, envelope FROM reminder_notices WHERE id = ? AND fire_at = ?", row.id, at).toArray()[0];
    return made === undefined ? undefined : { id: String(made.nid), envelope: String(made.envelope) };
  }

  /**
   * Moves the reminder past `dueAt` in one step and owes its message (a repeat to its next time, else `fired`); with `places`, the message's place is
   * kept in the same step if the alarm is on time. Whether it was.
   */
  #advance(row: Row, dueAt: number, now: number, places: boolean): boolean {
    const upTo = Math.max(now, dueAt);
    let next: number | undefined;
    if (row.schedule !== undefined) {
      try {
        next = occurrences(row.schedule, upTo + 1, 1)[0];
      } catch (error) {
        // A schedule that cannot say its next time ends the repeat after this one, not every minute from now.
        this.#log("reminder.failed", { error: errorName(error), step: "next" });
      }
    }
    let placed = false;
    this.#host.storage.transactionSync(() => {
      if (next === undefined) {
        this.#sql.exec("UPDATE reminders SET state = 'fired', next = NULL, owed_at = ?, fired_at = ? WHERE id = ?", dueAt, dueAt, row.id);
        this.#sql.exec("DELETE FROM reminder_notices WHERE id = ?", row.id);
      } else {
        this.#sql.exec("DELETE FROM reminder_notices WHERE id = ? AND fire_at <= ?", row.id, upTo);
        this.#sql.exec("UPDATE reminders SET next = ?, owed_at = ? WHERE id = ?", next, dueAt, row.id);
      }
      if (places) {
        placed = this.#keepPlace(row, dueAt, now);
      }
    });
    return placed;
  }

  /** Keeps the place for `dueAt` and lets go of an earlier time's. A failure costs the place only, never the advance or the notice. */
  #keepPlace(row: Row, dueAt: number, now: number): boolean {
    try {
      if (row.owedAt !== undefined && row.owedAt !== dueAt) {
        this.#host.place.drop(messageIdOf(row.id, row.owedAt));
      }
      return now - dueAt <= LATE_MS && this.#host.place.keep(messageIdOf(row.id, dueAt), dueAt);
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "place" });
      return false;
    }
  }

  /** Lets go of one place; a failure leaves the place behind (the next keys drop every place), never the cancel or the settle it is part of. */
  #dropPlace(messageId: string): void {
    try {
      this.#host.place.drop(messageId);
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "place" });
    }
  }

  /** Keys are held and what was owed has been tried: no place outlives it, so what is still owed is appended when it is written. */
  #dropPlaces(): void {
    if (!this.#host.keys.unlocked) {
      return;
    }
    try {
      this.#host.place.dropAll();
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "place" });
    }
  }

  /**
   * Writes the message owed for reminder `id` and settles it: a fired one is dropped, a repeat only stops owing. Needs keys; without them it stays
   * owed. Whether this call wrote it. A second caller for the same reminder waits for the first and then looks again, so it writes what is owed
   * then (a repeat may have fired again meanwhile) and never the same message twice.
   */
  async #pay(id: string): Promise<boolean> {
    for (let writing = this.#writing.get(id); writing !== undefined; writing = this.#writing.get(id)) {
      await writing.catch(() => {});
    }
    const row = this.#row(id);
    if (row?.owedAt === undefined || !this.#host.keys.unlocked) {
      return false;
    }
    const run = this.#write(row, row.owedAt);
    // Entered before anything can finish, and left after it has: an entry left behind would be waited on for good.
    this.#writing.set(id, run);
    try {
      return await run;
    } finally {
      if (this.#writing.get(id) === run) {
        this.#writing.delete(id);
      }
    }
  }

  async #write(row: Row, owedAt: number): Promise<boolean> {
    const text = this.#open(row);
    if (text === undefined) {
      if (!this.#host.keys.unlocked) {
        // The keys went while it was being opened: nothing is lost, it stays owed.
        return false;
      }
      // Held and still unreadable: there is nothing to write, ever, so it stops being owed (counted, never with its words).
      this.#log("reminder.unopened", { owed: true });
      this.#dropPlace(messageIdOf(row.id, owedAt));
    } else {
      const words = proactiveWords(this.#host.language?.());
      const late = words.reminderLate(dueText(owedAt, row.zone, words.locale));
      // A fixed id for this time: a write the object's restart cut short and tries again is the same message, not another. The message's own time
      // says whether it is late, so one filled into its place (written at the due time) says no time.
      await this.#host.say((at) => `${words.reminderPrefix}${text}${at - owedAt > LATE_MS ? late : ""}`, messageIdOf(row.id, owedAt));
    }

    // Settled only if it is still the time that was written: a repeat that fired meanwhile owes its own.
    if (row.state === "fired") {
      this.#sql.exec("DELETE FROM reminder_notices WHERE id = ?", row.id);
      if (text === undefined) {
        this.#sql.exec("DELETE FROM reminders WHERE id = ? AND state = 'fired' AND owed_at = ?", row.id, owedAt);
      } else {
        // Kept, sealed as it was, so it reads as fired and not as never set, until `#prune` deletes it.
        this.#sql.exec(
          "UPDATE reminders SET owed_at = NULL, fired_at = coalesce(fired_at, owed_at) WHERE id = ? AND state = 'fired' AND owed_at = ?",
          row.id,
          owedAt,
        );
      }
    } else {
      this.#sql.exec("UPDATE reminders SET owed_at = NULL WHERE id = ? AND owed_at = ?", row.id, owedAt);
    }
    return text !== undefined;
  }

  /** Writes every message that is owed, oldest first; the first that cannot be written stops the rest, and stays owed. */
  async #payOwed(): Promise<void> {
    for (const { id } of this.#sql.exec("SELECT id FROM reminders WHERE owed_at IS NOT NULL ORDER BY owed_at").toArray()) {
      await this.#pay(String(id));
    }
  }

  #refillAfter(id: string): void {
    try {
      const row = this.#row(id);
      this.#refill(row, row === undefined ? undefined : this.#open(row));
    } catch (error) {
      this.#log("reminder.failed", { error: errorName(error), step: "refill" });
      this.#host.failed(error);
    }
  }

  // Seals a notice for each of the next times that has none (rule 880); with no key to seal, those it has stay. Notices sealed under keys that are no
  // longer the current ones (a device was removed, a scope's epoch moved on) are dropped first and sealed again, which needs keys.
  #refill(row: Row | undefined, text: string | undefined): void {
    if (row === undefined || text === undefined || row.next === undefined || !this.#host.keys.unlocked) {
      return;
    }
    const era = this.#host.era();
    if (era !== undefined) {
      this.#sql.exec("DELETE FROM reminder_notices WHERE id = ? AND era <> ?", row.id, era);
    }
    const times = row.schedule === undefined ? [row.next] : occurrences(row.schedule, row.next, NOTICES_AHEAD);
    this.#sql.exec("DELETE FROM reminder_notices WHERE id = ? AND fire_at < ?", row.id, row.next);
    const named = this.#host.agent();
    const agent = [...(named ?? "")].slice(0, NAME_CHARS).join("").trim() || FALLBACK_AGENT;
    const line = [...`${proactiveWords(this.#host.language?.()).reminderPrefix}${text}`].slice(0, NOTICE_LINE_CHARS).join("");
    for (const at of times) {
      if (this.#sql.exec("SELECT 1 AS held FROM reminder_notices WHERE id = ? AND fire_at = ?", row.id, at).toArray().length > 0) {
        continue;
      }
      const sealed = this.#host.sealNotice({ v: 1, kind: "card", agent, at, text: line });
      if (sealed === undefined) {
        return;
      }
      this.#sql.exec(
        "INSERT INTO reminder_notices (id, fire_at, nid, envelope, era) VALUES (?, ?, ?, ?, ?)",
        row.id,
        at,
        sealed.id,
        sealed.envelope,
        era ?? "",
      );
    }
  }

  /**
   * The active reminder that already says `what` at these times, if any: the same words (as a person reads them) in the same zone, at the same schedule, or once at
   * the same instant. One made from a contact's card stands for that card: it is the same only as another of the card's, and never as the person's own words.
   */
  #twin(
    what: { readonly text: string; readonly request: string | undefined },
    zone: string,
    schedule: Schedule | undefined,
    first: number,
    but?: string,
  ): Row | undefined {
    return this.#active().find(
      (row) => row.id !== but && sameTimes(row, zone, schedule, first) && this.#requestOf(row) === what.request && sameWords(this.#open(row), what.text),
    );
  }

  /** Deletes the fired one-time reminders whose `FIRED_KEPT_MS` has run out; one whose message is still owed stays until it is written. */
  #prune(now: number): void {
    this.#sql.exec("DELETE FROM reminders WHERE state = 'fired' AND owed_at IS NULL AND coalesce(fired_at, 0) <= ?", now - FIRED_KEPT_MS);
  }

  #drop(id: string): void {
    const owedAt = this.#row(id)?.owedAt;
    if (owedAt !== undefined) {
      this.#dropPlace(messageIdOf(id, owedAt));
    }
    this.#sql.exec("DELETE FROM reminder_notices WHERE id = ?", id);
    this.#sql.exec("DELETE FROM reminders WHERE id = ?", id);
  }

  #active(): Row[] {
    return this.#sql.exec("SELECT * FROM reminders WHERE state = 'active' ORDER BY next, id").toArray().map(rowOf);
  }

  #row(id: string): Row | undefined {
    const found = this.#sql.exec("SELECT * FROM reminders WHERE id = ?", id).toArray()[0];
    return found === undefined ? undefined : rowOf(found);
  }

  #open(row: Row): string | undefined {
    try {
      return new TextDecoder().decode(this.#host.keys.open(contextOf(row.id), row.sealed));
    } catch {
      return undefined;
    }
  }

  /** The record of the contact's card the reminder was made from; none where it can't be opened, or where the words beside it are not the fixed ones. */
  #requestOf(row: Row): string | undefined {
    if (row.request === undefined || this.#open(row) !== REQUEST_TITLE) {
      return undefined;
    }
    try {
      const request = new TextDecoder().decode(this.#host.keys.open(requestContextOf(row.id), row.request));
      return REQUEST_ID.test(request) ? request : undefined;
    } catch {
      return undefined;
    }
  }

  // Tells every connection the list as it is now, unless it is what they were told.
  #tell(): void {
    const frame = this.frame();
    const text = JSON.stringify(frame);
    if (text !== this.#told) {
      this.#told = text;
      this.#host.broadcast(frame);
    }
  }
}

function contextOf(id: string): RecordContext {
  return { use: "record", scope: "core", kind: RECORD_KIND, id, version: 1 };
}

function requestContextOf(id: string): RecordContext {
  return { use: "record", scope: "core", kind: REQUEST_KIND, id, version: 1 };
}

/** `Fri, Oct 23, 6:00 PM`: when a reminder was due, on the clock of its own zone. */
function dueText(at: number, zone: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
  } catch {
    return new Date(at).toISOString().slice(0, 16).replace("T", " ");
  }
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `m-${[...bytes].map((byte) => ID_CHARS[byte % 32]).join("")}`;
}

function rowOf(row: Record<string, SqlStorageValue>): Row {
  const repeat = String(row.repeat);
  return {
    id: String(row.id),
    state: row.state === "fired" ? "fired" : "active",
    zone: String(row.zone),
    repeat: (reminderRepeats as readonly string[]).includes(repeat) ? (repeat as ReminderRepeat) : undefined,
    schedule: typeof row.schedule === "string" ? (JSON.parse(row.schedule) as Schedule) : undefined,
    next: typeof row.next === "number" ? row.next : undefined,
    owedAt: typeof row.owed_at === "number" ? row.owed_at : undefined,
    firedAt: typeof row.fired_at === "number" ? row.fired_at : undefined,
    sealed: new Uint8Array(row.sealed as ArrayBuffer),
    request: row.request instanceof ArrayBuffer ? new Uint8Array(row.request) : undefined,
  };
}

/** The key release spec's schedule for a repeat: the local time of day of `at` in `zone`, every day, Monday to Friday, or that weekday. */
export function scheduleOf(at: number, zone: string, repeat: ReminderRepeat): Schedule {
  const parts = new Map(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "numeric", minute: "numeric", weekday: "short" })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const minutes = Number(parts.get("hour")) * 60 + Number(parts.get("minute"));
  const weekday = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(String(parts.get("weekday"))) + 1;
  if (repeat === "daily") {
    return { tz: zone, at: [minutes] };
  }
  return { tz: zone, at: [minutes], days: repeat === "weekdays" ? [1, 2, 3, 4, 5] : [weekday] };
}

/** The schedule a draft says: its own, in the zone it is read in, or the one its `repeat` word makes at the clock time of its first time; none for once. */
function scheduleOfDraft(draft: ReminderDraft): Schedule | undefined {
  if (draft.schedule === undefined) {
    return draft.repeat === undefined ? undefined : scheduleOf(draft.at, draft.zone, draft.repeat);
  }
  // Written in a fixed order, so two drafts that say the same keep the same text.
  const { at, days, dates } = draft.schedule;
  const candidate: Schedule = {
    tz: draft.zone,
    at: [...at],
    ...(days === undefined ? {} : { days: [...days] }),
    ...(dates === undefined ? {} : { dates: [...dates] }),
  };
  const checked = checkSchedule(candidate);
  if (!checked.ok) {
    throw new Error("invalid schedule");
  }
  return checked.schedule;
}

/** The schedule as a client reads it: without the zone, which the reminder carries. */
function wireSchedule(schedule: Schedule): ReminderSchedule {
  return {
    at: [...schedule.at],
    ...(schedule.days === undefined ? {} : { days: [...schedule.days] }),
    ...(schedule.dates === undefined ? {} : { dates: [...schedule.dates] }),
  };
}

/** The nearest of the three words a client below `SCHEDULE_DATES_MINOR` knows: one time of day, every day, Monday to Friday or one weekday; none otherwise. */
function coarseRepeat(schedule: Schedule): ReminderRepeat | undefined {
  if (schedule.at.length !== 1 || schedule.dates !== undefined) {
    return undefined;
  }
  const days = schedule.days;
  if (days === undefined || days.length === 7) {
    return "daily";
  }
  if (days.join(",") === "1,2,3,4,5") {
    return "weekdays";
  }
  return days.length === 1 ? "weekly" : undefined;
}
