// `sylo calendar`: the person's main calendar through a connected account (commands spec, rules 141 to 144). A list and a read at `read`; adding,
// changing and cancelling an event at `act`, each proposed and then carried out from the action object alone (rules 37 and 40). Each provider's
// calendar client serves it (`CALENDAR_CLIENTS`) through the connection, whichever backend makes its calls.
import { type ActionMembers, type ActionValue, defineConsequential } from "../approval.ts";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import { CallNotSent, type ConnectedAccount, type ConnectionChoice, type ConnectionLevel, type SyloContext } from "../context.ts";
import { codePointLength, isText } from "../text.ts";
import type { CalendarClient, EventListing, EventSummary, EventTime, EventView, EventWrite } from "./calendar-client.ts";
import { GOOGLE_CALENDAR } from "./google-calendar.ts";
import { isPlainAddress } from "./mime.ts";
import { OUTLOOK_CALENDAR } from "./outlook-calendar.ts";
import { addDays, clockText, dayOf, dayText, instantOf, type WallTime, wallOf, wallTime, zoneReader } from "./zoned.ts";

const NAMESPACE = "calendar";
const MINUTE = 60_000;
const DAY = 86_400_000;
/** The most days an all-day event lasts. */
const MAX_DAYS = 366;
/** The most guests an approval names (crypto objects spec, rule 76). */
const MAX_GUESTS = 100;
const MAX_TITLE = 300;
const MAX_PLACE = 300;

/** The calendar client of each provider that serves `sylo calendar`, by the provider's id. */
const CALENDAR_CLIENTS: ReadonlyMap<string, CalendarClient> = new Map([
  ["google-calendar", GOOGLE_CALENDAR],
  ["outlook", OUTLOOK_CALENDAR],
]);

const ACCOUNT = {
  name: "account",
  type: "string",
  description: "The connected account to use, by its address; needed when several are connected.",
  maxLength: 320,
} as const;
const ZONE = {
  name: "zone",
  type: "string",
  description: "The time zone the times are in, by its IANA name, such as Europe/Lisbon; the person's own when absent.",
  maxLength: 64,
} as const;
const EVENT_ID = { name: "id", type: "string", description: "The event's id, from sylo calendar list.", required: true, maxLength: 1024 } as const;
const START_TEXT = "When it starts, on the clock of --zone: YYYY-MM-DDTHH:MM; with --all-day, its first day, YYYY-MM-DD.";
/** The most events a list gives, and so the most --limit takes. */
const MAX_EVENTS = 50;

