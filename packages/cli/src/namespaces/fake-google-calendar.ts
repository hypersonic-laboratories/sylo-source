// Google Calendar's API v3 in memory, for tests of `sylo calendar` on Node and in workerd: a primary calendar per account, listed, read, added to,
// changed and deleted from as Google's own endpoints answer. What was created, changed and deleted is kept as sent, with whether Google was asked
// to email the guests.
import { type FakeGmailAnswer, type FakeGmailRequest, type FakeSending, textOf } from "./fake-gmail.ts";

/** An event in a fake calendar, the same for every provider's fake. */
export interface FakeEvent {
  readonly id: string;
  /** The event's iCalUID, which one event copied onto two calendars shares; its id by default. */
  readonly uid?: string;
  readonly title: string;
  /** An instant, or `YYYY-MM-DD` for an all-day event, whose end is the day after its last. */
  readonly start: number | string;
  readonly end: number | string;
  readonly place?: string;
  readonly note?: string;
  /** The organizer's address; the account itself when absent. */
  readonly organizer?: string;
  readonly guests?: readonly FakeGuest[];
  readonly cancelled?: boolean;
  /** A video call Google attached (Meet, or a conference add-on): the solution's name and the link to join. */
  readonly conference?: { readonly name: string; readonly link: string };
  readonly hangoutLink?: string;
  /** Outlook only: the IANA zone an all-day event's midnights were written in, which Graph converts a read to the zone it asks for from; UTC when absent. */
  readonly zone?: string;
  /** Outlook only: the name Graph gives that zone in `originalStartTimeZone`, such as a Windows zone's; `zone` when absent. */
  readonly zoneName?: string;
}

/** Another calendar an account shows beside its primary one: its own, or someone else's added to the list. */
export interface FakeExtraCalendar {
  readonly id: string;
  readonly name: string;
  readonly selected?: boolean;
  readonly accessRole?: string;
}

export interface FakeGuest {
  readonly address: string;
  readonly name?: string;
  readonly answer?: "accepted" | "declined" | "tentative" | "none";
}

/** The account a fake calendar is for: the subject requests come with, and its own address. */
export interface FakeCalendarOwner {
  readonly subject: string;
  readonly address: string;
}

/** A delete as Google took it: the event, and `sendUpdates`. */
export interface FakeEventDelete {
  readonly subject: string;
  readonly id: string;
  readonly sendUpdates: string | undefined;
}

/** A create or a change as Google took it: its body, and `sendUpdates`. */
export interface FakeEventWrite {
  readonly subject: string;
  readonly id: string;
  readonly sendUpdates: string | undefined;
  readonly body: Readonly<Record<string, unknown>>;
}

const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const CALENDAR_LIST = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const CALENDARS = "https://www.googleapis.com/calendar/v3/calendars/";

export class FakeGoogleCalendar {
  readonly created: FakeEventWrite[] = [];
  readonly changed: FakeEventWrite[] = [];
  readonly deleted: FakeEventDelete[] = [];
  /** Every request, as `METHOD path`, for checking what was asked. */
  readonly requests: string[] = [];
  writing: FakeSending = "answer";
  readonly #calendars = new Map<string, { owner: FakeCalendarOwner; events: Record<string, unknown>[] }>();
  readonly #extras = new Map<string, { calendar: FakeExtraCalendar; events: Record<string, unknown>[] }[]>();
  /** Calendars whose events a read of fails, by id, with the status. */
  readonly failing = new Map<string, number>();
  /** Whether the calendar list answers 403, as a grant without the calendar list's scope does. */
  listForbidden: boolean = false;
  /** Whether writes answer 403, as a read-only grant does. */
  readOnly: boolean = false;
  /** What a 403 on a write says, in place of the missing-scope answer: a rate limit's, for one. */
  forbiddenWith: string = "Request had insufficient authentication scopes.";
  readonly #held: (() => void)[] = [];
  #count = 0;

  /** Puts `events` in the primary calendar of `owner`. */
  add(owner: FakeCalendarOwner, ...events: FakeEvent[]): void {
    const calendar = this.#calendars.get(owner.subject) ?? { owner, events: [] };
    calendar.events.push(...events.map((event) => googleEvent(event, owner.address)));
    this.#calendars.set(owner.subject, calendar);
  }

