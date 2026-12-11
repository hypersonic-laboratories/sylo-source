// The `calendar` namespace's port: what a provider's calendar client does for `sylo calendar`, and the shapes every client fills, so the handlers
// in calendar.ts read the same events whichever provider serves them. A client builds its provider's requests and reads its answers; it holds no
// token and calls only `account.call()`, so the same client serves a connection on any backend.
import type { ConnectedAccount } from "../context.ts";

/** When an event starts or ends: an instant in milliseconds since the Unix epoch, or for an all-day event a day, `YYYY-MM-DD`. */
export type EventTime = { readonly at: number } | { readonly day: string };

/** An event as a list gives it. Every text is the person's content, as the provider gave it. An all-day event ends on the day after its last. */
export interface EventSummary {
  readonly id: string;
  readonly title: string;
  readonly start: EventTime;
  readonly end: EventTime;
  readonly place: string;
  readonly cancelled: boolean;
  /** The video call it holds, as the service's name and the link to join, when it has one: `Zoom https://...`. */
  readonly video?: string;
  /** The calendar it is on, by name, when the provider has several. */
  readonly calendar?: string;
  /** The provider's id of the meeting itself, the same on every calendar and account it appears on, when it has one. */
  readonly uid?: string;
}

/** One calendar a list covered, and whether it was read: a list that read fewer than it covers proves no event absent. */
export interface ListedCalendar {
  readonly name: string;
  readonly read: boolean;
}

/** The events a list found, over every calendar of the account it could read, and which calendars those were. */
export interface EventListing {
  readonly events: readonly EventSummary[];
  readonly calendars: readonly ListedCalendar[];
  /** Whether the provider holds more events in that time than it gave: the list stopped at its limit, so it is not the whole time. */
  readonly more: boolean;
}

export type GuestAnswer = "accepted" | "declined" | "tentative" | "none";

/** Someone invited to an event, other than the account itself. */
export interface Guest {
  readonly address: string;
  readonly name: string;
  readonly answer: GuestAnswer;
}

/** One event, read: its note as plain text, who organizes it, and its guests. */
export interface EventView extends EventSummary {
  readonly note: string;
  readonly organizer: string;
  /** Whether the account organizes it: only then can it be changed from here. */
  readonly own: boolean;
  readonly guests: readonly Guest[];
}

/**
 * An event as an approved action object says it: what a create makes, or what a change sets. Times are instants; an all-day event's are 00:00 UTC
 * of its first day and of the day after its last.
 */
export interface EventWrite {
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string | undefined;
  readonly note: string | undefined;
  /** Set for an all-day event: the person's time zone, which a provider that keeps an all-day event as midnights in a zone writes them in. */
  readonly allDay?: { readonly zone: string };
}

/** A new event, and the guests the provider sends an invitation by email. */
export interface NewEvent extends EventWrite {
  readonly guests: readonly string[];
}

/** A provider's calendars, as `sylo calendar` uses them: every calendar the account shows. Failures are `CommandError`s in our own words. */
export interface CalendarClient {
  /** Whether `id` can be one of the provider's event ids, before it goes into a request. */
  isId(id: string): boolean;
  /**
   * The events overlapping `from` to `to`, by start, at most `limit` from each calendar; with `query`, only those whose words match it. Over every
   * calendar the account shows (its own and the ones added to it), saying which it read: one that failed is listed, not hidden. `zone`, the person's
   * IANA zone, is where an all-day event whose own zone the provider doesn't name in a way we read has its days.
   */
  list(account: ConnectedAccount, from: number, to: number, query: string | undefined, limit: number, zone: string, signal: AbortSignal): Promise<EventListing>;
  /** One event: `not_found` when the calendar has none of that id. `zone` as for `list`. */
  read(account: ConnectedAccount, id: string, zone: string, signal: AbortSignal): Promise<EventView>;
  /** Creates once, its guests invited by the provider: whatever may have reached it without an answer is `interrupted`, never sent again. */
  create(account: ConnectedAccount, event: NewEvent, signal: AbortSignal): Promise<string | undefined>;
  /**
   * Sets the title and times, and the place and note where given, of an event the account organizes, once; its guests stay as they are, and
   * hear of it when `notify`. Whatever may have reached the provider without an answer is `interrupted`.
   */
  change(account: ConnectedAccount, id: string, event: EventWrite, notify: boolean, signal: AbortSignal): Promise<void>;
  /**
   * Cancels an event the account organizes, once, taking it off the calendar; the provider tells its guests it was cancelled. Whatever may have
   * reached the provider without an answer is `interrupted`.
   */
  cancel(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<void>;
}