export const calendarList = defineCommand(
  {
    namespace: NAMESPACE,
    action: "list",
    summary: "List the events in the person's calendars for some days, by start.",
    description:
      "Reads every calendar of every connected account unless --account names one, and says which it read and which it could not. Each event gives its id, title, time, place and video call link, in the person's time zone; read one in full with sylo calendar read.",
    gate: "read",
    flags: [
      { name: "from", type: "string", description: "The first day, as YYYY-MM-DD; today when absent.", maxLength: 10 },
      { name: "days", type: "integer", description: "How many days to list.", min: 1, max: 31, default: 1 },
      { name: "query", type: "string", description: "Only events with these words, such as dentist.", maxLength: 200 },
      { name: "limit", type: "integer", description: "Most events to list.", min: 1, max: MAX_EVENTS, default: 20 },
      ZONE,
      ACCOUNT,
    ],
    output: { maxChars: 8000 },
    examples: [
      { command: "sylo calendar list --from 2026-10-07", description: "Everything on Wednesday 7 October." },
      { command: "sylo calendar list --from 2026-10-12 --days 7 --query dentist", description: "The dentist, in the week from Monday 12 October." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const zone = zoneOf(call, flags.zone, "known");
    const first = flags.from === undefined ? { ...wallTime(call.ctx.clock.now(), zone.reader), hour: 0, minute: 0 } : dayOf(flags.from);
    if (first === undefined) {
      throw new CommandError({ code: "invalid_flag_value", message: "--from is a day, as YYYY-MM-DD." });
    }
    const from = instantOf(first, zone.reader);
    const to = instantOf(addDays(first, flags.days), zone.reader);
    const query = flags.query?.trim() === "" ? undefined : flags.query?.trim();
    const reads = await listings(call, flags.account, (target) => target.client.list(target.account, from, to, query, flags.limit, ownZone(call), call.signal));
    return describeListing(reads, query, flags.limit, zone, call.ctx.seen);
  },
);

/** What reading one account's calendars gave: its events and calendars, or why it was not read. */
interface AccountRead {
  readonly label: string;
  readonly listing: EventListing | undefined;
  /** Why the account was not read, in words for the person's account: set when `listing` is not. */
  readonly why: string | undefined;
  /** The refusal that was a cap of ours, where that is why the account was not read: the whole answer, when no account was read. */
  readonly capped?: CommandError;
}

/**
 * Reads every account that serves the calendar, unless `--account` names one: the person's calendars are spread over their accounts, and an
 * event is on one of them. An account that can't be read is listed with the reason, not left out, so the answer never speaks for more than it read.
 */
async function listings(call: Call<SyloContext>, account: string | undefined, read: (target: Served) => Promise<EventListing>): Promise<AccountRead[]> {
  const choices = account === undefined ? await call.ctx.connectors.accounts?.(NAMESPACE, "read", call.signal) : undefined;
  const away = choices === undefined ? [] : await mailOnly(call, choices);
  if (choices === undefined || choices.length < 2) {
    const only = await connection(call, "read", account);
    return [{ label: only.account.label, listing: await read(only), why: undefined }, ...away];
  }
  const reads = await Promise.all(choices.map((choice) => readChoice(call, choice, read)));
  // Every account refused by a cap is one answer, with its hint to stop: not the same sentence once for each account in a list that read nothing.
  const capped = reads.find((each) => each.capped !== undefined)?.capped;
  if (capped !== undefined && reads.every((each) => each.listing === undefined)) {
    throw capped;
  }
  return [...reads, ...away];
}

/**
 * The Gmail accounts the person connected whose calendar is not: an event on only that calendar is out of reach, and the list says so beside
 * what it read, as a Sylo that reads a person's mail may be taken to read the calendar of the same address.
 */
async function mailOnly(call: Call<SyloContext>, calendars: readonly ConnectionChoice[]): Promise<AccountRead[]> {
  let mail: readonly ConnectionChoice[] | undefined;
  try {
    mail = await call.ctx.connectors.accounts?.("mail", "read", call.signal);
  } catch (error) {
    if (call.signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return [];
  }
  // The same address connected twice is told apart by a number after it, which is not part of the address.
  const address = (label: string): string => label.replace(/ #\d+$/, "").toLowerCase();
  const have = new Set(calendars.map((choice) => address(choice.label)));
  const labels = new Set(
    (mail ?? []).filter((choice) => choice.provider === "gmail" && !have.has(address(choice.label))).map((choice) => address(choice.label)),
  );
  return [...labels].map((label) => ({ label, listing: undefined, why: "its calendar isn't connected, only its mail" }));
}

async function readChoice(call: Call<SyloContext>, choice: ConnectionChoice, read: (target: Served) => Promise<EventListing>): Promise<AccountRead> {
  if (choice.state !== "ready") {
    const why = choice.state === "lapsed" ? "it needs to be connected again" : "its access doesn't allow reading";
    return { label: choice.label, listing: undefined, why };
  }
  try {
    const target = served(await call.ctx.connectors.connection({ namespace: NAMESPACE, level: "read", connection: choice.id }, call.signal));
    return { label: choice.label, listing: await read(target), why: undefined };
  } catch (error) {
    if (call.signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return {
      label: choice.label,
      listing: undefined,
      why: error.error.message,
      ...(error instanceof CallNotSent && error.error.code === "limit_reached" ? { capped: error } : {}),
    };
  }
}

/**
 * The answer to a list: the events of every calendar that was read, which calendars those were, and which were not. Whenever one was not read the
 * answer says it speaks only for those, since an event missing from a partial read is not an event that isn't there.
 */
function describeListing(reads: readonly AccountRead[], query: string | undefined, limit: number, zone: Zone, heard?: SyloContext["seen"]): string {
  const several = reads.length > 1;
  const events = reads
    .flatMap((each) => (each.listing?.events ?? []).map((event) => ({ event, label: each.label })))
    .toSorted((a, b) => startKey(a.event.start, zone.reader) - startKey(b.event.start, zone.reader));
  // The same meeting on two accounts is one event, known by the provider's id of it and its start.
  const seen = new Set<string>();
  const deduped = events.filter(({ event }) => {
    if (event.uid === undefined) {
      return true;
    }
    const key = `${event.uid} ${startKey(event.start, zone.reader)}`;
    const first = !seen.has(key);
    seen.add(key);
    return first;
  });
  const shown = deduped.slice(0, limit);
  for (const { event } of shown) {
    heard?.({ kind: "event", id: event.id, thread: titleText(event.title), text: eventText(event, zone.reader) });
  }
  const calendars = reads.flatMap((each) => (each.listing?.calendars ?? []).map((calendar) => ({ ...calendar, label: each.label })));
  const namesOf = (isRead: boolean) =>
    calendars
      .filter((calendar) => calendar.read === isRead)
      .map((calendar) => (several ? `${oneLine(calendar.name, 80)} (${calendar.label})` : oneLine(calendar.name, 80)));
  const missed = [...namesOf(false), ...reads.filter((each) => each.listing === undefined).map((each) => `${each.label} (${each.why ?? "not read"})`)];
  const read = namesOf(true);
  // One calendar of one account, all read, is the whole story already; anything else says what it covered.
  const plain = !several && read.length <= 1 && missed.length === 0;
  const head = [
    `Times in ${zone.name}.`,
    ...(plain ? [] : [`Read: ${read.length === 0 ? "nothing" : read.join(", ")}.`]),
    ...(missed.length === 0 ? [] : [`Not read: ${missed.join(", ")}.`]),
  ];
  const caution =
    missed.length === 0
      ? []
      : [
          "Some calendars were not read, so an event missing from this list may still exist: say which were read and don't tell the person an event isn't there.",
        ];
  const more = notListed(reads, limit, deduped.length - shown.length);
  if (shown.length === 0) {
    const none = query === undefined ? "No events in that time" : "No events with those words in that time";
    return plain && more.length === 0 ? `${none}.` : [...head, `${none} on the calendars read.`, ...more, ...caution].join("\n");
  }
  const where = several || read.length > 1;
  return [
    head.join("\n"),
    ...shown.map(({ event, label }, index) => describeSummary(event, index, zone.reader, where ? onText(event, label, several) : "")),
    ...more,
    ...caution,
  ].join("\n\n");
}

/**
 * The line that says the list is not every event in that time, or none. An account that stopped at its limit holds events no count here has, so
 * then the list says it was cut, not how many it left out; otherwise it counts the events found past --limit.
 */
function notListed(reads: readonly AccountRead[], limit: number, hidden: number): string[] {
  if (reads.some((each) => each.listing?.more === true)) {
    const raise = limit < MAX_EVENTS ? `raise --limit (at most ${MAX_EVENTS}) or list a shorter time` : "list a shorter time";
    return [`The list stopped at its limit, so more events may be in that time; ${raise}.`];
  }
  return hidden > 0 ? [`${hidden} more events were found and not listed; list a shorter time to see them.`] : [];
}

/** The calendar an event is on, with its account when several accounts are read. */
function onText(event: EventSummary, label: string, several: boolean): string {
  const calendar = event.calendar ?? "";
  return several ? `${calendar} (${label})` : calendar;
}

/** When an event starts as an instant, an all-day one at its day's midnight on the person's clock, so it sorts before that day's timed events. */
function startKey(time: EventTime, zone: Intl.DateTimeFormat): number {
  if ("at" in time) {
    return time.at;
  }
  const day = dayOf(time.day);
  return day === undefined ? 0 : instantOf(day, zone);
}

export const calendarRead = defineCommand(
  {
    namespace: NAMESPACE,
    action: "read",
    summary: "Read one event: its time, place, organizer, guests and note.",
    gate: "read",
    flags: [EVENT_ID, ZONE, ACCOUNT],
    output: { maxChars: 8000, paged: true },
    examples: [{ command: "sylo calendar read --id event0001", description: "Read an event from sylo calendar list." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const id = eventId(flags.id);
    const zone = zoneOf(call, flags.zone, "known");
    const { account, client } = await connection(call, "read", flags.account);
    const event = await client.read(account, clientId(client, id), ownZone(call), call.signal);
    // the people on it are part of what the run read: "Standup with Sam" is about the event, so Sam is a name its source holds
    const people = [event.organizer, ...event.guests.map((guest) => guestName(guest.address, guest.name))].filter((each) => each.trim() !== "");
    call.ctx.seen?.({
      kind: "event",
      id: event.id,
      thread: titleText(event.title),
      text: `${eventText(event, zone.reader)}.${people.length === 0 ? "" : ` With ${people.join(", ")}.`}\n${event.note}`,
    });
    const head = [
      `Title: ${titleText(event.title)}`,
      `When: ${whenText(event.start, event.end, zone.reader, true)} (${zone.name})`,
      ...optionalLine("Where", event.place),
      ...optionalLine("Video call", event.video ?? ""),
      ...optionalLine("Organizer", event.own ? `${oneLine(event.organizer, 320)} (the person)` : event.organizer),
      ...optionalLine("Guests", event.guests.map((guest) => `${guestName(guest.address, guest.name)} (${ANSWERS[guest.answer]})`).join(", ")),
      ...(event.cancelled ? ["Status: cancelled"] : []),
      `Id: ${event.id}`,
    ];
    const note = event.note.replace(/\r\n?/g, "\n").trim();
    return `${head.join("\n")}\n\n${note === "" ? "The event has no note." : note}`;
  },
);

export const calendarAdd = defineConsequential(
  {
    namespace: NAMESPACE,
    action: "add",
    summary: "Add an event to the person's calendar.",
    description: "Each --guest gets an invitation by email from the calendar, and the result names them.",
    gate: "consequential",
    flags: [
      { name: "title", type: "string", description: "The event's title, on one line.", required: true, maxLength: MAX_TITLE },
      { name: "start", type: "string", description: START_TEXT, required: true, maxLength: 16 },
      { name: "minutes", type: "integer", description: "How long it lasts; an hour when absent.", min: 1, max: 10080 },
      { name: "all-day", type: "boolean", description: "An all-day event, with no time of day." },
      { name: "days", type: "integer", description: "How many days an all-day event lasts; one when absent.", min: 1, max: MAX_DAYS },
      { name: "place", type: "string", description: "Where it is, on one line.", maxLength: MAX_PLACE },
      { name: "note", type: "string", description: "A note to keep with it.", maxLength: 4000 },
      { name: "guest", type: "string", description: "A guest's email address, such as ana@example.com.", maxLength: 254, maxItems: 50 },
      ZONE,
      ACCOUNT,
    ],
    output: { maxChars: 600 },
    examples: [
      { command: 'sylo calendar add --title Dentist --start 2026-10-14T09:30 --minutes 45 --place "Rua Augusta 1"', description: "A visit on Wednesday." },
      {
        command: 'sylo calendar add --title "Project review" --start 2026-10-15T15:00 --guest ana@example.com --guest bo@example.com',
        description: "An hour with Ana and Bo, who are invited.",
      },
      { command: 'sylo calendar add --title "Lisbon trip" --start 2026-10-19 --all-day --days 3', description: "Monday to Wednesday, all day." },
    ],
  },
  {
    // Built from the flags alone and the account they name; nothing is sent.
    propose: async (flags, call: Call<SyloContext>) => {
      const { start, end } = flags["all-day"] ? allDayOf(flags.start, flags.days, flags.minutes) : timedOf(call, flags);
      checkLine(flags.title, "--title");
      if (flags.place !== undefined) {
        checkLine(flags.place, "--place");
      }
      checkGuests(flags.guest);
      const { account } = await connection(call, "act", flags.account);
      // The object says the event's kind, so a timed event from one 00:00 UTC to the next stays timed (crypto objects spec, rule 76).
      const members: Record<string, ActionValue> = { title: flags.title, start, end, all_day: flags["all-day"] === true };
      if (flags.place !== undefined) {
        members.place = flags.place;
      }
      if (flags.note !== undefined && flags.note.trim() !== "") {
        members.note = flags.note;
      }
      if (flags.guest.length > 0) {
        members.attendees = flags.guest;
        members.notify = true;
      }
      // Guests get an invitation by email, which is a message to other people: it is counted and told as one (rule 37).
      return { kind: "event", members, connection: account.id, ...(flags.guest.length > 0 ? { toOthers: true as const } : {}) };
    },
    // Built from the approved object alone (commands spec, rule 40), through exactly the account it names, which must still allow `act`.
    carryOut: async (action, call) => {
      const event = approvedEvent(action.members);
      // The object passed this command's own proposal, which never names a target or a guest that isn't a plain address.
      if (event.target !== undefined || !event.guests.every(isPlainAddress)) {
        throw new Error("an approved event to add isn't one this command proposed");
      }
      const { account, client } = await approvedConnection(call.ctx, action.connection, call.signal);
      const zone = zoneOf({ ctx: call.ctx }, undefined, "known");
      const written = isAllDay(event) ? { ...event, allDay: { zone: zone.name } } : event;
      const id = await client.create(account, written, call.signal);
      const which = id === undefined ? "" : ` (event ${id})`;
      const invited = event.guests.length === 0 ? "" : ` Invitations went to ${event.guests.join(", ")}.`;
      return `Added "${event.title}" to ${account.label}'s calendar, ${writtenText(written, zone)}${which}.${invited}`;
    },
  },
);

export const calendarChange = defineConsequential(
  {
    namespace: NAMESPACE,
    action: "change",
    summary: "Change an event the person organizes: its title, start, length, place or note.",
    description:
      "Its guests stay as they are and are told of the change by the calendar, and the result names them. An all-day event stays all day: give its --start as a day and its length in --days.",
    gate: "consequential",
    flags: [
      EVENT_ID,
      { name: "title", type: "string", description: "Its new title, on one line.", maxLength: MAX_TITLE },
      {
        name: "start",
        type: "string",
        description: "Its new start, on the clock of --zone: YYYY-MM-DDTHH:MM; an all-day event's first day, YYYY-MM-DD.",
        maxLength: 16,
      },
      { name: "minutes", type: "integer", description: "How long it now lasts.", min: 1, max: 10080 },
      { name: "days", type: "integer", description: "How many days an all-day event now lasts.", min: 1, max: MAX_DAYS },
      { name: "place", type: "string", description: "Its new place, on one line.", maxLength: MAX_PLACE },
      { name: "note", type: "string", description: "Its new note, in place of the old one.", maxLength: 4000 },
      ZONE,
      ACCOUNT,
    ],
    output: { maxChars: 600 },
    examples: [
      { command: "sylo calendar change --id event0001 --start 2026-10-14T10:00", description: "Move that event to ten o'clock." },
      { command: "sylo calendar change --id event0002 --start 2026-10-20 --days 2", description: "Move an all-day event to two days from Tuesday 20 October." },
    ],
  },
  {
    // Built from the flags and the event as the account has it now, read to check it can be changed; nothing is sent.
    propose: async (flags, call: Call<SyloContext>) => {
      const id = eventId(flags.id);
      if ([flags.title, flags.start, flags.minutes, flags.days, flags.place, flags.note].every((value) => value === undefined)) {
        throw new CommandError({ code: "invalid_flag_value", message: "sylo calendar change needs at least one change besides --id." });
      }
      if (flags.title !== undefined) {
        checkLine(flags.title, "--title");
      }
      if (flags.place !== undefined) {
        checkLine(flags.place, "--place");
      }
      // A day is an all-day event's start and a time a timed one's: the shape is checked here, and against the event once it is read.
      const newDay = flags.start === undefined ? undefined : dayOf(flags.start);
      const newStart = flags.start === undefined || newDay !== undefined ? undefined : startOf(flags.start, zoneOf(call, flags.zone, "needed").reader);
      const { account, client } = await connection(call, "act", flags.account);
      const current = changeable(await client.read(account, clientId(client, id), ownZone(call), call.signal));
      const title = flags.title ?? current.title;
      if (!isText(title, 1000)) {
        throw new CommandError({ code: "invalid_flag_value", message: "That event's title can't go on an approval: give it one with --title." });
      }
      const { start, end } = current.allDay ? newDays(current, newDay, flags) : newTimes(current, newStart, flags);
      const members: Record<string, ActionValue> = { title, start, end, all_day: current.allDay, target: current.id };
      if (flags.place !== undefined) {
        members.place = flags.place;
      }
      if (flags.note !== undefined && flags.note.trim() !== "") {
        members.note = flags.note;
      }
      if (current.guests.length > 0) {
        members.attendees = current.guests;
        members.notify = true;
      }
      // Its guests are told of the change, a message to other people: it is counted and told as one (rule 37).
      return { kind: "event", members, connection: account.id, ...(current.guests.length > 0 ? { toOthers: true as const } : {}) };
    },
    // Built from the approved object alone (commands spec, rule 40): the event it names, its guests still exactly the ones the person saw.
    carryOut: async (action, call) => {
      const event = approvedEvent(action.members);
      if (event.target === undefined) {
        throw new Error("an approved change names no event");
      }
      const { account, client } = await approvedConnection(call.ctx, action.connection, call.signal);
      const now = await client.read(account, event.target, ownZone(call), call.signal);
      let current: Changeable;
      try {
        current = changeable(now);
      } catch (error) {
        throw new CommandError(MOVED, { cause: error });
      }
      // The event keeps the kind it was proposed for; an object made before `all_day` has only its times to say it.
      const kindChanged = event.marked === undefined ? current.allDay && !wholeDays(event) : event.marked !== current.allDay;
      if (!sameGuests(current.guests, event.guests) || kindChanged) {
        throw new CommandError(MOVED);
      }
      const zone = zoneOf({ ctx: call.ctx }, undefined, "known");
      const written = current.allDay ? { ...event, allDay: { zone: zone.name } } : event;
      await client.change(account, event.target, written, event.guests.length > 0, call.signal);
      const told = event.guests.length === 0 ? "" : ` ${event.guests.join(", ")} ${event.guests.length === 1 ? "was" : "were"} told of the change.`;
      return `Changed "${event.title}" on ${account.label}'s calendar: now ${writtenText(written, zone)}.${told}`;
    },
  },
);

export const calendarCancel = defineConsequential(
  {
    namespace: NAMESPACE,
    action: "cancel",
    summary: "Cancel an event the person organizes, taking it off their calendar.",
    description: "The calendar tells its guests it was cancelled, and the result names them.",
    gate: "consequential",
    flags: [EVENT_ID, ACCOUNT],
    output: { maxChars: 2000 },
    examples: [{ command: "sylo calendar cancel --id event0001", description: "Cancel that event." }],
  },
  {
    // Built from the event as the account has it now, read to check it can be cancelled and whom that tells; nothing is sent.
    propose: async (flags, call: Call<SyloContext>) => {
      const id = eventId(flags.id);
      const { account, client } = await connection(call, "act", flags.account);
      const current = cancellable(await client.read(account, clientId(client, id), ownZone(call), call.signal));
      // Its guests are told it was cancelled, a message to other people: it is counted and told as one (rule 37), and held to rule 72's recipients by
      // `reaches`, as the delete's object names no one.
      return {
        kind: "delete",
        members: { what: "event", items: [current.id] },
        connection: account.id,
        ...(current.guests.length > 0 ? { toOthers: true as const, reaches: current.guests } : {}),
      };
    },
    // Built from the object alone (commands spec, rule 40): the event it names, read again to say whom the calendar told.
    carryOut: async (action, call) => {
      const { what, items } = action.members;
      const [id] = Array.isArray(items) ? items : [];
      if (what !== "event" || !Array.isArray(items) || items.length !== 1 || typeof id !== "string") {
        throw new Error("an approved cancel isn't one this command proposed");
      }
      const { account, client } = await approvedConnection(call.ctx, action.connection, call.signal);
      const current = cancellable(await client.read(account, id, ownZone(call), call.signal));
      await client.cancel(account, id, call.signal);
      const zone = zoneOf({ ctx: call.ctx }, undefined, "known");
      const when =
        "at" in current.start
          ? `${whenText(current.start, current.end, zone.reader, true)} (${zone.name})`
          : whenText(current.start, current.end, zone.reader, true);
      const told = current.guests.length === 0 ? "" : ` ${current.guests.join(", ")} ${current.guests.length === 1 ? "was" : "were"} told it was cancelled.`;
      return `Cancelled "${titleText(current.title)}" on ${account.label}'s calendar, ${when}.${told}`;
    },
  },
);

export const CALENDAR: Namespace<SyloContext> = defineNamespace({ name: NAMESPACE, summary: "Events." }, [
  calendarList,
  calendarRead,
  calendarAdd,
  calendarChange,
  calendarCancel,
]);

const MOVED = {
  code: "not_allowed",
  message: "The event changed after the person approved this, so nothing was changed.",
  hint: "Read it again with sylo calendar read, then propose the change again.",
};

const ANSWERS = { accepted: "accepted", declined: "declined", tentative: "maybe", none: "no answer" } as const;

/** An account and its provider's calendar client. */
interface Served {
  readonly account: ConnectedAccount;
  readonly client: CalendarClient;
}

interface Zone {
  readonly name: string;
  readonly reader: Intl.DateTimeFormat;
}

/** An event as an approved object says it, its guests those the provider invites or tells, and the event it changes when it does. */
interface ApprovedEvent extends EventWrite {
  readonly guests: readonly string[];
  readonly target: string | undefined;
  /** The object's `all_day`: whether it is an all-day event; undefined for an object proposed before the member existed. */
  readonly marked: boolean | undefined;
}

/** An event that can be changed from here: the account organizes it and it isn't cancelled. An all-day event's times are its days' 00:00 UTC. */
interface Changeable {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  readonly guests: readonly string[];
}

/** The account a handler acts through (commands spec, rule 45), by the label `--account` names, with its provider's calendar client. */
async function connection(call: Call<SyloContext>, level: ConnectionLevel, account: string | undefined): Promise<Served> {
  const wanted = account === undefined ? { namespace: NAMESPACE, level } : { namespace: NAMESPACE, level, account };
  try {
    return served(await call.ctx.connectors.connection(wanted, call.signal));
  } catch (error) {
    throw withoutCalendar(error, call);
  }
}

/**
 * A look at the calendar, or a change to it, with no account of theirs connected for it: the refusal says so and the reply that answers them ends with the
 * Google Calendar card (client protocol, rule 291). An account that is connected but lapsed, or one that isn't there, which `--account` names, keeps the
 * refusal it had.
 */
function withoutCalendar(error: unknown, call: Call<SyloContext>): unknown {
  if (!(error instanceof CommandError) || error.error.code !== "not_connected" || error.error.hint !== undefined) {
    return error;
  }
  call.manuals?.owe("google-calendar");
  return new CommandError({
    code: "not_connected",
    message: "Their calendar isn't connected, so there is nothing to look at or change.",
    hint: "A Connect Google Calendar button follows your words by itself.",
  });
}

async function approvedConnection(ctx: SyloContext, id: string, signal: AbortSignal): Promise<Served> {
  return served(await ctx.connectors.connection({ namespace: NAMESPACE, level: "act", connection: id }, signal));
}

function served(account: ConnectedAccount): Served {
  const client = CALENDAR_CLIENTS.get(account.provider);
  if (client === undefined) {
    throw new CommandError({ code: "not_allowed", message: "sylo calendar doesn't work with this account's provider yet." });
  }
  return { account, client };
}

/**
 * The zone times are read and written in: `--zone`, else the person's own. A list or a read falls back to UTC and says so; writing an event
 * needs a known zone, as a time read in the wrong one lands an event hours off.
 */
function zoneOf(call: { readonly ctx: SyloContext }, flag: string | undefined, need: "known" | "needed"): Zone {
  const name = flag ?? call.ctx.clock.zone?.() ?? (need === "known" ? "UTC" : undefined);
  if (name === undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The person's time zone isn't known yet, so the time can't be placed.",
      hint: "Give --zone, such as Europe/Lisbon; ask the person if you don't know it.",
    });
  }
  return { name, reader: zoneReader(name) };
}

/** The person's own zone, UTC when none is known: where an all-day event a provider can't place in its own zone has its days, and writes them. */
function ownZone(call: { readonly ctx: SyloContext }): string {
  return zoneOf(call, undefined, "known").name;
}

function startOf(text: string, zone: Intl.DateTimeFormat): number {
  const wall = wallOf(text);
  if (wall === undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--start is a time, as YYYY-MM-DDTHH:MM, such as 2026-10-14T09:30.",
      ...(dayOf(text) === undefined ? {} : { hint: "For an all-day event, give --all-day with the day." }),
    });
  }
  return instantOf(wall, zone);
}

/** A timed event's instants: `--start` on the clock of the zone, which must be known, and `--minutes` (an hour when absent). */
function timedOf(
  call: Call<SyloContext>,
  flags: { readonly start: string; readonly minutes: number | undefined; readonly days: number | undefined; readonly zone: string | undefined },
): { readonly start: number; readonly end: number } {
  if (flags.days !== undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "--days is the length of an all-day event, with --all-day; a timed one takes --minutes." });
  }
  const start = startOf(flags.start, zoneOf(call, flags.zone, "needed").reader);
  return { start, end: start + (flags.minutes ?? 60) * MINUTE };
}

/** An all-day event's times: 00:00 UTC of its first day and of the day after its last, whatever the zone, so they say its days alone. */
function allDayOf(text: string, days: number | undefined, minutes: number | undefined): { readonly start: number; readonly end: number } {
  if (minutes !== undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "--minutes is the length of a timed event; an all-day one takes --days." });
  }
  const first = dayOf(text);
  if (first === undefined) {
    throw new CommandError({ code: "invalid_flag_value", message: "--start of an all-day event is its first day, as YYYY-MM-DD, such as 2026-10-14." });
  }
  const start = Date.UTC(first.year, first.month - 1, first.day);
  return { start, end: start + (days ?? 1) * DAY };
}