  /** Shows `calendar` beside the primary calendar of `owner`, with `events`. */
  addCalendar(owner: FakeCalendarOwner, calendar: FakeExtraCalendar, ...events: FakeEvent[]): void {
    this.#extras.set(owner.subject, [
      ...(this.#extras.get(owner.subject) ?? []),
      { calendar, events: events.map((event) => googleEvent(event, owner.address)) },
    ]);
  }

  /** Lets every held write answer. */
  release(): void {
    for (const answer of this.#held.splice(0)) {
      answer();
    }
  }

  readonly answer = async (request: FakeGmailRequest): Promise<FakeGmailAnswer> => {
    if (request.url.startsWith(CALENDAR_LIST)) {
      this.requests.push(`${request.method} /calendarList`);
      return this.listForbidden ? failure(403, "Insufficient Permission") : this.#calendarList(request.subject);
    }
    const other = request.url.startsWith(CALENDARS) && !request.url.startsWith(`${CALENDARS}primary/`) ? request.url.slice(CALENDARS.length) : undefined;
    if (other !== undefined) {
      return this.#otherEvents(request, other);
    }
    if (this.readOnly && request.method !== "GET") {
      this.requests.push(`${request.method} /events`);
      return failure(403, this.forbiddenWith);
    }
    return this.#primary(request);
  };

  /** A request for the primary calendar's events. */
  async #primary(request: FakeGmailRequest): Promise<FakeGmailAnswer> {
    if (!request.url.startsWith(`${EVENTS}?`) && !request.url.startsWith(`${EVENTS}/`)) {
      this.requests.push(`${request.method} ${request.url}`);
      return failure(404, "Not Found");
    }
    const rest = request.url.slice(EVENTS.length);
    const path = rest.split("?")[0] ?? "";
    const params = queryOf(rest);
    const calendar = this.#calendars.get(request.subject) ?? { owner: { subject: request.subject, address: "" }, events: [] };
    if (path === "") {
      this.requests.push(`${request.method} /events`);
      if (request.method === "GET") {
        return this.#list(calendar.events, params);
      }
      return request.method === "POST" ? this.#write(() => this.#create(request, calendar, params)) : failure(405, "Method Not Allowed");
    }
    this.requests.push(`${request.method} /events/{id}`);
    const event = calendar.events.find((each) => each.id === decodeURIComponent(path.slice(1)));
    if (event === undefined) {
      return failure(404, "Not Found");
    }
    if (request.method === "GET") {
      return { status: 200, json: event };
    }
    if (request.method === "DELETE") {
      return this.#write(() => this.#delete(request, event, params));
    }
    return request.method === "PATCH" ? this.#write(() => this.#patch(request, event, params)) : failure(405, "Method Not Allowed");
  }

  #calendarList(subject: string): FakeGmailAnswer {
    const address = this.#calendars.get(subject)?.owner.address ?? "";
    const items = [
      { id: address, summary: address, primary: true, selected: true, accessRole: "owner" },
      ...(this.#extras.get(subject) ?? []).map(({ calendar }) => ({
        id: calendar.id,
        summary: calendar.name,
        selected: calendar.selected ?? true,
        accessRole: calendar.accessRole ?? "reader",
      })),
    ];
    return { status: 200, json: { kind: "calendar#calendarList", items } };
  }

  /** `calendars/{id}/events` or `calendars/{id}/events/{event}` of a calendar shown beside the primary one. */
  #otherEvents(request: FakeGmailRequest, rest: string): FakeGmailAnswer {
    const [id = "", , event, ...more] = (rest.split("?")[0] ?? "").split("/");
    this.requests.push(`${request.method} /calendars/${decodeURIComponent(id)}/events${event === undefined ? "" : "/{id}"}`);
    const extra = (this.#extras.get(request.subject) ?? []).find(({ calendar }) => calendar.id === decodeURIComponent(id));
    const failed = this.failing.get(decodeURIComponent(id));
    if (failed !== undefined) {
      return failure(failed, "Backend Error");
    }
    if (extra === undefined || more.length > 0 || request.method !== "GET") {
      return failure(404, "Not Found");
    }
    if (event === undefined) {
      return this.#list(extra.events, queryOf(rest));
    }
    const found = extra.events.find((each) => each.id === decodeURIComponent(event));
    return found === undefined ? failure(404, "Not Found") : { status: 200, json: found };
  }

  #list(events: readonly Record<string, unknown>[], params: Query): FakeGmailAnswer {
    const from = Date.parse(params.get("timeMin") ?? "");
    const to = Date.parse(params.get("timeMax") ?? "");
    if (!Number.isFinite(from) || !Number.isFinite(to) || params.get("singleEvents") !== "true") {
      return failure(400, "Bad Request");
    }
    const words = (params.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const found = events
      .filter((event) => event.status !== "cancelled" && startOf(event) < to && endOf(event) > from)
      .filter((event) => words.every((word) => JSON.stringify([event.summary, event.location, event.description]).toLowerCase().includes(word)))
      .toSorted((a, b) => startOf(a) - startOf(b));
    const items = found.slice(0, Number(params.get("maxResults") ?? "250"));
    // Google gives a token for the next page when it cut the list.
    return { status: 200, json: { kind: "calendar#events", items, ...(found.length > items.length ? { nextPageToken: "next-page" } : {}) } };
  }

  #create(request: FakeGmailRequest, calendar: { owner: FakeCalendarOwner; events: Record<string, unknown>[] }, params: Query): FakeGmailAnswer {
    const body = JSON.parse(textOf(request.body)) as Record<string, unknown>;
    this.#count += 1;
    const id = `created${this.#count.toString().padStart(4, "0")}`;
    const event = { ...body, id, status: "confirmed", organizer: { email: calendar.owner.address, self: true } };
    calendar.events.push(event);
    this.created.push({ subject: request.subject, id, sendUpdates: params.get("sendUpdates") ?? undefined, body });
    return { status: 200, json: event };
  }

  #patch(request: FakeGmailRequest, event: Record<string, unknown>, params: Query): FakeGmailAnswer {
    const body = JSON.parse(textOf(request.body)) as Record<string, unknown>;
    Object.assign(event, body);
    this.changed.push({ subject: request.subject, id: String(event.id), sendUpdates: params.get("sendUpdates") ?? undefined, body });
    return { status: 200, json: event };
  }

  /** Google keeps a deleted event, marked cancelled, and answers a second delete of it 410. */
  #delete(request: FakeGmailRequest, event: Record<string, unknown>, params: Query): FakeGmailAnswer {
    if (event.status === "cancelled") {
      return failure(410, "Resource has been deleted");
    }
    event.status = "cancelled";
    this.deleted.push({ subject: request.subject, id: String(event.id), sendUpdates: params.get("sendUpdates") ?? undefined });
    return { status: 204, json: null };
  }

  async #write(write: () => FakeGmailAnswer): Promise<FakeGmailAnswer> {
    const answer = write();
    if (this.writing === "fail") {
      return failure(503, "Backend Error");
    }
    if (this.writing === "hold") {
      await new Promise<void>((resolve) => this.#held.push(resolve));
    }
    return answer;
  }
}

