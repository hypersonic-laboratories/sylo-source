// Microsoft Graph's mail and calendar in memory, for tests of `sylo mail` and `sylo calendar` over Outlook on Node and in workerd: a mailbox and
// a default calendar per account, searched, read, drafted into, sent from, added to, changed and deleted from as Graph's own endpoints answer.
import { type FakeGmailAnswer, type FakeGmailRequest, type FakeMessage, type FakeSending, textOf } from "./fake-gmail.ts";
import { type FakeCalendarOwner, type FakeEvent, type FakeExtraCalendar, type Query, queryOf } from "./fake-google-calendar.ts";
import { base64 } from "./mime.ts";
import { instantOf, wallOf, zoneReader } from "./zoned.ts";

/** A draft or a sent message as Graph took it: the message it answers, when it does, and what it says. */
export interface FakeGraphMail {
  readonly subject: string;
  readonly id: string;
  readonly conversationId: string;
  readonly replyTo: string | undefined;
  readonly message: {
    readonly subject: string;
    readonly text: string;
    readonly to: readonly string[];
    readonly cc: readonly string[];
  };
}

/** An event created or changed as Graph took it. */
export interface FakeGraphEventWrite {
  readonly subject: string;
  readonly id: string;
  readonly body: Readonly<Record<string, unknown>>;
}

const ME = "https://graph.microsoft.com/v1.0/me";
// biome-ignore lint/security/noSecrets: Graph's error code, which only looks random.
const NOT_FOUND = "ErrorItemNotFound";
/** The link a cut list gives for its next page, which no test follows. */
const NEXT_PAGE = `${ME}/calendarView?page=2`;

interface Account {
  readonly owner: FakeCalendarOwner;
  readonly messages: Record<string, unknown>[];
  /** What is in Junk Email: listed from that folder, never by a search of the mailbox, and read by its id like any message. */
  readonly junk?: Record<string, unknown>[];
  readonly events: Record<string, unknown>[];
  readonly calendars?: { readonly calendar: FakeExtraCalendar; readonly events: Record<string, unknown>[] }[];
}

export class FakeGraph {
  readonly drafts: FakeGraphMail[] = [];
  readonly sent: FakeGraphMail[] = [];
  readonly created: FakeGraphEventWrite[] = [];
  readonly changed: FakeGraphEventWrite[] = [];
  /** The events deleted, by the account's subject and the event's id. */
  readonly deleted: { readonly subject: string; readonly id: string }[] = [];
  /** Every request, as `METHOD path`, ids written `{id}`, for checking what was asked. */
  readonly requests: string[] = [];
  /** How many empty calendars the account has besides its default one and those `addCalendar` gave it, named `Other 1` and on. */
  otherCalendars = 0;
  /** Calendars whose events a read of fails, by id, with the status. */
  readonly failing = new Map<string, number>();
  /** Whether the question of what calendars the account has is refused (the provider answers 500). */
  calendarsFail: boolean = false;
  /** What a send or an event's write does: answers, fails with a server error, or never answers until `release`. */
  writing: FakeSending = "answer";
  readonly #accounts = new Map<string, Account>();
  /** The HTML part of each message that has one: Graph gives the body as stored (HTML) unless asked for text. */
  readonly #html = new WeakMap<Record<string, unknown>, string>();
  readonly #held: (() => void)[] = [];
  #count = 0;

  /** Puts `messages` in the mailbox of `owner` (its Inbox). */
  addMail(owner: FakeCalendarOwner, ...messages: FakeMessage[]): void {
    this.#account(owner).messages.push(...messages.map((message) => this.#stored(message)));
  }

  /** Puts `messages` in the Junk Email folder of `owner`. */
  addJunk(owner: FakeCalendarOwner, ...messages: FakeMessage[]): void {
    const account = this.#account(owner);
    this.#accounts.set(owner.subject, { ...account, junk: [...(account.junk ?? []), ...messages.map((message) => this.#stored(message))] });
  }