/** A timed event's new times: a new start keeps its length unless `--minutes` gives one. */
function newTimes(
  current: Changeable,
  newStart: number | undefined,
  flags: { readonly start: string | undefined; readonly minutes: number | undefined; readonly days: number | undefined },
): { readonly start: number; readonly end: number } {
  if (flags.days !== undefined || (flags.start !== undefined && newStart === undefined)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That event has a time of day: give --start as YYYY-MM-DDTHH:MM and its length in --minutes.",
    });
  }
  const start = newStart ?? current.start;
  return { start, end: start + (flags.minutes === undefined ? current.end - current.start : flags.minutes * MINUTE) };
}

/** An all-day event's new days: a new first day keeps its length unless `--days` gives one. */
function newDays(
  current: Changeable,
  newDay: WallTime | undefined,
  flags: { readonly start: string | undefined; readonly minutes: number | undefined; readonly days: number | undefined },
): { readonly start: number; readonly end: number } {
  if (flags.minutes !== undefined || (flags.start !== undefined && newDay === undefined)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "That event is all day: give --start as its first day, YYYY-MM-DD, and its length in --days.",
    });
  }
  const start = newDay === undefined ? current.start : Date.UTC(newDay.year, newDay.month - 1, newDay.day);
  return { start, end: start + (flags.days === undefined ? current.end - current.start : flags.days * DAY) };
}