/** A URL's query: each name's first value, decoded. */
export type Query = ReadonlyMap<string, string>;

export function queryOf(url: string): Query {
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : "";
  const decode = (text: string) => decodeURIComponent(text.replace(/[+]/g, " "));
  const values = new Map<string, string>();
  for (const pair of query.split("&").filter(Boolean)) {
    const equals = pair.includes("=") ? pair.indexOf("=") : pair.length;
    const name = decode(pair.slice(0, equals));
    if (!values.has(name)) {
      values.set(name, decode(pair.slice(equals + 1)));
    }
  }
  return values;
}

function googleEvent(event: FakeEvent, self: string): Record<string, unknown> {
  const time = (value: number | string) => (typeof value === "string" ? { date: value } : { dateTime: new Date(value).toISOString() });
  const organizer = event.organizer ?? self;
  const attendees = (event.guests ?? []).map((guest) => ({
    email: guest.address,
    ...(guest.name === undefined ? {} : { displayName: guest.name }),
    responseStatus: guest.answer === "none" || guest.answer === undefined ? "needsAction" : guest.answer,
  }));
  return {
    kind: "calendar#event",
    id: event.id,
    // biome-ignore lint/style/useNamingConvention: Google's own field name.
    iCalUID: event.uid ?? event.id,
    status: event.cancelled === true ? "cancelled" : "confirmed",
    summary: event.title,
    ...(event.place === undefined ? {} : { location: event.place }),
    ...(event.note === undefined ? {} : { description: event.note }),
    ...(event.hangoutLink === undefined ? {} : { hangoutLink: event.hangoutLink }),
    ...(event.conference === undefined
      ? {}
      : { conferenceData: { conferenceSolution: { name: event.conference.name }, entryPoints: [{ entryPointType: "video", uri: event.conference.link }] } }),
    start: time(event.start),
    end: time(event.end),
    organizer: organizer === self ? { email: self, self: true } : { email: organizer },
    // Google lists the account among an event's attendees, marked `self`, once it has guests.
    ...(attendees.length === 0 ? {} : { attendees: [...attendees, { email: self, self: true, responseStatus: "accepted" }] }),
  };
}

function startOf(event: Record<string, unknown>): number {
  return instant(event.start);
}

function endOf(event: Record<string, unknown>): number {
  return instant(event.end);
}

/** An all-day event's day as its midnight in UTC, near enough for a fake's range. */
function instant(time: unknown): number {
  const { date, dateTime } = (time ?? {}) as { date?: string; dateTime?: string };
  return date === undefined ? Date.parse(dateTime ?? "") : Date.parse(`${date}T00:00:00Z`);
}

function failure(status: number, message: string): FakeGmailAnswer {
  return { status, json: { error: { code: status, message } } };
}
