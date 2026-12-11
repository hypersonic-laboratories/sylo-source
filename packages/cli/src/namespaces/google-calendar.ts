// Google Calendar's API v3 as the `calendar` actions use it: the account's primary calendar, every request through the connection whichever
// backend makes it, every answer outside content read into the person's data here. What fails is our own words.
import * as z from "zod";
import { CommandError } from "../command.ts";
import type { ConnectedAccount, ProviderResponse } from "../context.ts";
import type { ModelError } from "../output.ts";
import type {
  CalendarClient,
  EventListing,
  EventSummary,
  EventTime,
  EventView,
  EventWrite,
  Guest,
  GuestAnswer,
  ListedCalendar,
  NewEvent,
} from "./calendar-client.ts";
import { JSON_TYPE, parseJson, refuseFailure, requestJson, writeOnce } from "./provider-answer.ts";

/** The account's primary calendar's events, on Calendar API v3's origin. */
export const GOOGLE_EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
/** The calendars the account shows (its own, and the ones added to it), and a calendar's events by its id. */
export const GOOGLE_CALENDARS = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const CALENDARS = "https://www.googleapis.com/calendar/v3/calendars";
/** The most calendars one list reads: each is a request of its own. */
const MAX_CALENDARS = 8;

const PROVIDER = "Google Calendar";
/** Google's event ids: base32hex, and a recurring event's instance with `_` and its start; imported ones may hold any of these. */
const ID = /^[A-Za-z0-9_-]{1,1024}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const NOT_FOUND: ModelError = { code: "not_found", message: "The calendar has no event with that id.", hint: "Take an id from sylo calendar list." };
const NOT_ON_MAIN: ModelError = {
  code: "not_found",
  message: "The main calendar has no event with that id.",
  hint: "Only events on the main calendar can be changed from here; take an id from sylo calendar list.",
};
const BAD_QUERY: ModelError = { code: "invalid_flag_value", message: "Google Calendar refused that search." };
const REFUSED: ModelError = { code: "not_allowed", message: "Google Calendar refused the event as written, so nothing changed." };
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

const timeSchema = z.object({ dateTime: z.string().optional(), date: z.string().regex(DAY).optional() });
const eventSchema = z.object({
  id: z.string().regex(ID),
  status: z.string().optional(),
  summary: z.string().optional(),
  location: z.string().optional(),
  description: z.string().optional(),
  start: timeSchema,
  end: timeSchema,
  // biome-ignore lint/style/useNamingConvention: Google's own field name.
  iCalUID: z.string().optional(),
  hangoutLink: z.string().optional(),
  conferenceData: z
    .object({
      conferenceSolution: z.object({ name: z.string().optional() }).optional(),
      entryPoints: z.array(z.object({ entryPointType: z.string().optional(), uri: z.string().optional() })).optional(),
    })
    .optional(),
  organizer: z.object({ email: z.string().optional(), self: z.boolean().optional() }).optional(),
  attendees: z
    .array(z.object({ email: z.string().optional(), displayName: z.string().optional(), responseStatus: z.string().optional(), self: z.boolean().optional() }))
    .optional(),
});
type GoogleEvent = z.infer<typeof eventSchema>;
const listSchema = z.object({ items: z.array(z.unknown()).optional(), nextPageToken: z.string().optional() });
const calendarSchema = z.object({
  id: z.string().min(1).max(1024),
  summary: z.string().optional(),
  summaryOverride: z.string().optional(),
  accessRole: z.string().optional(),
  selected: z.boolean().optional(),
  primary: z.boolean().optional(),
});
const createdSchema = z.object({ id: z.string().regex(ID) });

export function isGoogleEventId(id: string): boolean {
  return ID.test(id);
}

/** A calendar the account shows, as a list reads it. */
interface Shown {
  readonly id: string;
  readonly name: string;
}

/**
 * The calendars to read: the primary one always, and every other the account shows (`selected`, so the ones the person sees, overlays of other
 * people's calendars included) that it can read events of. A grant that can't list calendars reads the primary alone, and the listing says the
 * others weren't covered.
 */