/** Whether an approved event is all day: as its object says, or, for one proposed before `all_day` existed, by both times being 00:00 UTC (rule 142). */
function isAllDay(event: ApprovedEvent): boolean {
  return event.marked ?? wholeDays(event);
}

/** Whether an event's times are both 00:00 UTC, as an all-day event's are. */
function wholeDays(event: Pick<EventWrite, "start" | "end">): boolean {
  return event.start % DAY === 0 && event.end % DAY === 0;
}

/** An all-day event's day as `YYYY-MM-DD`, from its 00:00 UTC. */
function dayAt(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

function checkLine(text: string, flag: "--title" | "--place"): void {
  if (!isText(text, 1000)) {
    throw new CommandError({ code: "invalid_flag_value", message: `${flag} is one line of text.` });
  }
}

function checkGuests(guests: readonly string[]): void {
  if (!guests.every(isPlainAddress)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--guest takes one plain email address each time, such as ana@example.com.",
      hint: "Give each guest as its own flag, without a name, quotes or angle brackets.",
    });
  }
  if (new Set(guests).size !== guests.length) {
    throw new CommandError({ code: "invalid_flag_value", message: "--guest names the same address twice." });
  }
}

/** An event id no provider's client could take is refused before any account is asked for. */
function eventId(id: string): string {
  if (![...CALENDAR_CLIENTS.values()].some((client) => client.isId(id))) {
    throw badId();
  }
  return id;
}