  /** A message as Graph keeps it, its HTML part held apart for a read that asks for the body as stored. */
  #stored(message: FakeMessage): Record<string, unknown> {
    const graph = graphMessage(message);
    if (message.html !== undefined) {
      this.#html.set(graph, message.html);
    }
    return graph;
  }

  /** Puts `events` in the default calendar of `owner`. */
  addEvents(owner: FakeCalendarOwner, ...events: FakeEvent[]): void {
    this.#account(owner).events.push(...events.map((event) => graphEvent(event, owner.address)));
  }

  /** Gives `owner` a calendar besides its default one, with `events`. */
  addCalendar(owner: FakeCalendarOwner, calendar: FakeExtraCalendar, ...events: FakeEvent[]): void {
    const account = this.#account(owner);
    const calendars = account.calendars ?? [];
    calendars.push({ calendar, events: events.map((event) => graphEvent(event, owner.address)) });
    this.#accounts.set(owner.subject, { ...account, calendars });
  }

  release(): void {
    for (const answer of this.#held.splice(0)) {
      answer();
    }
  }

  readonly answer = async (request: FakeGmailRequest): Promise<FakeGmailAnswer> => {
    const rest = request.url.startsWith(`${ME}/`) ? request.url.slice(ME.length) : "";
    const path = rest.split("?")[0] ?? "";
    const params = queryOf(rest);
    const segments = path.split("/").slice(1).map(decodeURIComponent);
    const named = segments.map((segment, index) => (index === 3 && segments[2] === "attachments" ? "{file}" : segment));
    const route = `${request.method} /${named.map((segment, index) => (index === 1 ? "{id}" : segment)).join("/")}`;
    this.requests.push(route);
    const account = this.#accounts.get(request.subject) ?? { owner: { subject: request.subject, address: "" }, messages: [], events: [] };
    const id = segments[1] ?? "";
    switch (route) {
      case "GET /messages":
        return params.has("$filter") ? this.#conversation(account, request.subject, params) : this.#search(account, params);
      case "GET /mailFolders/{id}/messages":
        if (id === "drafts") {
          return this.#search({ ...account, messages: this.#draftsOf(request.subject) }, params);
        }
        return this.#folder(account, id, params);
      case "GET /messages/{id}":
        return this.#find([...account.messages, ...(account.junk ?? []), ...this.#draftsOf(request.subject)], id, (message) => {
          const html = this.#html.get(message);
          const asText = (request.headers?.prefer ?? "").includes('outlook.body-content-type="text"');
          return { status: 200, json: html === undefined || asText ? message : { ...message, body: { contentType: "html", content: html } } };
        });
      case "DELETE /messages/{id}":
        return this.#deleteDraft(id);
      case "GET /messages/{id}/attachments":
        return this.#find(account.messages, id, (message) => ({
          status: 200,
          json: { value: filesOf(message).map(({ contentBytes: _, ...listed }) => listed) },
        }));
      case "GET /messages/{id}/attachments/{file}":
        return this.#find(account.messages, id, (message) => {
          const held = filesOf(message).find((file) => file.id === segments[3]);
          return held === undefined ? failure(404, NOT_FOUND) : { status: 200, json: held };
        });
      case "POST /messages":
        return this.#draft(request, undefined);
      case "POST /messages/{id}/createReply":
        return this.#find(account.messages, id, (message) => this.#draft(request, message));
      case "PATCH /messages/{id}":
        return this.#patchDraft(request, id);
      case "POST /messages/{id}/send":
        return this.#write(() => this.#sendDraft(id));
      case "POST /sendMail":
        return this.#write(() => this.#sendMail(request));
      default:
        return this.#calendarRoute(route, request, account, id, params);
    }
  };

  /** A list of the Inbox or Junk Email: searched, or from a time when it is filtered. */
  #folder(account: Account, id: string, params: Query): FakeGmailAnswer {
    if (id !== "inbox" && id !== "junkemail") {
      return failure(404, NOT_FOUND);
    }
    const messages = id === "inbox" ? account.messages : (account.junk ?? []);
    return params.has("$filter") ? since(messages, params) : this.#search({ ...account, messages }, params);
  }

  /** A request for the account's calendars and their events, by its route. */
  #calendarRoute(route: string, request: FakeGmailRequest, account: Account, id: string, params: Query): FakeGmailAnswer | Promise<FakeGmailAnswer> {
    switch (route) {
      case "GET /calendars":
        if (this.calendarsFail) {
          return failure(500, "InternalServerError");
        }
        return { status: 200, json: { value: this.#calendarsOf(account) } };
      case "GET /calendarView":
        return this.#calendarView(
          account.events.map((event) => answered(event, request)),
          params,
        );
      case "GET /calendars/{id}/calendarView":
        return this.#otherView(account, id, params, request);
      case "GET /events/{id}":
        // An event's id is the mailbox's, so it is found on whichever of the account's calendars holds it.
        return this.#find([...account.events, ...(account.calendars ?? []).flatMap((each) => each.events)], id, (event) => ({
          status: 200,
          json: answered(event, request),
        }));
      case "POST /events":
        return this.#write(() => this.#createEvent(request, account));
      case "PATCH /events/{id}":
        return this.#find(account.events, id, (event) => this.#write(() => this.#patchEvent(request, event)));
      case "DELETE /events/{id}":
        return this.#find(account.events, id, (event) => this.#write(() => this.#deleteEvent(request, account, event)));
      default:
        return failure(400, "BadRequest");
    }
  }

  #account(owner: FakeCalendarOwner): Account {
    const account = this.#accounts.get(owner.subject) ?? { owner, messages: [], events: [] };
    this.#accounts.set(owner.subject, account);
    return account;
  }

  #find(items: readonly Record<string, unknown>[], id: string, found: (item: Record<string, unknown>) => FakeGmailAnswer | Promise<FakeGmailAnswer>) {
    if (!/^[A-Za-z0-9_=+/-]+$/.test(id)) {
      return failure(400, "ErrorInvalidIdMalformed");
    }
    const item = items.find((each) => each.id === id);
    return item === undefined ? failure(404, NOT_FOUND) : found(item);
  }

  #search(account: Account, params: Query): FakeGmailAnswer {
    const search = params.get("$search") ?? "";
    // A list with no search, newest first, as `$orderby=receivedDateTime desc` asks.
    if (!params.has("$search") && params.get("$orderby") === "receivedDateTime desc") {
      const newest = account.messages.toSorted((a, b) => String(b.receivedDateTime).localeCompare(String(a.receivedDateTime)));
      return { status: 200, json: { value: newest.slice(0, Number(params.get("$top") ?? "10")) } };
    }
    if (!/^".*"$/.test(search)) {
      return failure(400, "BadRequest");
    }
    const terms = search.slice(1, -1).replace(/\\(.)/g, "$1").toLowerCase().split(/\s+/).filter(Boolean);
    const found = account.messages.filter((message) => terms.every((term) => matches(message, term))).slice(0, Number(params.get("$top") ?? "10"));
    return { status: 200, json: { value: found } };
  }

  /** The account's saved drafts as Graph lists a message: a draft, dated by when it was made. */
  #draftsOf(subject: string): Record<string, unknown>[] {
    return this.drafts
      .filter((draft) => draft.subject === subject)
      .map((draft) => ({
        id: draft.id,
        conversationId: draft.conversationId,
        isDraft: true,
        subject: draft.message.subject,
        from: { emailAddress: { address: "" } },
        toRecipients: draft.message.to.map((address) => ({ emailAddress: { address } })),
        ccRecipients: draft.message.cc.map((address) => ({ emailAddress: { address } })),
        receivedDateTime: new Date(Date.UTC(2026, 9, 8) + Number(draft.id.replace(/\D/g, "")) * 60_000).toISOString().replace(".000Z", "Z"),
        bodyPreview: draft.message.text.slice(0, 255),
        body: { contentType: "text", content: draft.message.text },
      }));
  }

  /** `$filter=conversationId eq '...'`, the one filter Graph is asked: the conversation's messages and drafts, in no order, as Graph won't sort that list. */
  #conversation(account: Account, subject: string, params: Query): FakeGmailAnswer {
    const filter = params.get("$filter") ?? "";
    const prefix = "conversationId eq '";
    if (!filter.startsWith(prefix) || !filter.endsWith("'") || params.has("$orderby")) {
      return failure(400, "InefficientFilter");
    }
    const conversation = filter.slice(prefix.length, -1).replace(/''/g, "'");
    return { status: 200, json: { value: [...account.messages, ...this.#draftsOf(subject)].filter((each) => each.conversationId === conversation) } };
  }

  #deleteDraft(id: string): FakeGmailAnswer {
    const index = this.drafts.findIndex((each) => each.id === id);
    if (index < 0) {
      return failure(404, NOT_FOUND);
    }
    this.drafts.splice(index, 1);
    return { status: 204, json: null };
  }

  #draft(request: FakeGmailRequest, original: Record<string, unknown> | undefined): FakeGmailAnswer {
    this.#count += 1;
    const id = `draft-${this.#count}`;
    const written = original === undefined ? mailOf(JSON.parse(textOf(request.body))) : undefined;
    const message = written ?? {
      subject: `RE: ${String(original?.subject ?? "")}`,
      text: "Quoted history of the original message.",
      to: [addressOf(original?.from)],
      cc: [],
    };
    const conversationId = String(original?.conversationId ?? `conv-${id}`);
    this.drafts.push({ subject: request.subject, id, conversationId, replyTo: original === undefined ? undefined : String(original.id), message });
    return { status: 201, json: { id, conversationId, isDraft: true } };
  }

  #patchDraft(request: FakeGmailRequest, id: string): FakeGmailAnswer {
    const index = this.drafts.findIndex((each) => each.id === id);
    const draft = this.drafts[index];
    if (draft === undefined) {
      return failure(404, NOT_FOUND);
    }
    this.drafts[index] = { ...draft, message: mailOf(JSON.parse(textOf(request.body))) };
    return { status: 200, json: { id, conversationId: draft.conversationId, isDraft: true } };
  }

  #sendDraft(id: string): FakeGmailAnswer {
    const index = this.drafts.findIndex((each) => each.id === id);
    const [draft] = index < 0 ? [] : this.drafts.splice(index, 1);
    if (draft === undefined) {
      return failure(404, NOT_FOUND);
    }
    this.sent.push(draft);
    return { status: 202, json: null };
  }

  #sendMail(request: FakeGmailRequest): FakeGmailAnswer {
    const body = JSON.parse(textOf(request.body)) as { message?: unknown };
    this.#count += 1;
    this.sent.push({
      subject: request.subject,
      id: `sent-${this.#count}`,
      conversationId: `conv-${this.#count}`,
      replyTo: undefined,
      message: mailOf(body.message),
    });
    return { status: 202, json: null };
  }

  /** The events of a calendar besides the default one, or its read's failure. */
  #otherView(account: Account, id: string, params: Query, request: FakeGmailRequest): FakeGmailAnswer {
    const failed = this.failing.get(id);
    if (failed !== undefined) {
      return failure(failed, "ServiceUnavailable");
    }
    const extra = (account.calendars ?? []).find(({ calendar }) => calendar.id === id);
    return extra === undefined && !id.startsWith("other")
      ? failure(404, NOT_FOUND)
      : this.#calendarView(
          (extra?.events ?? []).map((event) => answered(event, request)),
          params,
        );
  }

  /** The account's calendars as Graph lists them: the default one, those added, then the empty others. */
  #calendarsOf(account: Account): Record<string, unknown>[] {
    return [
      { id: "default", name: "Calendar", isDefaultCalendar: true },
      ...(account.calendars ?? []).map(({ calendar }) => ({ id: calendar.id, name: calendar.name, isDefaultCalendar: false })),
      ...Array.from({ length: this.otherCalendars }, (_, at) => ({ id: `other${at}`, name: `Other ${at + 1}`, isDefaultCalendar: false })),
    ];
  }

  #calendarView(events: readonly Record<string, unknown>[], params: Query): FakeGmailAnswer {
    const from = Date.parse(params.get("startDateTime") ?? "");
    const to = Date.parse(params.get("endDateTime") ?? "");
    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return failure(400, "ErrorInvalidParameter");
    }
    const found = events.filter((event) => instant(event.start) < to && instant(event.end) > from).toSorted((a, b) => instant(a.start) - instant(b.start));
    const value = found.slice(0, Number(params.get("$top") ?? "10"));
    // Graph links the next page when it cut the list.
    return { status: 200, json: { value, ...(found.length > value.length ? { "@odata.nextLink": NEXT_PAGE } : {}) } };
  }

  #createEvent(request: FakeGmailRequest, account: Account): FakeGmailAnswer {
    const body = JSON.parse(textOf(request.body)) as Record<string, unknown>;
    this.#count += 1;
    const id = `event-${this.#count}`;
    const event = { ...body, ...writtenIn(body), id, isOrganizer: true, organizer: { emailAddress: { address: account.owner.address } } };
    account.events.push(event);
    this.created.push({ subject: request.subject, id, body });
    return { status: 201, json: event };
  }

  #patchEvent(request: FakeGmailRequest, event: Record<string, unknown>): FakeGmailAnswer {
    const body = JSON.parse(textOf(request.body)) as Record<string, unknown>;
    Object.assign(event, body, writtenIn(body));
    this.changed.push({ subject: request.subject, id: String(event.id), body });
    return { status: 200, json: event };
  }

  /** Graph takes a deleted event off the calendar, and tells its guests when the organizer deleted it. */
  #deleteEvent(request: FakeGmailRequest, account: Account, event: Record<string, unknown>): FakeGmailAnswer {
    account.events.splice(account.events.indexOf(event), 1);
    this.deleted.push({ subject: request.subject, id: String(event.id) });
    return { status: 204, json: null };
  }

  async #write(write: () => FakeGmailAnswer): Promise<FakeGmailAnswer> {
    const answer = write();
    if (this.writing === "fail") {
      return failure(503, "ServiceUnavailable");
    }
    if (this.writing === "hold") {
      await new Promise<void>((resolve) => this.#held.push(resolve));
    }
    return answer;
  }
}