async function shownCalendars(account: ConnectedAccount, signal: AbortSignal): Promise<{ readonly shown: Shown[]; readonly covered: boolean }> {
  const primary: Shown = { id: "primary", name: "primary calendar" };
  let items: unknown[];
  try {
    items =
      (await requestJson(account, PROVIDER, { method: "GET", url: `${GOOGLE_CALENDARS}?minAccessRole=freeBusyReader` }, listSchema, signal, BAD_QUERY)).items ??
      [];
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError) || error.error.code === "not_connected") {
      throw error;
    }
    return { shown: [primary], covered: false };
  }
  const calendars = items.flatMap((item) => {
    const parsed = calendarSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
  const own = calendars.find((calendar) => calendar.primary === true);
  // A calendar shown for its free and busy times only has no events to read: it is not one this list missed.
  const others = calendars.filter((calendar) => calendar.primary !== true && calendar.selected === true && calendar.accessRole !== "freeBusyReader");
  const named = (calendar: z.infer<typeof calendarSchema>): Shown => ({
    id: calendar.id,
    name: calendar.summaryOverride ?? calendar.summary ?? calendar.id,
  });
  return {
    shown: [{ ...primary, name: own === undefined ? primary.name : (own.summaryOverride ?? own.summary ?? primary.name) }, ...others.map(named)],
    covered: true,
  };
}

/** What reading one calendar's events gave: its page of events, or why it failed. */
interface Page {
  readonly calendar: Shown;
  readonly listed?: z.infer<typeof listSchema>;
  readonly failure?: CommandError;
}

/** Google gives an all-day event as its days, so the person's zone (`_zone`) is not needed to read them. */
async function list(
  account: ConnectedAccount,
  from: number,
  to: number,
  query: string | undefined,
  limit: number,
  _zone: string,
  signal: AbortSignal,
): Promise<EventListing> {
  const { shown, covered } = await shownCalendars(account, signal);
  const params = [
    `timeMin=${encodeURIComponent(new Date(from).toISOString())}`,
    `timeMax=${encodeURIComponent(new Date(to).toISOString())}`,
    "singleEvents=true",
    "orderBy=startTime",
    `maxResults=${limit}`,
    ...(query === undefined ? [] : [`q=${encodeURIComponent(query)}`]),
  ].join("&");
  const pages = await Promise.all(shown.slice(0, MAX_CALENDARS).map((calendar) => pageOf(account, calendar, params, signal)));
  // A list that read nothing at all fails as its first request did; one that read some says which it didn't.
  const [firstFailure] = pages.flatMap((page) => (page.failure === undefined ? [] : [page.failure]));
  if (firstFailure !== undefined && pages.every((page) => page.failure !== undefined)) {
    throw firstFailure;
  }
  const covering: ListedCalendar[] = pages.map(({ calendar, failure }) => ({ name: calendar.name, read: failure === undefined }));
  const missed: ListedCalendar[] = [
    ...shown.slice(MAX_CALENDARS).map((calendar) => ({ name: calendar.name, read: false })),
    ...(covered ? [] : [{ name: "the account's other calendars", read: false }]),
  ];
  // A calendar with a next page held more than the limit in that time.
  const more = pages.some((page) => page.listed?.nextPageToken !== undefined);
  return { events: eventsOf(pages).toSorted((a, b) => startKey(a.start) - startKey(b.start)), calendars: [...covering, ...missed], more };
}

async function pageOf(account: ConnectedAccount, calendar: Shown, params: string, signal: AbortSignal): Promise<Page> {
  const url = `${CALENDARS}/${encodeURIComponent(calendar.id)}/events?${params}`;
  try {
    return { calendar, listed: await requestJson(account, PROVIDER, { method: "GET", url }, listSchema, signal, BAD_QUERY) };
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return { calendar, failure: error };
  }
}

/** The events of the pages that were read, each on the calendar it came from; one on two of the account's calendars is listed once. */
function eventsOf(pages: readonly Page[]): EventSummary[] {
  const seen = new Set<string>();
  const events: EventSummary[] = [];
  for (const { calendar, listed } of pages) {
    // One event Google wrote oddly is left out, not the whole list.
    for (const item of listed?.items ?? []) {
      const event = eventSchema.safeParse(item);
      const summary = event.success ? summaryOf(event.data) : undefined;
      if (summary === undefined || !event.success) {
        continue;
      }
      const key = `${event.data.iCalUID ?? event.data.id} ${JSON.stringify(summary.start)}`;
      if (!seen.has(key)) {
        seen.add(key);
        events.push({ ...summary, calendar: calendar.name });
      }
    }
  }
  return events;
}

function startKey(time: EventTime): number {
  return "at" in time ? time.at : Date.parse(`${time.day}T00:00:00Z`);
}

async function read(account: ConnectedAccount, id: string, _zone: string, signal: AbortSignal): Promise<EventView> {
  const event = await eventOf(account, id, signal);
  const summary = summaryOf(event);
  if (summary === undefined) {
    throw new CommandError({ code: "unavailable", message: "Google Calendar's answer couldn't be read." });
  }
  const guests: Guest[] = (event.attendees ?? []).flatMap((guest) =>
    guest.self === true || guest.email === undefined ? [] : [{ address: guest.email, name: guest.displayName ?? "", answer: answerOf(guest.responseStatus) }],
  );
  return { ...summary, note: event.description ?? "", organizer: event.organizer?.email ?? "", own: event.organizer?.self === true, guests };
}

/** An event by id: on the primary calendar, else on the others the account shows, as a list found it there. */
async function eventOf(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<GoogleEvent> {
  try {
    return await requestJson(account, PROVIDER, { method: "GET", url: `${GOOGLE_EVENTS}/${encodeURIComponent(id)}` }, eventSchema, signal, NOT_FOUND);
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError) || error.error.code !== "not_found") {
      throw error;
    }
    const { shown } = await shownCalendars(account, signal);
    const others = shown.slice(1, MAX_CALENDARS);
    const found = await Promise.all(
      others.map((calendar) =>
        requestJson(
          account,
          PROVIDER,
          { method: "GET", url: `${CALENDARS}/${encodeURIComponent(calendar.id)}/events/${encodeURIComponent(id)}` },
          eventSchema,
          signal,
          NOT_FOUND,
        ).catch((failure: unknown) => {
          if (signal.aborted || !(failure instanceof CommandError) || failure.error.code !== "not_found") {
            throw failure;
          }
          return undefined;
        }),
      ),
    );
    const there = found.find((event) => event !== undefined);
    if (there === undefined) {
      throw error;
    }
    return there;
  }
}