function clientId(client: CalendarClient, id: string): string {
  if (!client.isId(id)) {
    throw badId();
  }
  return id;
}

function badId(): CommandError {
  return new CommandError({ code: "invalid_flag_value", message: "--id isn't an event id.", hint: "Take an id from sylo calendar list." });
}

/** `event` as a change may set it, or a refusal in our own words. */
function changeable(event: EventView): Changeable {
  if (event.cancelled) {
    throw new CommandError({ code: "not_allowed", message: "That event was cancelled." });
  }
  if (!event.own) {
    throw new CommandError({
      code: "not_allowed",
      message: "Only the event's organizer can change it.",
      hint: "The person can answer the invitation in their calendar.",
    });
  }
  const times = timesOf(event.start, event.end);
  if (times === undefined) {
    throw new CommandError({ code: "not_allowed", message: "That event's times can't be read, so it can't be changed from here." });
  }
  const guests = [...new Set(event.guests.map((guest) => guest.address))];
  if (guests.length > MAX_GUESTS) {
    throw new CommandError({ code: "limit_reached", message: `That event has more than ${MAX_GUESTS} guests, more than an approval names.` });
  }
  if (!guests.every((guest) => isText(guest, 320))) {
    throw new CommandError({ code: "not_allowed", message: "That event's guests can't all be named on an approval." });
  }
  return { id: event.id, title: event.title, ...times, guests };
}