/** A stored message's attachments, as Graph holds them: listed without their bytes, and each fetched whole by its id. */
function filesOf(message: Record<string, unknown>): readonly { readonly id: string; readonly contentBytes: string }[] {
  return (message.attachments ?? []) as readonly { readonly id: string; readonly contentBytes: string }[];
}

/** `$filter=receivedDateTime ge <instant>`, the one filter a folder's list is asked: its messages from then, newest first as `$orderby` asks, at most `$top`. */
function since(messages: readonly Record<string, unknown>[], params: Query): FakeGmailAnswer {
  const filter = params.get("$filter") ?? "";
  const from = filter.startsWith("receivedDateTime ge ") ? filter.slice("receivedDateTime ge ".length) : "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(from) || params.get("$orderby") !== "receivedDateTime desc") {
    return failure(400, "BadRequest");
  }
  const at = (message: Record<string, unknown>) => Date.parse(String(message.receivedDateTime));
  const found = messages.filter((message) => at(message) >= Date.parse(from)).toSorted((a, b) => at(b) - at(a));
  return { status: 200, json: { value: found.slice(0, Number(params.get("$top") ?? "10")) } };
}

function graphMessage(message: FakeMessage): Record<string, unknown> {
  const recipients = (list: string | undefined) =>
    (list ?? "")
      .split(",")
      .map((each) => each.trim())
      .filter(Boolean)
      .map(emailAddress);
  const text = message.text;
  return {
    id: message.id,
    conversationId: message.threadId,
    subject: message.subject,
    from: emailAddress(message.from),
    toRecipients: recipients(message.to),
    ccRecipients: recipients(message.cc),
    replyTo: recipients(message.replyTo),
    receivedDateTime: new Date(message.date).toISOString().replace(".000Z", "Z"),
    bodyPreview: (text ?? (message.html ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&")).replace(/\s+/g, " ").trim().slice(0, 255),
    // Graph gives text when asked; this fake gives HTML as stored when a message has no text, as a proxy that drops the header would.
    body: text === undefined ? { contentType: "html", content: message.html ?? "" } : { contentType: "text", content: text },
    hasAttachments: (message.attachments ?? []).length > 0,
    internetMessageHeaders: [message.authenticationResults ?? []].flat().map((value) => ({ name: "Authentication-Results", value })),
    attachments: (message.attachments ?? []).map((file, index) => ({
      id: `file-${index}`,
      name: file.name,
      size: file.size,
      isInline: false,
      contentType: file.type,
      contentBytes: base64(file.bytes ?? new Uint8Array()),
    })),
  };
}

/** The zones a write's times were written in, which Graph keeps as the event's own and gives back as `originalStartTimeZone` and `originalEndTimeZone`. */
function writtenIn(body: Record<string, unknown>): Record<string, unknown> {
  const zoneOf = (time: unknown) => (time as { timeZone?: string } | undefined)?.timeZone;
  return {
    ...(zoneOf(body.start) === undefined ? {} : { originalStartTimeZone: zoneOf(body.start) }),
    ...(zoneOf(body.end) === undefined ? {} : { originalEndTimeZone: zoneOf(body.end) }),
  };
}

/**
 * An event as Graph answers a read that asks for UTC (`Prefer: outlook.timezone="UTC"`): every time converted to UTC from the zone it was written
 * in, an all-day event's midnights included, so one written for Sydney starts the afternoon before in UTC.
 */
function answered(event: Record<string, unknown>, request: FakeGmailRequest): Record<string, unknown> {
  if (!/outlook\.timezone="UTC"/.test(request.headers?.prefer ?? "")) {
    return event;
  }
  const inUtc = (time: unknown) => {
    const { dateTime = "", timeZone = "UTC" } = (time ?? {}) as { dateTime?: string; timeZone?: string };
    const wall = wallOf(dateTime.slice(0, 16));
    if (timeZone === "UTC" || wall === undefined) {
      return time;
    }
    return { dateTime: `${new Date(instantOf(wall, zoneReader(timeZone))).toISOString().slice(0, 19)}.0000000`, timeZone: "UTC" };
  };
  return { ...event, start: inUtc(event.start), end: inUtc(event.end) };
}

function graphEvent(event: FakeEvent, self: string): Record<string, unknown> {
  const allDay = typeof event.start === "string";
  const zone = allDay ? (event.zone ?? "UTC") : "UTC";
  const time = (value: number | string) => ({
    dateTime: typeof value === "string" ? `${value}T00:00:00.0000000` : `${new Date(value).toISOString().slice(0, 19)}.0000000`,
    timeZone: zone,
  });
  const organizer = event.organizer ?? self;
  return {
    id: event.id,
    // biome-ignore lint/style/useNamingConvention: Graph's own field name.
    iCalUId: event.uid ?? event.id,
    subject: event.title,
    start: time(event.start),
    end: time(event.end),
    isAllDay: allDay,
    originalStartTimeZone: allDay ? (event.zoneName ?? zone) : "UTC",
    originalEndTimeZone: allDay ? (event.zoneName ?? zone) : "UTC",
    isCancelled: event.cancelled === true,
    location: { displayName: event.place ?? "" },
    bodyPreview: (event.note ?? "").slice(0, 255),
    body: { contentType: "text", content: event.note ?? "" },
    organizer: { emailAddress: { address: organizer } },
    isOrganizer: organizer === self,
    attendees: (event.guests ?? []).map((guest) => ({
      type: "required",
      status: { response: { accepted: "accepted", declined: "declined", tentative: "tentativelyAccepted", none: "none" }[guest.answer ?? "none"] },
      emailAddress: { address: guest.address, ...(guest.name === undefined ? {} : { name: guest.name }) },
    })),
  };
}

/** `Name <address>` or a bare address as Graph's `emailAddress`. */
function emailAddress(text: string): Record<string, unknown> {
  const match = text.trim().match(/^(.*)<([^>]+)>$/);
  return match === null ? { emailAddress: { address: text.trim() } } : { emailAddress: { name: (match[1] ?? "").trim(), address: match[2] } };
}

function addressOf(value: unknown): string {
  return String((value as { emailAddress?: { address?: string } } | undefined)?.emailAddress?.address ?? "");
}

function mailOf(value: unknown): FakeGraphMail["message"] {
  const message = (value ?? {}) as { subject?: string; body?: { content?: string }; toRecipients?: unknown[]; ccRecipients?: unknown[] };
  return {
    subject: message.subject ?? "",
    text: message.body?.content ?? "",
    to: (message.toRecipients ?? []).map(addressOf),
    cc: (message.ccRecipients ?? []).map(addressOf),
  };
}

function matches(message: Record<string, unknown>, term: string): boolean {
  const [operator, value] = term.includes(":") ? term.split(":", 2) : [undefined, term];
  const has = (field: unknown) =>
    JSON.stringify(field ?? "")
      .toLowerCase()
      .includes(value ?? "");
  switch (operator) {
    case undefined:
      return has(message.subject) || has(message.body) || has(message.from);
    case "from":
      return has(message.from);
    case "subject":
      return has(message.subject);
    default:
      return true;
  }
}

function instant(time: unknown): number {
  const { dateTime } = (time ?? {}) as { dateTime?: string };
  return Date.parse(`${(dateTime ?? "").slice(0, 19)}Z`);
}

function failure(status: number, code: string): FakeGmailAnswer {
  return { status, json: { error: { code, message: "The request failed." } } };
}
