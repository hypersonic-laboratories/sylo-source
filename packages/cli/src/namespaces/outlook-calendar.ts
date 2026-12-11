// Outlook's calendar through Microsoft Graph, as the `calendar` actions use it: a list over every calendar the account has, the rest on its events
// by id, every request through the connection whichever backend makes it, every answer outside content read into the same shapes Google
// Calendar's client fills.
import * as z from "zod";
import { CommandError } from "../command.ts";
import type { ConnectedAccount } from "../context.ts";
import type { ModelError } from "../output.ts";
import type { CalendarClient, EventListing, EventSummary, EventTime, EventView, EventWrite, Guest, GuestAnswer, NewEvent } from "./calendar-client.ts";
import { addressSchema, bodySchema, bodyText, GRAPH_ME, isOutlookId, OUTLOOK, PREFER, recipient, utcDateTime, utcInstant } from "./graph.ts";
import { JSON_TYPE, parseJson, refuseFailure, requestJson, writeOnce } from "./provider-answer.ts";
import { ianaOfWindowsZone } from "./windows-zones.ts";
import { wallTime, zoneReader } from "./zoned.ts";

const EVENTS = `${GRAPH_ME}/events`;
const SUMMARY_FIELDS = "id,iCalUId,subject,start,end,originalStartTimeZone,originalEndTimeZone,location,isAllDay,isCancelled,bodyPreview";
const VIEW_FIELDS = "id,subject,start,end,originalStartTimeZone,originalEndTimeZone,location,isAllDay,isCancelled,body,organizer,attendees,isOrganizer";
/** How many events a search reads to match its words in: Graph's calendar view takes no search of its own. */
const SEARCHED = 100;
/** The most calendars one list reads: each is a request of its own. */
const MAX_CALENDARS = 8;
/** How many of the account's calendars one request lists: past these, the list says the rest weren't covered. */
const CALENDARS_ASKED = 50;

const NOT_FOUND: ModelError = { code: "not_found", message: "The calendar has no event with that id.", hint: "Take an id from sylo calendar list." };
const REFUSED: ModelError = { code: "not_allowed", message: "Outlook refused the event as written, so nothing changed." };
const CUT: ModelError = {
  code: "interrupted",
  message: "The request was cut off, so the event may or may not have been saved.",
  hint: "Check with sylo calendar list before proposing it again.",
};
const CANCEL_CUT: ModelError = {
  code: "interrupted",
  message: "The request was cut off, so the event may or may not have been cancelled.",
  hint: "Check with sylo calendar read before cancelling it again.",
};

const timeSchema = z.object({ dateTime: z.string().optional(), timeZone: z.string().optional() });
const eventSchema = z.object({
  id: z.string().refine(isOutlookId),
  subject: z.string().nullable().optional(),
  start: timeSchema,
  end: timeSchema,
  location: z.object({ displayName: z.string().nullable().optional() }).nullable().optional(),
  isAllDay: z.boolean().optional(),
  originalStartTimeZone: z.string().optional(),
  originalEndTimeZone: z.string().optional(),
  // biome-ignore lint/style/useNamingConvention: Graph's own field name.
  iCalUId: z.string().optional(),
  isCancelled: z.boolean().optional(),
  bodyPreview: z.string().optional(),
  body: bodySchema.optional(),
  organizer: addressSchema.optional(),
  isOrganizer: z.boolean().optional(),
  attendees: z.array(addressSchema.extend({ status: z.object({ response: z.string().optional() }).optional() })).optional(),
});
type GraphEvent = z.infer<typeof eventSchema>;
const listSchema = z.object({ value: z.array(z.unknown()), "@odata.nextLink": z.string().optional() });
const createdSchema = z.object({ id: z.string().refine(isOutlookId) });
const calendarSchema = z.object({ id: z.string().min(1).max(1024), name: z.string().optional(), isDefaultCalendar: z.boolean().optional() });

/** A calendar the account has, as a list reads it: the default one by its own route, the others by id. */
interface Shown {
  readonly id: string | undefined;
  readonly name: string;
}

/**
 * The calendars to read: the default one first, then the others the account has (its own and the ones shared with it), at most `MAX_CALENDARS`.
 * An account whose calendars can't be listed reads its default one alone, and the listing says the others weren't covered.
 */