/** An event's times as instants, an all-day one's as its days' 00:00 UTC; undefined for one whose start and end are of two kinds or not real days. */
function timesOf(start: EventTime, end: EventTime): { readonly start: number; readonly end: number; readonly allDay: boolean } | undefined {
  if ("at" in start && "at" in end) {
    return { start: start.at, end: end.at, allDay: false };
  }
  const first = "day" in start ? dayOf(start.day) : undefined;
  const after = "day" in end ? dayOf(end.day) : undefined;
  if (first === undefined || after === undefined) {
    return undefined;
  }
  const from = Date.UTC(first.year, first.month - 1, first.day);
  const to = Date.UTC(after.year, after.month - 1, after.day);
  return to > from ? { start: from, end: to, allDay: true } : undefined;
}

/** An event that can be cancelled from here: the account organizes it and it isn't cancelled already; its guests are those the calendar tells. */
function cancellable(event: EventView): Omit<EventView, "guests"> & { readonly guests: readonly string[] } {
  if (event.cancelled) {
    throw new CommandError({ code: "not_allowed", message: "That event is cancelled already." });
  }
  if (!event.own) {
    throw new CommandError({
      code: "not_allowed",
      message: "Only the event's organizer can cancel it.",
      hint: "The person can decline the invitation in their calendar.",
    });
  }
  return { ...event, guests: [...new Set(event.guests.map((guest) => guest.address))] };
}