async function create(account: ConnectedAccount, event: NewEvent, signal: AbortSignal): Promise<string | undefined> {
  const body = { ...writeBody(event), ...(event.guests.length === 0 ? {} : { attendees: event.guests.map((email) => ({ email })) }) };
  const updates = event.guests.length === 0 ? "none" : "all";
  const request = { method: "POST", url: `${GOOGLE_EVENTS}?sendUpdates=${updates}`, headers: JSON_TYPE, body: JSON.stringify(body) };
  const answer = await writeOnce(account, request, signal, CUT);
  refuseReadOnly(account, answer);
  refuseFailure(answer, PROVIDER, REFUSED);
  const created = createdSchema.safeParse(parseJson(answer.text));
  return created.success ? created.data.id : undefined;
}

async function change(account: ConnectedAccount, id: string, event: EventWrite, notify: boolean, signal: AbortSignal): Promise<void> {
  const url = `${GOOGLE_EVENTS}/${encodeURIComponent(id)}?sendUpdates=${notify ? "all" : "none"}`;
  const answer = await writeOnce(account, { method: "PATCH", url, headers: JSON_TYPE, body: JSON.stringify(writeBody(event)) }, signal, CUT);
  refuseReadOnly(account, answer);
  refuseFailure(answer, PROVIDER, answer.status === 404 || answer.status === 410 ? NOT_ON_MAIN : REFUSED);
}