async function shownCalendars(account: ConnectedAccount, signal: AbortSignal): Promise<{ readonly shown: Shown[]; readonly covered: boolean }> {
  const fallback: Shown = { id: undefined, name: "Calendar" };
  let listed: z.infer<typeof listSchema>;
  try {
    const url = `${GRAPH_ME}/calendars?$top=${CALENDARS_ASKED}&$select=id,name,isDefaultCalendar`;
    listed = await requestJson(account, OUTLOOK, { method: "GET", url }, listSchema, signal, REFUSED);
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError) || error.error.code === "not_connected") {
      throw error;
    }
    return { shown: [fallback], covered: false };
  }
  const calendars = listed.value.flatMap((item) => {
    const parsed = calendarSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const own = calendars.find((calendar) => calendar.isDefaultCalendar === true);
  const others = calendars
    .filter((calendar) => calendar.isDefaultCalendar !== true)
    .map((calendar) => ({ id: calendar.id, name: calendar.name ?? calendar.id }));
  return { shown: [{ ...fallback, name: own?.name ?? fallback.name }, ...others], covered: listed["@odata.nextLink"] === undefined };
}

/** What reading one calendar's events gave: its matching events and whether it held more, or why it failed. */
interface Page {
  readonly calendar: Shown;
  readonly events: readonly { readonly summary: EventSummary; readonly uid: string | undefined }[];
  readonly more: boolean;
  readonly failure?: CommandError;
}

async function list(
  account: ConnectedAccount,
  from: number,
  to: number,
  query: string | undefined,
  limit: number,
  zone: string,
  signal: AbortSignal,
): Promise<EventListing> {
  const { shown, covered } = await shownCalendars(account, signal);
  const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const params = `startDateTime=${utcText(from)}&endDateTime=${utcText(to)}&$top=${query === undefined ? limit : SEARCHED}&$orderby=start/dateTime&$select=${SUMMARY_FIELDS}`;
  const pages = await Promise.all(shown.slice(0, MAX_CALENDARS).map((calendar) => pageOf(account, calendar, params, { words, limit, zone }, signal)));
  // A list that read nothing at all fails as its first request did; one that read some says which it didn't.
  const [firstFailure] = pages.flatMap((page) => (page.failure === undefined ? [] : [page.failure]));
  if (firstFailure !== undefined && pages.every((page) => page.failure !== undefined)) {
    throw firstFailure;
  }
  // One meeting on two of the account's calendars is listed once, known by its iCalendar id and its start.
  const seen = new Set<string>();
  const events = pages.flatMap((page) =>
    page.events.flatMap(({ summary, uid }) => {
      const key = `${uid ?? summary.id} ${JSON.stringify(summary.start)}`;
      if (seen.has(key)) {
        return [];
      }
      seen.add(key);
      return [{ ...summary, calendar: page.calendar.name }];
    }),
  );
  return {
    events: events.toSorted((a, b) => startKey(a.start) - startKey(b.start)),
    calendars: [
      ...pages.map(({ calendar, failure }) => ({ name: calendar.name, read: failure === undefined })),
      ...shown.slice(MAX_CALENDARS).map((calendar) => ({ name: calendar.name, read: false })),
      ...(covered ? [] : [{ name: "the account's other calendars", read: false }]),
    ],
    more: pages.some((page) => page.more),
  };
}

async function pageOf(
  account: ConnectedAccount,
  calendar: Shown,
  params: string,
  { words, limit, zone }: { readonly words: readonly string[]; readonly limit: number; readonly zone: string },
  signal: AbortSignal,
): Promise<Page> {
  const route = calendar.id === undefined ? `${GRAPH_ME}/calendarView` : `${GRAPH_ME}/calendars/${encodeURIComponent(calendar.id)}/calendarView`;
  let listed: z.infer<typeof listSchema>;
  try {
    listed = await requestJson(account, OUTLOOK, { method: "GET", url: `${route}?${params}`, headers: PREFER }, listSchema, signal, REFUSED);
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return { calendar, events: [], more: false, failure: error };
  }
  const matched = listed.value.flatMap((item) => {
    const event = eventSchema.safeParse(item);
    const summary = event.success ? summaryOf(event.data, zone) : undefined;
    if (summary === undefined || !event.success) {
      return [];
    }
    const haystack = `${summary.title} ${summary.place} ${event.data.bodyPreview ?? ""}`.toLowerCase();
    return words.every((word) => haystack.includes(word)) ? [{ summary, uid: event.data.iCalUId }] : [];
  });
  // A next page, or more matches than the limit, is more than this list gives.
  return { calendar, events: matched.slice(0, limit), more: listed["@odata.nextLink"] !== undefined || matched.length > limit };
}

/** When an event starts, an all-day one at its day's midnight in UTC: near enough to order one account's events, which the list orders again. */
function startKey(time: EventTime): number {
  return "at" in time ? time.at : Date.parse(`${time.day}T00:00:00Z`);
}

async function read(account: ConnectedAccount, id: string, zone: string, signal: AbortSignal): Promise<EventView> {
  const url = `${EVENTS}/${encodeURIComponent(id)}?$select=${VIEW_FIELDS}`;
  const event = await requestJson(account, OUTLOOK, { method: "GET", url, headers: PREFER }, eventSchema, signal, NOT_FOUND);
  const summary = summaryOf(event, zone);
  if (summary === undefined) {
    throw new CommandError({ code: "unavailable", message: "Outlook's answer couldn't be read." });
  }
  const self = account.label.toLowerCase();
  const guests: Guest[] = (event.attendees ?? []).flatMap((guest) => {
    const address = guest.emailAddress?.address ?? "";
    return address === "" || address.toLowerCase() === self
      ? []
      : [{ address, name: guest.emailAddress?.name ?? "", answer: answerOf(guest.status?.response) }];
  });
  return {
    ...summary,
    note: bodyText(event.body),
    organizer: event.organizer?.emailAddress?.address ?? "",
    own: event.isOrganizer === true,
    guests,
  };
}

/** Graph sends an invitation to every guest of a new event: there is no creating one quietly, so the approval names them. */
async function create(account: ConnectedAccount, event: NewEvent, signal: AbortSignal): Promise<string | undefined> {
  const body = {
    ...writeBody(event),
    ...(event.guests.length === 0 ? {} : { attendees: event.guests.map((address) => ({ ...recipient(address), type: "required" })) }),
  };
  const answer = await writeOnce(account, { method: "POST", url: EVENTS, headers: JSON_TYPE, body: JSON.stringify(body) }, signal, CUT);
  refuseFailure(answer, OUTLOOK, REFUSED);
  const created = createdSchema.safeParse(parseJson(answer.text));
  return created.success ? created.data.id : undefined;
}

/** Graph tells an organized event's guests of a change itself, so `notify` is what happens whenever it has guests. */
async function change(account: ConnectedAccount, id: string, event: EventWrite, _notify: boolean, signal: AbortSignal): Promise<void> {
  const url = `${EVENTS}/${encodeURIComponent(id)}`;
  const answer = await writeOnce(account, { method: "PATCH", url, headers: JSON_TYPE, body: JSON.stringify(writeBody(event)) }, signal, CUT);
  refuseFailure(answer, OUTLOOK, answer.status === 404 ? NOT_FOUND : REFUSED);
}

/** Graph sends each guest a cancellation when the organizer deletes a meeting, so a delete is the cancel, guests or none. */
async function cancel(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<void> {
  const answer = await writeOnce(account, { method: "DELETE", url: `${EVENTS}/${encodeURIComponent(id)}` }, signal, CANCEL_CUT);
  refuseFailure(answer, OUTLOOK, answer.status === 404 ? NOT_FOUND : REFUSED);
}

/** Outlook serving `sylo calendar`. */
export const OUTLOOK_CALENDAR: CalendarClient = Object.freeze({ isId: isOutlookId, list, read, create, change, cancel });

/** Graph keeps an all-day event as the midnights of its days in a zone, flagged `isAllDay`: here the person's, as their Outlook writes one. */
function writeBody(event: EventWrite): Record<string, unknown> {
  const { allDay } = event;
  const time = (at: number) =>
    allDay === undefined ? utcDateTime(at) : { dateTime: `${new Date(at).toISOString().slice(0, 10)}T00:00:00`, timeZone: allDay.zone };
  return {
    subject: event.title,
    start: time(event.start),
    end: time(event.end),
    ...(allDay === undefined ? {} : { isAllDay: true }),
    ...(event.place === undefined ? {} : { location: { displayName: event.place } }),
    ...(event.note === undefined ? {} : { body: { contentType: "text", content: event.note } }),
  };
}

/** `zone`, the person's, is where an all-day event has its days when the zone Graph says it was written in is not one `readableZone` knows. */
function summaryOf(event: GraphEvent, zone: string): EventSummary | undefined {
  const allDay = event.isAllDay === true;
  const start = timeOf(event.start, allDay ? (readableZone(event.originalStartTimeZone) ?? zone) : undefined);
  const end = timeOf(event.end, allDay ? (readableZone(event.originalEndTimeZone) ?? zone) : undefined);
  if (start === undefined || end === undefined) {
    return undefined;
  }
  const place = event.location?.displayName ?? "";
  return { id: event.id, title: event.subject ?? "", start, end, place, cancelled: event.isCancelled === true };
}

/**
 * A time Graph gave in UTC, as `PREFER` asks. An all-day event's is the midnight of its day in the zone it was written in, converted to UTC (a Sydney
 * day starts the afternoon before), so its day is the date that instant shows in `allDayZone`.
 */
function timeOf(time: z.infer<typeof timeSchema>, allDayZone: string | undefined): EventTime | undefined {
  const at = utcInstant(time.dateTime, time.timeZone);
  if (at === undefined || allDayZone === undefined) {
    return at === undefined ? undefined : { at };
  }
  const { year, month, day } = wallTime(at, zoneReader(allDayZone));
  return { day: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}` };
}

/** A zone Graph names, as one this runtime reads: an IANA name, UTC, or a Windows zone's name (`Tokyo Standard Time`) by CLDR's map. */
function readableZone(name: string | undefined): string | undefined {
  if (name === undefined || name === "") {
    return undefined;
  }
  const zone = name === "tzone://Microsoft/Utc" ? "UTC" : (ianaOfWindowsZone(name) ?? name);
  try {
    zoneReader(zone);
    return zone;
  } catch {
    return undefined;
  }
}

function utcText(at: number): string {
  return encodeURIComponent(new Date(at).toISOString());
}

function answerOf(response: string | undefined): GuestAnswer {
  switch (response) {
    case "accepted":
    case "organizer":
      return "accepted";
    case "declined":
      return "declined";
    case "tentativelyAccepted":
      return "tentative";
    default:
      return "none";
  }
}