function sameGuests(now: readonly string[], approved: readonly string[]): boolean {
  const named = new Set(approved);
  return now.length === approved.length && now.every((guest) => named.has(guest));
}

/** The approved object's members as an event: what the person read on their device, and nothing else. */
function approvedEvent(members: ActionMembers): ApprovedEvent {
  const { title, start, end, place, note, target, all_day: marked } = members;
  const guests = Array.isArray(members.attendees) ? members.attendees.filter((guest): guest is string => typeof guest === "string") : [];
  const notified = members.notify === true;
  // The object passed the crypto core and this command's own proposal, so this fails only on a bug: nothing is sent then.
  const valid =
    typeof title === "string" &&
    typeof start === "number" &&
    typeof end === "number" &&
    end > start &&
    (place === undefined || typeof place === "string") &&
    (note === undefined || typeof note === "string") &&
    (target === undefined || typeof target === "string") &&
    (marked === undefined || marked === false || (marked === true && wholeDays({ start, end }))) &&
    notified === guests.length > 0;
  if (!valid) {
    throw new Error("an approved event isn't one this command proposed");
  }
  return { title, start, end, place, note, guests, target, marked };
}

/** An event's words as a routine that only looks cites them: its title, when and where, the lines the model reads. */
function eventText(event: EventSummary, zone: Intl.DateTimeFormat): string {
  return [titleText(event.title), whenText(event.start, event.end, zone, false), ...(event.place.trim() === "" ? [] : [oneLine(event.place, MAX_PLACE)])].join(
    ". ",
  );
}