/** Deletes the event from the primary calendar, Google emailing its guests that it was cancelled; an event without guests emails no one. */
async function cancel(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<void> {
  const answer = await writeOnce(account, { method: "DELETE", url: `${GOOGLE_EVENTS}/${encodeURIComponent(id)}?sendUpdates=all` }, signal, CANCEL_CUT);
  refuseReadOnly(account, answer);
  refuseFailure(answer, PROVIDER, answer.status === 404 || answer.status === 410 ? NOT_ON_MAIN : REFUSED);
}

/** An account's label as an error says it: cut at 40 characters, so the message stays within an error's 200. */
function label(account: ConnectedAccount): string {
  const points = Array.from(account.label.replace(/[\s\p{Cc}\u2028\u2029]+/gu, " ").trim());
  return points.length > 40 ? `${points.slice(0, 39).join("")}…` : points.join("");
}

/**
 * Google answers 403 to a write the grant doesn't cover (its answer names the scope), and also for a rate limit or an event the person doesn't
 * organize; only the first names the account that lacks write access, with where the person turns it on.
 */
function refuseReadOnly(account: ConnectedAccount, answer: ProviderResponse): void {
  if (answer.status === 403 && /insufficient(?:Permissions| authentication scopes)|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(answer.text)) {
    throw new CommandError({
      code: "level_too_low",
      message: `${label(account)} has read access to its Google Calendar only, so nothing was added or changed.`,
      hint: "Tell the person which account, and that they can turn on \"Add and change events\" in Settings, Connectors, that account's Permissions, confirmed on their device; if it isn't offered, Connect again there.",
    });
  }
}

/** Google Calendar serving `sylo calendar`. */
export const GOOGLE_CALENDAR: CalendarClient = Object.freeze({ isId: isGoogleEventId, list, read, create, change, cancel });

/** An all-day event's times are its days, its end the day after its last, as Google keeps them; a timed one's are instants. */
function writeBody(event: EventWrite): Record<string, unknown> {
  const time = (at: number) => (event.allDay === undefined ? { dateTime: new Date(at).toISOString() } : { date: new Date(at).toISOString().slice(0, 10) });
  return {
    summary: event.title,
    start: time(event.start),
    end: time(event.end),
    ...(event.place === undefined ? {} : { location: event.place }),
    ...(event.note === undefined ? {} : { description: event.note }),
  };
}

function summaryOf(event: GoogleEvent): EventSummary | undefined {
  const start = timeOf(event.start);
  const end = timeOf(event.end);
  if (start === undefined || end === undefined) {
    return undefined;
  }
  const video = videoOf(event);
  return {
    id: event.id,
    title: event.summary ?? "",
    start,
    end,
    place: event.location ?? "",
    cancelled: event.status === "cancelled",
    ...(video === "" ? {} : { video }),
    ...(event.iCalUID === undefined ? {} : { uid: event.iCalUID }),
  };
}

/** Hosts of video calls whose links are pasted into a location or a note, and the service each is. */
const VIDEO_HOSTS: readonly (readonly [RegExp, string])[] = [
  [/(^|\.)zoom\.us$|(^|\.)zoomgov\.com$/i, "Zoom"],
  [/^meet\.google\.com$/i, "Google Meet"],
  [/^teams\.(microsoft|live)\.com$/i, "Microsoft Teams"],
  [/(^|\.)webex\.com$/i, "Webex"],
  [/(^|\.)whereby\.com$/i, "Whereby"],
  [/(^|\.)(gotomeeting|goto)\.com$/i, "GoTo Meeting"],
  [/(^|\.)bluejeans\.com$/i, "BlueJeans"],
  [/^(www\.)?facetime\.apple\.com$/i, "FaceTime"],
];

/** The video call an event holds, as its service and link: what Google attached (Meet, or a conference add-on), else a link in its place or note. */
function videoOf(event: GoogleEvent): string {
  const entry = event.conferenceData?.entryPoints?.find((point) => point.entryPointType === "video" && point.uri !== undefined);
  if (entry?.uri !== undefined) {
    const named = linkService(entry.uri);
    return `${event.conferenceData?.conferenceSolution?.name ?? named ?? "Video call"} ${entry.uri}`;
  }
  if (event.hangoutLink !== undefined) {
    return `Google Meet ${event.hangoutLink}`;
  }
  for (const text of [event.location ?? "", event.description ?? ""]) {
    for (const [link] of text.matchAll(/https:\/\/[^\s<>"')]+/g)) {
      const service = linkService(link);
      if (service !== undefined) {
        return `${service} ${link}`;
      }
    }
  }
  return "";
}

function linkService(link: string): string | undefined {
  try {
    const { hostname } = new URL(link);
    return VIDEO_HOSTS.find(([pattern]) => pattern.test(hostname))?.[1];
  } catch {
    return undefined;
  }
}

function timeOf(time: z.infer<typeof timeSchema>): EventTime | undefined {
  if (time.date !== undefined) {
    return { day: time.date };
  }
  const at = time.dateTime === undefined ? Number.NaN : Date.parse(time.dateTime);
  return Number.isFinite(at) ? { at } : undefined;
}

function answerOf(status: string | undefined): GuestAnswer {
  switch (status) {
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "tentative":
      return "tentative";
    default:
      return "none";
  }
}