function describeSummary(event: EventSummary, index: number, zone: Intl.DateTimeFormat, calendar: string): string {
  const lines = [
    `${index + 1}. ${titleText(event.title)}${event.cancelled ? " (cancelled)" : ""}`,
    `   ${whenText(event.start, event.end, zone, false)}`,
    ...(event.place.trim() === "" ? [] : [`   At ${oneLine(event.place, MAX_PLACE)}`]),
    ...(event.video === undefined ? [] : [`   Video call: ${oneLine(event.video, 400)}`]),
    ...(calendar === "" ? [] : [`   On ${oneLine(calendar, 160)}`]),
    `   Id ${event.id}`,
  ];
  return lines.join("\n");
}

/** `Wed 14 Oct, 09:30 to 10:15`, `Wed 14 Oct, 22:00 to Thu 15 Oct, 01:00`, or `Wed 14 Oct to Fri 16 Oct, all day`. */
function whenText(start: EventTime, end: EventTime, zone: Intl.DateTimeFormat, withYear: boolean): string {
  if ("day" in start) {
    const first = dayOf(start.day);
    const after = "day" in end ? dayOf(end.day) : undefined;
    if (first === undefined) {
      return "date unknown";
    }
    const last = after === undefined ? first : addDays(after, -1);
    const sameDay = last.year === first.year && last.month === first.month && last.day <= first.day;
    return sameDay ? `${dayText(first, withYear)}, all day` : `${dayText(first, withYear)} to ${dayText(last, withYear)}, all day`;
  }
  const from = wallTime(start.at, zone);
  if ("day" in end) {
    return `${dayText(from, withYear)}, ${clockText(from)}`;
  }
  const to = wallTime(end.at, zone);
  const sameDay = from.year === to.year && from.month === to.month && from.day === to.day;
  return sameDay
    ? `${dayText(from, withYear)}, ${clockText(from)} to ${clockText(to)}`
    : `${dayText(from, withYear)}, ${clockText(from)} to ${dayText(to, withYear)}, ${clockText(to)}`;
}

/** When an event written is, on the person's clock: an all-day one by its days alone, which no zone moves. */
function writtenText(event: EventWrite, zone: Zone): string {
  if (event.allDay !== undefined) {
    return whenText({ day: dayAt(event.start) }, { day: dayAt(event.end) }, zone.reader, true);
  }
  return `${whenText({ at: event.start }, { at: event.end }, zone.reader, true)} (${zone.name})`;
}

function titleText(title: string): string {
  const text = oneLine(title, MAX_TITLE);
  return text === "" ? "(no title)" : text;
}

function guestName(address: string, name: string): string {
  const shown = oneLine(name, 200);
  return shown === "" || shown === address ? oneLine(address, 320) : `${shown} <${oneLine(address, 320)}>`;
}

function optionalLine(name: string, value: string): string[] {
  const text = oneLine(value, 2000);
  return text === "" ? [] : [`${name}: ${text}`];
}

/** Outside content on one line: runs of spaces and control characters become one space, cut at `max` code points. */
function oneLine(text: string, max: number): string {
  const line = text.replace(/[\s\p{Cc}\u2028\u2029]+/gu, " ").trim();
  return codePointLength(line) <= max
    ? line
    : `${Array.from(line)
        .slice(0, max - 1)
        .join("")}…`;
}
