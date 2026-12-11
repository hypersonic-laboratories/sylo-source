import { describe, expect, test } from "vitest";
import type { ApprovedAction } from "../approval.ts";
import { CallNotSent, type ConnectionChoice } from "../context.ts";
import type { ActionDefinition } from "../definition.ts";
import { refusal } from "../help.ts";
import { type FakeAccount, fakeConnectors, recordingApprovals } from "../testing.ts";
import type { FakeGmailRequest } from "./fake-gmail.ts";
import { type FakeEvent, FakeGoogleCalendar } from "./fake-google-calendar.ts";
import { FakeGraph } from "./fake-graph.ts";
import { GOOGLE_EVENTS } from "./google-calendar.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";

const OWNER = { subject: "sub-me", address: "me@example.com" };
const GOOGLE: FakeAccount = { id: "conn-gcal-0000000000001", label: "me@example.com", level: "act", subject: "sub-me", provider: "google-calendar" };
const OUTLOOK: FakeAccount = { id: "conn-outlook-00000000001", label: "me@example.com", level: "act", subject: "sub-me", provider: "outlook" };
const PROVIDERS = [
  ["Google Calendar", GOOGLE],
  ["Outlook", OUTLOOK],
] as const;
const ZONE = "Europe/Lisbon";
const PENDING =
  "pending approval: Waiting for the person to approve this on their device. Nothing has gone yet: never say it was done or sent until they approve.";

// Wednesday 7 October 2026; Lisbon is an hour ahead of UTC then.
const DENTIST: FakeEvent = {
  id: "dentist0001",
  title: "Dentist",
  start: Date.UTC(2026, 9, 7, 8, 30),
  end: Date.UTC(2026, 9, 7, 9, 15),
  place: "Rua Augusta 1, Lisbon",
  note: "Bring the X-rays.\nAsk about the crown.",
};
const REVIEW: FakeEvent = {
  id: "review00002",
  title: "Project review",
  start: Date.UTC(2026, 9, 7, 14, 0),
  end: Date.UTC(2026, 9, 7, 15, 0),
  guests: [{ address: "ana@example.com", name: "Ana", answer: "accepted" }, { address: "bo@example.com" }],
};
const TRIP: FakeEvent = { id: "trip0000003", title: "Lisbon trip", start: "2026-10-07", end: "2026-10-09" };
const PARTY: FakeEvent = {
  id: "party000004",
  title: "Ana's party",
  start: Date.UTC(2026, 9, 7, 19, 0),
  end: Date.UTC(2026, 9, 7, 23, 30),
  organizer: "ana@example.com",
  guests: [{ address: "cy@example.com", answer: "tentative" }],
};

/** The person's zone is Lisbon unless `zone` names another, or is "" for none known. */
function calendar(accounts: readonly FakeAccount[] = [GOOGLE], zone = ZONE) {
  const google = new FakeGoogleCalendar();
  google.add(OWNER, DENTIST, REVIEW, TRIP, PARTY);
  const graph = new FakeGraph();
  graph.addEvents(OWNER, DENTIST, REVIEW, TRIP, PARTY);
  const api = (request: FakeGmailRequest) => (request.url.startsWith("https://graph.microsoft.com/") ? graph.answer(request) : google.answer(request));
  const connectors = fakeConnectors(accounts, api);
  const approvals = recordingApprovals();
  return { google, graph, connectors, approvals, run: session({ connectors, approvals, ...(zone === "" ? {} : { zone }) }) };
}

function definition(action: string): ActionDefinition {
  const found = COMMAND_LINE.catalog.actions.find((each) => each.namespace === "calendar" && each.action === action);
  if (found === undefined) {
    throw new Error(`no sylo calendar ${action}`);
  }
  return found;
}

const PARTIAL =
  "Some calendars were not read, so an event missing from this list may still exist: say which were read and don't tell the person an event isn't there.";

function carryOut(world: ReturnType<typeof calendar>, command: "calendar add" | "calendar change" | "calendar cancel", action: ApprovedAction) {
  return COMMAND_LINE.carryOut(command, action, { ctx: world.run.ctx, signal: new AbortController().signal, idempotencyKey: "key" });
}

describe("with no calendar connected", () => {
  test("a look at the calendar is refused with the card to connect it, which the reply owes", async () => {
    const { run } = calendar([]);
    const text = await run.run("sylo calendar list");
    expect(text).toMatch(/^error not_connected: Their calendar isn't connected/);
    expect(text).toContain("A Connect Google Calendar button follows your words by itself");
    expect(run.manuals.owed()).toEqual(["google-calendar"]);
  });

  test("with no gates the words are not read: an unconnected calendar answers 'not connected' and owes the card, asked about or not", async () => {
    const none = calendar([]).connectors;
    const run = session({ connectors: none, notesBeforeConnect: async () => ["when did I start yoga"] });
    const text = await run.run("sylo calendar list");
    expect(text).toMatch(/^error not_connected: Their calendar isn't connected/);
    expect(text).not.toContain("sylo note search");
    expect(run.manuals.owed()).toEqual(["google-calendar"]);
  });

  test("owes nothing where a calendar is connected", async () => {
    const { run } = calendar();
    await run.run("sylo calendar list");
    expect(run.manuals.owed()).toEqual([]);
  });
});

describe("sylo calendar list", () => {
  test.for(PROVIDERS)("over %s, gives the day's events by start in the person's zone: title, time, place and id", async ([, account]) => {
    const { run, connectors } = calendar([account]);
    expect(await run.run("sylo calendar list --from 2026-10-07")).toBe(
      [
        "Times in Europe/Lisbon.",
        "",
        "1. Lisbon trip",
        "   Wed 7 Oct to Thu 8 Oct, all day",
        "   Id trip0000003",
        "",
        "2. Dentist",
        "   Wed 7 Oct, 09:30 to 10:15",
        "   At Rua Augusta 1, Lisbon",
        "   Id dentist0001",
        "",
        "3. Project review",
        "   Wed 7 Oct, 15:00 to 16:00",
        "   Id review00002",
        "",
        "4. Ana's party",
        "   Wed 7 Oct, 20:00 to Thu 8 Oct, 00:30",
        "   Id party000004",
      ].join("\n"),
    );
    expect(connectors.asked).toEqual([{ namespace: "calendar", level: "read" }]);
  });

  test("reads every calendar an Outlook account has, saying which it read and which it could not", async () => {
    const { run, graph } = calendar([OUTLOOK]);
    expect(await run.run("sylo calendar list --from 2026-10-07")).not.toContain("Read:");
    const swim: FakeEvent = { id: "swim0000011", title: "Swimming", start: Date.UTC(2026, 9, 7, 17, 0), end: Date.UTC(2026, 9, 7, 18, 0) };
    // The same meeting on the family calendar too is listed once.
    graph.addCalendar(OWNER, { id: "family-calendar", name: "Family" }, swim, { ...DENTIST, id: "dentist-copy", uid: DENTIST.id });
    graph.otherCalendars = 1;
    const listed = await run.run("sylo calendar list --from 2026-10-07");
    expect(listed.split("\n").slice(0, 2)).toEqual(["Times in Europe/Lisbon.", "Read: Calendar, Family, Other 1."]);
    expect(listed).toContain("Swimming\n   Wed 7 Oct, 18:00 to 19:00\n   On Family\n   Id swim0000011");
    expect(listed.match(/Dentist/g)).toHaveLength(1);
    expect(listed).not.toContain("Not read");
    expect(graph.requests).toContain("GET /calendars/{id}/calendarView");
    graph.failing.set("family-calendar", 503);
    const partial = await run.run("sylo calendar list --from 2026-10-07 --query dentist");
    expect(partial).toContain("Read: Calendar, Other 1.");
    expect(partial).toContain("Not read: Family.");
    expect(partial).toContain(PARTIAL);
  });

  test("lists an Outlook account's events even when its calendars can't be asked about, and says its others may not have been read", async () => {
    const { run, graph } = calendar([OUTLOOK]);
    graph.calendarsFail = true;
    const listed = await run.run("sylo calendar list --from 2026-10-07 --query dentist");
    expect(listed).toContain("1. Dentist");
    expect(listed).toContain("Not read: the account's other calendars.");
  });

  test("asks Google for the day from the person's midnight, one event per instance, by start", async () => {
    const { run, connectors } = calendar();
    await run.run("sylo calendar list --from 2026-10-07 --days 2 --limit 5");
    expect(connectors.called.slice(1)).toEqual([
      `GET ${GOOGLE_EVENTS}?timeMin=2026-10-06T23%3A00%3A00.000Z&timeMax=2026-10-08T23%3A00%3A00.000Z&singleEvents=true&orderBy=startTime&maxResults=5`,
    ]);
  });

  test.for(PROVIDERS)("over %s, finds events by their words, and says when there are none", async ([, account]) => {
    const { run } = calendar([account]);
    expect(await run.run("sylo calendar list --from 2026-10-05 --days 7 --query dentist")).toBe(
      ["Times in Europe/Lisbon.", "", "1. Dentist", "   Wed 7 Oct, 09:30 to 10:15", "   At Rua Augusta 1, Lisbon", "   Id dentist0001"].join("\n"),
    );
    const none = await run.run("sylo calendar list --from 2026-10-05 --days 7 --query zebra");
    expect(none).toContain("No events with those words in that time");
    expect(none).not.toContain("don't tell the person an event isn't there");
    expect(await run.run("sylo calendar list --from 2026-11-01")).toContain("No events in that time");
  });

  test("starts today in the person's zone, in UTC when it isn't known, and refuses a day that isn't one", async () => {
    const lisbon = calendar();
    expect(await lisbon.run.run("sylo calendar list")).toBe("No events in that time.");
    // biome-ignore lint/security/noSecrets: a query of escaped times, which only looks random.
    expect(lisbon.connectors.called[1]).toContain("timeMin=2026-10-05T23%3A00%3A00.000Z&timeMax=2026-10-06T23%3A00%3A00.000Z");
    const nowhere = calendar([GOOGLE], "");
    expect((await nowhere.run.run("sylo calendar list --from 2026-10-07")).split("\n")[0]).toBe("Times in UTC.");
    expect(await nowhere.run.run("sylo calendar list --from 2026-10-07 --zone America/New_York")).toMatch(/^Times in America\/New_York\.\n/);
    expect(await lisbon.run.run("sylo calendar list --from 2026-02-30")).toBe("error invalid_flag_value: --from is a day, as YYYY-MM-DD.");
  });

  test("takes a day or a start given in other words as --from", async () => {
    const { run } = calendar();
    const listed = await run.run("sylo calendar list --from 2026-10-07");
    for (const name of ["date", "day", "on", "since", "start"]) {
      expect(await run.run(`sylo calendar list --${name} 2026-10-07`), name).toBe(listed);
    }
  });

  test.for(PROVIDERS)("over %s, says a busy week was cut at --limit rather than giving it as the whole week", async ([, account]) => {
    // 27 events from Monday 12 October, four a day, an hour apart from 09:00 UTC.
    const busy = Array.from(
      { length: 27 },
      (_, at): FakeEvent => ({
        id: `standup${String(at).padStart(4, "0")}`,
        title: `Standup ${at + 1}`,
        start: Date.UTC(2026, 9, 12 + Math.floor(at / 4), 9 + (at % 4)),
        end: Date.UTC(2026, 9, 12 + Math.floor(at / 4), 9 + (at % 4), 30),
      }),
    );
    const google = new FakeGoogleCalendar();
    google.add(OWNER, ...busy);
    const graph = new FakeGraph();
    graph.addEvents(OWNER, ...busy);
    const api = (request: FakeGmailRequest) => (request.url.startsWith("https://graph.microsoft.com/") ? graph.answer(request) : google.answer(request));
    const run = session({ connectors: fakeConnectors([account], api), zone: ZONE });
    const cut = "The list stopped at its limit, so more events may be in that time; raise --limit (at most 50) or list a shorter time.";
    const week = await run.run("sylo calendar list --from 2026-10-12 --days 7");
    expect(week).toContain("20. Standup 20");
    expect(week).not.toContain("Standup 21");
    expect(week.split("\n\n").at(-1)).toBe(cut);
    // a search cut at its limit says so too
    expect((await run.run("sylo calendar list --from 2026-10-12 --days 7 --query standup --limit 5")).split("\n\n").at(-1)).toBe(cut);
    // the whole week, and a list at the most --limit takes says only to list a shorter time
    const whole = await run.run("sylo calendar list --from 2026-10-12 --days 7 --limit 30");
    expect(whole).toContain("27. Standup 27");
    expect(whole).not.toContain("more events");
    graph.addEvents(OWNER, ...busy.map((event) => ({ ...event, id: `${event.id}b` })));
    google.add(OWNER, ...busy.map((event) => ({ ...event, id: `${event.id}b` })));
    expect((await run.run("sylo calendar list --from 2026-10-12 --days 7 --limit 50")).split("\n\n").at(-1)).toBe(
      "The list stopped at its limit, so more events may be in that time; list a shorter time.",
    );
  });

  test("refuses an account of a provider no calendar client serves, calling nothing", async () => {
    const { run, connectors } = calendar([{ ...GOOGLE, provider: "example-calendar" }]);
    expect(await run.run("sylo calendar list")).toBe("error not_allowed: sylo calendar doesn't work with this account's provider yet.");
    expect(connectors.called).toEqual([]);
  });
});

describe("sylo calendar list over every calendar and account", () => {
  const WorkOwner = { subject: "sub-work", address: "work@example.com" };
  const Work: FakeAccount = { id: "conn-gcal-work00000001", label: "work@example.com", level: "read", subject: "sub-work", provider: "google-calendar" };
  const ZoomLink = ["https://acme.zoom.us/j/", "123456"].join("");
  const Sync: FakeEvent = {
    id: "sync0000005",
    title: "Weekly sync",
    start: Date.UTC(2026, 9, 7, 13, 0),
    end: Date.UTC(2026, 9, 7, 13, 45),
    note: `Join: ${ZoomLink}`,
  };
  const Meet: FakeEvent = {
    id: "meet0000006",
    title: "Planning",
    start: Date.UTC(2026, 9, 7, 16, 0),
    end: Date.UTC(2026, 9, 7, 17, 0),
    conference: { name: "Google Meet", link: "https://meet.google.com/abc-defg-hij" },
  };
  const Lunch: FakeEvent = {
    id: "lunch000007",
    title: "Lunch with Ana",
    start: Date.UTC(2026, 9, 7, 11, 0),
    end: Date.UTC(2026, 9, 7, 12, 0),
    place: "Cafe Central",
  };
  const Other: FakeEvent = { id: "other000008", title: "Cars and Coffee", start: "2026-10-07", end: "2026-10-08" };

  function two(configure: (google: FakeGoogleCalendar) => void = () => undefined, accounts: readonly FakeAccount[] = [GOOGLE, Work]) {
    const google = new FakeGoogleCalendar();
    google.add(OWNER, Lunch);
    google.add(WorkOwner, Sync, Meet);
    configure(google);
    const connectors = fakeConnectors(accounts, google.answer);
    return { google, connectors, run: session({ connectors, zone: ZONE }) };
  }

  test("reads the calendars an account shows beside its main one, overlays included, and says which it read", async () => {
    const world = two((google) => {
      google.addCalendar(OWNER, { id: "family@group.calendar.example.com", name: "Family" }, Other);
      google.addCalendar(
        OWNER,
        { id: "hidden@group.calendar.example.com", name: "Hidden", selected: false },
        { ...Other, id: "hidden00009", title: "Not shown" },
      );
    });
    const listed = await world.run.run("sylo calendar list --from 2026-10-07 --account me@example.com");
    expect(listed).toContain("Read: me@example.com, Family.");
    expect(listed).toContain("Cars and Coffee");
    expect(listed).toContain("   On Family");
    expect(listed).toContain("Lunch with Ana");
    expect(listed).not.toContain("Not shown");
    expect(listed).not.toContain("Not read:");
    expect(world.google.requests).toEqual(["GET /calendarList", "GET /events", "GET /calendars/family@group.calendar.example.com/events"]);
  });

  test("lists one event once when two of the account's calendars hold it", async () => {
    const world = two((google) => google.addCalendar(OWNER, { id: "copy@example.com", name: "Copy" }, { ...Lunch, id: "lunch-copy-1", uid: Lunch.id }));
    const listed = await world.run.run("sylo calendar list --from 2026-10-07 --account me@example.com");
    expect(listed.match(/Lunch with Ana/g)).toHaveLength(1);
  });

  test("reads every connected account when none is named, naming each event's account, and returns the video call and the place", async () => {
    const world = two();
    const listed = await world.run.run("sylo calendar list --from 2026-10-07");
    expect(listed.split("\n").slice(0, 2)).toEqual(["Times in Europe/Lisbon.", "Read: me@example.com (me@example.com), work@example.com (work@example.com)."]);
    expect(listed).toContain("Lunch with Ana");
    expect(listed).toContain("At Cafe Central");
    expect(listed).toContain("   On work@example.com (work@example.com)");
    expect(listed).toContain(`Video call: Zoom ${ZoomLink}`);
    expect(listed).toContain("Video call: Google Meet https://meet.google.com/abc-defg-hij");
    expect(listed).not.toContain("Not read");
    // The reads of both accounts were asked for by their own connection, not by a label.
    expect(world.connectors.asked.map((asked) => asked.connection)).toEqual([GOOGLE.id, Work.id]);
  });

  test("gives a cap's refusal once, with its hint to stop, when every account it asked was refused by it", async () => {
    const work: FakeAccount = { id: "conn-gcal-work00000001", label: "work@example.com", level: "read", subject: "sub-work", provider: "google-calendar" };
    const refused = new CallNotSent({ code: "limit_reached", message: "Today's limit is used up.", hint: "Stop: tell them once when it resets." });
    const connectors = fakeConnectors([GOOGLE, work], async () => {
      throw refused;
    });
    const run = session({ connectors, zone: ZONE });
    expect(await run.run("sylo calendar list --from 2026-10-07")).toBe(
      "error limit_reached: Today's limit is used up.\nhint: Stop: tell them once when it resets.",
    );
  });

  test("says which account it could not read, and that an event missing from a partial read may still exist", async () => {
    const world = two((google) => {
      google.addCalendar(WorkOwner, { id: "work-extra@example.com", name: "Team" }, { ...Other, id: "team00010" });
      google.failing.set("work-extra@example.com", 500);
    });
    const listed = await world.run.run("sylo calendar list --from 2026-10-07 --query lunch");
    expect(listed).toContain("Not read: Team (work@example.com)");
    expect(listed).toContain("don't tell the person an event isn't there");
    const empty = await world.run.run("sylo calendar list --from 2026-10-07 --query reservation");
    expect(empty).toContain("No events with those words in that time on the calendars read.");
    expect(empty).toContain("Not read:");
    expect(empty).toContain("an event missing from this list may still exist");
  });

  test("does not count a calendar shown for free and busy times only as one it missed", async () => {
    const world = two((google) => google.addCalendar(OWNER, { id: "busy@example.com", name: "Colleague", accessRole: "freeBusyReader" }));
    const listed = await world.run.run("sylo calendar list --from 2026-10-07 --account me@example.com");
    expect(listed).not.toContain("Colleague");
    expect(listed).not.toContain("Not read");
    expect(listed).not.toContain("don't tell the person");
  });

  test("reads the main calendar alone, and says the others weren't covered, when the grant can't list calendars", async () => {
    const world = two((google) => {
      google.listForbidden = true;
    });
    const listed = await world.run.run("sylo calendar list --from 2026-10-07 --account me@example.com");
    expect(listed).toContain("Not read: the account's other calendars.");
    expect(listed).toContain("Lunch with Ana");
    expect(listed).toContain("an event missing from this list may still exist");
  });

  test("an account that is lapsed is listed as not read, with why, and the others are still read", async () => {
    const world = two();
    const accounts = async (): Promise<readonly ConnectionChoice[]> => [
      { id: GOOGLE.id, label: GOOGLE.label, provider: "google-calendar", level: "act", state: "ready" },
      { id: Work.id, label: Work.label, provider: "google-calendar", level: "read", state: "lapsed" },
    ];
    const run = session({ connectors: { ...world.connectors, accounts }, zone: ZONE });
    const listed = await run.run("sylo calendar list --from 2026-10-07");
    expect(listed).toContain("Lunch with Ana");
    expect(listed).toContain("Not read: work@example.com (it needs to be connected again).");
  });

  test("says a mail account whose calendar is not connected is out of reach, so an event on only that calendar is not called absent", async () => {
    const world = two();
    const choice = (id: string, label: string, provider: string): ConnectionChoice => ({ id, label, provider, level: "read", state: "ready" });
    // The calendars are those of two addresses; the mail is also of a third whose calendar is not connected.
    const accounts = async (namespace: string): Promise<readonly ConnectionChoice[]> =>
      namespace === "mail"
        ? [choice("m1", "me@example.com", "gmail"), choice("m2", "home@example.com", "gmail"), choice("m3", "work@example.com", "outlook")]
        : [choice(GOOGLE.id, GOOGLE.label, "google-calendar"), choice(Work.id, Work.label, "google-calendar")];
    const run = session({ connectors: { ...world.connectors, accounts }, zone: ZONE });
    const listed = await run.run("sylo calendar list --from 2026-10-07");
    expect(listed).toContain("Lunch with Ana");
    expect(listed).toContain("Not read: home@example.com (its calendar isn't connected, only its mail).");
    expect(listed).not.toContain("work@example.com (its calendar");
    expect(listed).toContain("an event missing from this list may still exist");
    // One named account is read alone and says nothing of the others.
    expect(await run.run("sylo calendar list --from 2026-10-07 --account me@example.com")).not.toContain("home@example.com");
  });

  test("a person whose mail and calendar are the same addresses sees no such note", async () => {
    const world = two();
    const choice = (id: string, label: string, provider: string): ConnectionChoice => ({ id, label, provider, level: "read", state: "ready" });
    const accounts = async (namespace: string): Promise<readonly ConnectionChoice[]> =>
      namespace === "mail"
        ? [choice("m1", "me@example.com", "gmail")]
        : [choice(GOOGLE.id, GOOGLE.label, "google-calendar"), choice(Work.id, Work.label, "google-calendar")];
    const listed = await session({ connectors: { ...world.connectors, accounts }, zone: ZONE }).run("sylo calendar list --from 2026-10-07");
    expect(listed).not.toContain("only its mail");
  });

  test("reads an event that is on one of the other calendars", async () => {
    const world = two((google) => google.addCalendar(OWNER, { id: "family@group.calendar.example.com", name: "Family" }, Other));
    expect(await world.run.run(`sylo calendar read --id ${Other.id} --account me@example.com`)).toContain("Title: Cars and Coffee");
  });
});

describe("sylo calendar read", () => {
  test.for(PROVIDERS)("over %s, gives the time, place, organizer, guests and note", async ([, account]) => {
    const { run } = calendar([account]);
    expect(await run.run(`sylo calendar read --id ${REVIEW.id}`)).toBe(
      [
        "Title: Project review",
        "When: Wed 7 Oct 2026, 15:00 to 16:00 (Europe/Lisbon)",
        "Organizer: me@example.com (the person)",
        "Guests: Ana <ana@example.com> (accepted), bo@example.com (no answer)",
        `Id: ${REVIEW.id}`,
        "",
        "The event has no note.",
      ].join("\n"),
    );
    expect(await run.run(`sylo calendar read --id ${DENTIST.id}`)).toBe(
      [
        "Title: Dentist",
        "When: Wed 7 Oct 2026, 09:30 to 10:15 (Europe/Lisbon)",
        "Where: Rua Augusta 1, Lisbon",
        "Organizer: me@example.com (the person)",
        `Id: ${DENTIST.id}`,
        "",
        "Bring the X-rays.\nAsk about the crown.",
      ].join("\n"),
    );
    expect(await run.run(`sylo calendar read --id ${PARTY.id}`)).toContain("Organizer: ana@example.com\nGuests: cy@example.com (maybe)\n");
  });

  test.for(PROVIDERS)("over %s, refuses an id that can't be one, and says not_found for one the calendar doesn't have", async ([, account]) => {
    const { run, connectors } = calendar([account]);
    expect(await run.run("sylo calendar read --id ../calendars")).toBe(
      "error invalid_flag_value: --id isn't an event id.\nhint: Take an id from sylo calendar list.",
    );
    expect(connectors.asked).toEqual([]);
    expect(await run.run("sylo calendar read --id missing0099")).toBe(
      "error not_found: The calendar has no event with that id.\nhint: Take an id from sylo calendar list.",
    );
  });
});

describe("sylo calendar add, the first step", () => {
  test("refuses until its manual was read, then proposes the event from its flags alone, its guests named and invited", async () => {
    const { run, approvals, google, connectors } = calendar();
    const command = 'sylo calendar add --title "Coffee with Ana" --start 2026-10-08T10:00 --minutes 30 --place Kiosk --guest ana@example.com';
    expect(await run.run(command)).toBe(refusal(definition("add")));
    expect(await run.run(command)).toBe(PENDING);
    expect(approvals.proposed).toEqual([
      {
        namespace: "calendar",
        action: "add",
        kind: "event",
        toOthers: true,
        members: {
          title: "Coffee with Ana",
          start: Date.UTC(2026, 9, 8, 9, 0),
          end: Date.UTC(2026, 9, 8, 9, 30),
          all_day: false,
          place: "Kiosk",
          attendees: ["ana@example.com"],
          notify: true,
        },
        connection: GOOGLE.id,
      },
    ]);
    expect(connectors.asked).toEqual([{ namespace: "calendar", level: "act" }]);
    expect(google.requests).toEqual([]);
  });

  test("lasts an hour by default, invites no one without --guest, and reads --start on the clock of --zone", async () => {
    const { run, approvals } = calendar();
    await run.run("sylo help calendar add");
    await run.run('sylo calendar add --title Dentist --start 2026-10-14T09:30 --note "Bring the X-rays."');
    await run.run("sylo calendar add --title Call --start 2026-10-14T09:30 --zone America/New_York");
    expect(approvals.proposed.map((proposal) => proposal.members)).toEqual([
      { title: "Dentist", start: Date.UTC(2026, 9, 14, 8, 30), end: Date.UTC(2026, 9, 14, 9, 30), all_day: false, note: "Bring the X-rays." },
      { title: "Call", start: Date.UTC(2026, 9, 14, 13, 30), end: Date.UTC(2026, 9, 14, 14, 30), all_day: false },
    ]);
    // An event with no guest reaches no one else, so it is not marked for a card (commands spec, rule 37).
    expect(approvals.proposed.map((proposal) => proposal.toOthers)).toEqual([undefined, undefined]);
  });

  test.for([
    ["--start 2026-10-14", "error invalid_flag_value: --start is a time, as YYYY-MM-DDTHH:MM, such as 2026-10-14T09:30."],
    [
      "--start 2026-10-14T09:30 --guest 'Ana <ana@example.com>'",
      "error invalid_flag_value: --guest takes one plain email address each time, such as ana@example.com.",
    ],
    ["--start 2026-10-14T09:30 --guest ana@example.com --guest ana@example.com", "error invalid_flag_value: --guest names the same address twice."],
    ["--start 2026-10-14T09:30 --place 'Here\nBcc: eve@example.com'", "error invalid_flag_value: --place is one line of text."],
    ["--start 2026-10-14T09:30 --zone Mars/Olympus", "error invalid_flag_value: --zone takes a time zone's IANA name."],
  ])("refuses %s before any card opens or any account is asked", async ([flags, first]) => {
    const { run, approvals, connectors } = calendar();
    await run.run("sylo help calendar add");
    expect((await run.run(`sylo calendar add --title Dentist ${flags}`)).split("\n")[0]).toBe(first);
    expect(approvals.proposed).toEqual([]);
    expect(connectors.asked).toEqual([]);
  });

  test("needs a known zone to place the time, and an account at act", async () => {
    const nowhere = calendar([GOOGLE], "");
    await nowhere.run.run("sylo help calendar add");
    expect(await nowhere.run.run("sylo calendar add --title Dentist --start 2026-10-14T09:30")).toBe(
      [
        "error invalid_flag_value: The person's time zone isn't known yet, so the time can't be placed.",
        "hint: Give --zone, such as Europe/Lisbon; ask the person if you don't know it.",
      ].join("\n"),
    );
    const reader = calendar([{ ...GOOGLE, level: "read" }]);
    await reader.run.run("sylo help calendar add");
    expect(await reader.run.run("sylo calendar add --title Dentist --start 2026-10-14T09:30")).toBe(
      "error level_too_low: The account's access is too low for this.",
    );
    expect([...nowhere.approvals.proposed, ...reader.approvals.proposed]).toEqual([]);
  });
});

describe("sylo calendar add, carried out", () => {
  const Approved: ApprovedAction = {
    kind: "event",
    members: {
      title: "Coffee with Ana",
      start: Date.UTC(2026, 9, 8, 9, 0),
      end: Date.UTC(2026, 9, 8, 9, 30),
      place: "Kiosk",
      note: "Her treat.",
      attendees: ["ana@example.com"],
      notify: true,
    },
    connection: GOOGLE.id,
    run: "turn-1",
  };

  test("names the account that lacks write access when Google refuses the write", async () => {
    const world = calendar();
    world.google.readOnly = true;
    const outcome = await carryOut(world, "calendar add", Approved);
    expect(outcome.error).toBe("level_too_low");
    expect(outcome.text).toContain("me@example.com has read access to its Google Calendar only, so nothing was added or changed.");
    expect(outcome.text).toContain("Permissions");
    expect(world.google.created).toEqual([]);
  });

  test("does not call a rate-limited write a read-only grant", async () => {
    const world = calendar();
    world.google.readOnly = true;
    world.google.forbiddenWith = "Rate Limit Exceeded";
    const outcome = await carryOut(world, "calendar add", Approved);
    expect(outcome.error).not.toBe("level_too_low");
    expect(outcome.text).not.toContain("read access");
  });

  test("creates exactly the approved event on Google, which emails the guests it names", async () => {
    const world = calendar([GOOGLE, { ...OUTLOOK, label: "me@work.example.com", subject: "sub-work" }]);
    expect(await carryOut(world, "calendar add", Approved)).toEqual({
      text: 'Added "Coffee with Ana" to me@example.com\'s calendar, Thu 8 Oct 2026, 10:00 to 10:30 (Europe/Lisbon) (event created0001). Invitations went to ana@example.com.',
      error: undefined,
      action: "calendar add",
      ran: true,
    });
    expect(world.connectors.asked).toEqual([{ namespace: "calendar", level: "act", connection: GOOGLE.id }]);
    expect(world.google.created).toEqual([
      {
        subject: "sub-me",
        id: "created0001",
        sendUpdates: "all",
        body: {
          summary: "Coffee with Ana",
          start: { dateTime: "2026-10-08T09:00:00.000Z" },
          end: { dateTime: "2026-10-08T09:30:00.000Z" },
          location: "Kiosk",
          description: "Her treat.",
          attendees: [{ email: "ana@example.com" }],
        },
      },
    ]);
    expect(world.graph.created).toEqual([]);
  });

  test("creates it on Outlook, in UTC, its guests required", async () => {
    const world = calendar([OUTLOOK]);
    const outcome = await carryOut(world, "calendar add", { ...Approved, connection: OUTLOOK.id });
    expect(outcome.text).toBe(
      'Added "Coffee with Ana" to me@example.com\'s calendar, Thu 8 Oct 2026, 10:00 to 10:30 (Europe/Lisbon) (event event-1). Invitations went to ana@example.com.',
    );
    expect(world.graph.created).toEqual([
      {
        subject: "sub-me",
        id: "event-1",
        body: {
          subject: "Coffee with Ana",
          start: { dateTime: "2026-10-08T09:00:00", timeZone: "UTC" },
          end: { dateTime: "2026-10-08T09:30:00", timeZone: "UTC" },
          location: { displayName: "Kiosk" },
          body: { contentType: "text", content: "Her treat." },
          attendees: [{ emailAddress: { address: "ana@example.com" }, type: "required" }],
        },
      },
    ]);
  });

  test("asks Google to email no one for an event without guests", async () => {
    const world = calendar();
    const { attendees: _, notify: __, ...alone } = Approved.members;
    await carryOut(world, "calendar add", { ...Approved, members: alone });
    expect(world.google.created[0]?.sendUpdates).toBe("none");
    expect(world.google.created[0]?.body.attendees).toBeUndefined();
  });

  test("creates nothing when the account is gone or its level fell below act", async () => {
    const gone = calendar([]);
    expect(await carryOut(gone, "calendar add", Approved)).toMatchObject({ error: "not_connected" });
    const lowered = calendar([{ ...GOOGLE, level: "read" }]);
    expect(await carryOut(lowered, "calendar add", Approved)).toMatchObject({ error: "level_too_low" });
    expect([...gone.google.created, ...lowered.google.created]).toEqual([]);
  });

  test.for(PROVIDERS)("over %s, is interrupted, never retried, when the provider fails after taking the request", async ([, account]) => {
    const world = calendar([account]);
    world.google.writing = "fail";
    world.graph.writing = "fail";
    expect(await carryOut(world, "calendar add", { ...Approved, connection: account.id })).toEqual({
      text: [
        "error interrupted: The request was cut off, so the event may or may not have been saved.",
        "hint: Check with sylo calendar list before proposing it again.",
      ].join("\n"),
      error: "interrupted",
      action: "calendar add",
      ran: true,
    });
    expect([...world.google.created, ...world.graph.created]).toHaveLength(1);
  });

  test("refuses an object whose guests and invitations disagree: a bug, so nothing is sent", async () => {
    const world = calendar();
    const outcome = await carryOut(world, "calendar add", { ...Approved, members: { ...Approved.members, notify: false } });
    expect(outcome.error).toBe("internal_error");
    expect(world.google.created).toEqual([]);
  });
});

describe("sylo calendar change", () => {
  test("proposes the event as it will be, naming it and the guests who are told", async () => {
    const { run, approvals, google } = calendar();
    await run.run("sylo help calendar change");
    expect(await run.run(`sylo calendar change --id ${REVIEW.id} --start 2026-10-07T17:00`)).toBe(PENDING);
    await run.run(`sylo calendar change --id ${DENTIST.id} --minutes 30 --place "Rua Nova 2"`);
    // Only the change that tells guests is marked for a card.
    expect(approvals.proposed.map((proposal) => proposal.toOthers)).toEqual([true, undefined]);
    expect(approvals.proposed.map((proposal) => [proposal.kind, proposal.members])).toEqual([
      [
        "event",
        {
          title: "Project review",
          start: Date.UTC(2026, 9, 7, 16, 0),
          end: Date.UTC(2026, 9, 7, 17, 0),
          all_day: false,
          target: REVIEW.id,
          attendees: ["ana@example.com", "bo@example.com"],
          notify: true,
        },
      ],
      [
        "event",
        { title: "Dentist", start: Date.UTC(2026, 9, 7, 8, 30), end: Date.UTC(2026, 9, 7, 9, 0), all_day: false, target: DENTIST.id, place: "Rua Nova 2" },
      ],
    ]);
    expect(google.changed).toEqual([]);
  });

  test.for([
    [`--id ${PARTY.id} --title Party`, "error not_allowed: Only the event's organizer can change it."],
    [`--id ${TRIP.id} --minutes 30`, "error invalid_flag_value: That event is all day: give --start as its first day, YYYY-MM-DD, and its length in --days."],
    [
      `--id ${TRIP.id} --start 2026-10-08T10:00`,
      "error invalid_flag_value: That event is all day: give --start as its first day, YYYY-MM-DD, and its length in --days.",
    ],
    [
      `--id ${DENTIST.id} --start 2026-10-08`,
      "error invalid_flag_value: That event has a time of day: give --start as YYYY-MM-DDTHH:MM and its length in --minutes.",
    ],
    [`--id ${DENTIST.id} --days 2`, "error invalid_flag_value: That event has a time of day: give --start as YYYY-MM-DDTHH:MM and its length in --minutes."],
    [`--id ${DENTIST.id}`, "error invalid_flag_value: sylo calendar change needs at least one change besides --id."],
    [`--id ${DENTIST.id} --title 'Two\nlines'`, "error invalid_flag_value: --title is one line of text."],
  ])("refuses %s", async ([flags, first]) => {
    const { run, approvals } = calendar();
    await run.run("sylo help calendar change");
    expect((await run.run(`sylo calendar change ${flags}`)).split("\n")[0]).toBe(first);
    expect(approvals.proposed).toEqual([]);
  });

  const Approved: ApprovedAction = {
    kind: "event",
    members: {
      title: "Project review",
      start: Date.UTC(2026, 9, 7, 16, 0),
      end: Date.UTC(2026, 9, 7, 17, 0),
      target: REVIEW.id,
      attendees: ["ana@example.com", "bo@example.com"],
      notify: true,
    },
    connection: GOOGLE.id,
    run: "turn-1",
  };

  test("sets exactly the approved title and times on Google, which tells the guests", async () => {
    const world = calendar();
    expect((await carryOut(world, "calendar change", Approved)).text).toBe(
      'Changed "Project review" on me@example.com\'s calendar: now Wed 7 Oct 2026, 17:00 to 18:00 (Europe/Lisbon). ana@example.com, bo@example.com were told of the change.',
    );
    expect(world.google.changed).toEqual([
      {
        subject: "sub-me",
        id: REVIEW.id,
        sendUpdates: "all",
        body: { summary: "Project review", start: { dateTime: "2026-10-07T16:00:00.000Z" }, end: { dateTime: "2026-10-07T17:00:00.000Z" } },
      },
    ]);
  });

  test("sets them on Outlook, and tells no one of an event without guests", async () => {
    const world = calendar([OUTLOOK]);
    await carryOut(world, "calendar change", { ...Approved, connection: OUTLOOK.id });
    expect(world.graph.changed).toEqual([
      {
        subject: "sub-me",
        id: REVIEW.id,
        body: {
          subject: "Project review",
          start: { dateTime: "2026-10-07T16:00:00", timeZone: "UTC" },
          end: { dateTime: "2026-10-07T17:00:00", timeZone: "UTC" },
        },
      },
    ]);
    const google = calendar();
    const quiet = { title: "Dentist", start: Date.UTC(2026, 9, 7, 8, 30), end: Date.UTC(2026, 9, 7, 9, 0), target: DENTIST.id, place: "Rua Nova 2" };
    expect((await carryOut(google, "calendar change", { ...Approved, members: quiet })).text).toBe(
      'Changed "Dentist" on me@example.com\'s calendar: now Wed 7 Oct 2026, 09:30 to 10:00 (Europe/Lisbon).',
    );
    expect(google.google.changed[0]).toMatchObject({ sendUpdates: "none", body: { location: "Rua Nova 2" } });
  });

  test.for(PROVIDERS)("over %s, changes nothing when the guests are no longer the ones the person saw", async ([, account]) => {
    const world = calendar([account]);
    const outcome = await carryOut(world, "calendar change", {
      ...Approved,
      connection: account.id,
      members: { ...Approved.members, attendees: ["ana@example.com"] },
    });
    expect(outcome).toMatchObject({ error: "not_allowed" });
    expect(outcome.text).toBe(
      [
        "error not_allowed: The event changed after the person approved this, so nothing was changed.",
        "hint: Read it again with sylo calendar read, then propose the change again.",
      ].join("\n"),
    );
    expect([...world.google.changed, ...world.graph.changed]).toEqual([]);
  });
});

describe("all-day events", () => {
  test("sylo calendar add --all-day proposes its days as 00:00 UTC of the first and of the day after the last, needing no zone", async () => {
    const { run, approvals, connectors } = calendar([GOOGLE], "");
    await run.run("sylo help calendar add");
    expect(await run.run('sylo calendar add --title "Lisbon trip" --start 2026-10-19 --all-day --days 3')).toBe(PENDING);
    await run.run("sylo calendar add --title Holiday --start 2026-12-25 --all-day");
    expect(approvals.proposed.map((proposal) => [proposal.kind, proposal.members])).toEqual([
      ["event", { title: "Lisbon trip", start: Date.UTC(2026, 9, 19), end: Date.UTC(2026, 9, 22), all_day: true }],
      ["event", { title: "Holiday", start: Date.UTC(2026, 11, 25), end: Date.UTC(2026, 11, 26), all_day: true }],
    ]);
    expect(connectors.asked).toEqual([
      { namespace: "calendar", level: "act" },
      { namespace: "calendar", level: "act" },
    ]);
  });

  test.for([
    ["--start 2026-10-19T09:00 --all-day", "error invalid_flag_value: --start of an all-day event is its first day, as YYYY-MM-DD, such as 2026-10-14."],
    ["--start 2026-10-19 --all-day --minutes 30", "error invalid_flag_value: --minutes is the length of a timed event; an all-day one takes --days."],
    ["--start 2026-10-19T09:00 --days 2", "error invalid_flag_value: --days is the length of an all-day event, with --all-day; a timed one takes --minutes."],
    [
      "--start 2026-10-19",
      "error invalid_flag_value: --start is a time, as YYYY-MM-DDTHH:MM, such as 2026-10-14T09:30.\nhint: For an all-day event, give --all-day with the day.",
    ],
  ])("sylo calendar add refuses %s before any account is asked", async ([flags, text]) => {
    const { run, approvals, connectors } = calendar();
    await run.run("sylo help calendar add");
    expect(await run.run(`sylo calendar add --title Trip ${flags}`)).toBe(text);
    expect(approvals.proposed).toEqual([]);
    expect(connectors.asked).toEqual([]);
  });

  const Trip: ApprovedAction = {
    kind: "event",
    members: { title: "Lisbon trip", start: Date.UTC(2026, 9, 19), end: Date.UTC(2026, 9, 22), all_day: true },
    connection: GOOGLE.id,
    run: "turn-1",
  };

  test("an added event marked all day is written to Google as its days", async () => {
    const world = calendar();
    expect((await carryOut(world, "calendar add", Trip)).text).toBe(
      'Added "Lisbon trip" to me@example.com\'s calendar, Mon 19 Oct 2026 to Wed 21 Oct 2026, all day (event created0001).',
    );
    expect(world.google.created).toEqual([
      {
        subject: "sub-me",
        id: "created0001",
        sendUpdates: "none",
        body: { summary: "Lisbon trip", start: { date: "2026-10-19" }, end: { date: "2026-10-22" } },
      },
    ]);
  });

  test("and to Outlook as the midnights of its days in the person's zone, flagged all day", async () => {
    const world = calendar([OUTLOOK]);
    expect((await carryOut(world, "calendar add", { ...Trip, connection: OUTLOOK.id })).text).toBe(
      'Added "Lisbon trip" to me@example.com\'s calendar, Mon 19 Oct 2026 to Wed 21 Oct 2026, all day (event event-1).',
    );
    expect(world.graph.created[0]?.body).toEqual({
      subject: "Lisbon trip",
      start: { dateTime: "2026-10-19T00:00:00", timeZone: ZONE },
      end: { dateTime: "2026-10-22T00:00:00", timeZone: ZONE },
      isAllDay: true,
    });
  });

  test("sylo calendar change moves an all-day event by days, keeping its length unless --days gives one", async () => {
    const { run, approvals } = calendar();
    await run.run("sylo help calendar change");
    await run.run(`sylo calendar change --id ${TRIP.id} --start 2026-10-20`);
    await run.run(`sylo calendar change --id ${TRIP.id} --days 1 --title Trip`);
    expect(approvals.proposed.map((proposal) => proposal.members)).toEqual([
      { title: "Lisbon trip", start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 22), all_day: true, target: TRIP.id },
      { title: "Trip", start: Date.UTC(2026, 9, 7), end: Date.UTC(2026, 9, 8), all_day: true, target: TRIP.id },
    ]);
  });

  const Moved: ApprovedAction = {
    kind: "event",
    members: { title: "Lisbon trip", start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 22), all_day: true, target: TRIP.id },
    connection: GOOGLE.id,
    run: "turn-1",
  };

  test.for(PROVIDERS)("over %s, changes an all-day event to its new days", async ([, account]) => {
    const world = calendar([account]);
    expect((await carryOut(world, "calendar change", { ...Moved, connection: account.id })).text).toBe(
      'Changed "Lisbon trip" on me@example.com\'s calendar: now Tue 20 Oct 2026 to Wed 21 Oct 2026, all day.',
    );
    expect(world.google.changed.map((change) => change.body)).toEqual(
      account === GOOGLE ? [{ summary: "Lisbon trip", start: { date: "2026-10-20" }, end: { date: "2026-10-22" } }] : [],
    );
    expect(world.graph.changed.map((change) => change.body)).toEqual(
      account === OUTLOOK
        ? [
            {
              subject: "Lisbon trip",
              start: { dateTime: "2026-10-20T00:00:00", timeZone: ZONE },
              end: { dateTime: "2026-10-22T00:00:00", timeZone: ZONE },
              isAllDay: true,
            },
          ]
        : [],
    );
  });

  // Graph answers a read in UTC, an all-day event's midnights too: Sydney's 20 October starts at 13:00 UTC on the 19th, Los Angeles's at 07:00 UTC on the 20th.
  const Sydney: FakeEvent = { id: "sydney00012", title: "Sydney trip", start: "2026-10-20", end: "2026-10-22", zone: "Australia/Sydney" };
  const Coast: FakeEvent = { id: "coast000013", title: "Coast trip", start: "2026-10-20", end: "2026-10-22", zone: "America/Los_Angeles" };

  test.for([
    ["Australia/Sydney", Sydney],
    ["America/Los_Angeles", Coast],
  ] as const)("over Outlook, reads an all-day event written for %s on its own days", async ([, event]) => {
    const world = calendar([OUTLOOK]);
    world.graph.addEvents(OWNER, event);
    const listed = await world.run.run("sylo calendar list --from 2026-10-20");
    expect(listed).toContain(`${event.title}\n   Tue 20 Oct to Wed 21 Oct, all day`);
    expect(await world.run.run(`sylo calendar read --id ${event.id}`)).toContain("When: Tue 20 Oct 2026 to Wed 21 Oct 2026, all day");
  });

  // Tokyo's 20 October starts at 15:00 UTC on the 19th, still the 19th in London.
  test("over Outlook, reads an all-day event whose zone Graph names in Windows' words on that zone's days", async () => {
    const world = calendar([OUTLOOK], "Europe/London");
    const Tokyo: FakeEvent = { id: "tokyo000014", title: "Tokyo offsite", start: "2026-10-20", end: "2026-10-22", zone: "Asia/Tokyo" };
    world.graph.addEvents(OWNER, { ...Tokyo, zoneName: "Tokyo Standard Time" });
    expect(await world.run.run("sylo calendar list --from 2026-10-19")).toContain("Tokyo offsite\n   Tue 20 Oct to Wed 21 Oct, all day");
    expect(await world.run.run(`sylo calendar read --id ${Tokyo.id}`)).toContain("When: Tue 20 Oct 2026 to Wed 21 Oct 2026, all day");
  });

  test("over Outlook, reads an all-day event whose zone Graph names in words no map knows in the person's zone", async () => {
    const world = calendar([OUTLOOK], "Australia/Sydney");
    world.graph.addEvents(OWNER, { ...Sydney, zoneName: "Customized Time Zone" });
    expect(await world.run.run(`sylo calendar read --id ${Sydney.id}`)).toContain("When: Tue 20 Oct 2026 to Wed 21 Oct 2026, all day");
  });

  test("over Outlook, changes an all-day event written for Sydney on its own days, written back on them", async () => {
    const world = calendar([OUTLOOK]);
    world.graph.addEvents(OWNER, Sydney);
    await world.run.run("sylo help calendar change");
    await world.run.run(`sylo calendar change --id ${Sydney.id} --title "Sydney and Manly"`);
    const proposed = world.approvals.proposed.map((proposal) => proposal.members);
    expect(proposed).toEqual([{ title: "Sydney and Manly", start: Date.UTC(2026, 9, 20), end: Date.UTC(2026, 9, 22), all_day: true, target: Sydney.id }]);
    const [members = {}] = proposed;
    expect((await carryOut(world, "calendar change", { kind: "event", members, connection: OUTLOOK.id, run: "turn-1" })).text).toBe(
      'Changed "Sydney and Manly" on me@example.com\'s calendar: now Tue 20 Oct 2026 to Wed 21 Oct 2026, all day.',
    );
    expect(world.graph.changed[0]?.body).toMatchObject({
      start: { dateTime: "2026-10-20T00:00:00" },
      end: { dateTime: "2026-10-22T00:00:00" },
      isAllDay: true,
    });
    expect(await world.run.run(`sylo calendar read --id ${Sydney.id}`)).toContain("When: Tue 20 Oct 2026 to Wed 21 Oct 2026, all day");
  });

  test.for(PROVIDERS)("over %s, a timed event from one 00:00 UTC to the next is proposed and written as timed", async ([, account]) => {
    const world = calendar([account]);
    await world.run.run("sylo help calendar add");
    await world.run.run('sylo calendar add --title "Night shift" --start 2026-10-19T00:00 --minutes 1440 --zone UTC');
    const [members = {}] = world.approvals.proposed.map((proposal) => proposal.members);
    expect(members).toEqual({ title: "Night shift", start: Date.UTC(2026, 9, 19), end: Date.UTC(2026, 9, 20), all_day: false });
    expect((await carryOut(world, "calendar add", { kind: "event", members, connection: account.id, run: "turn-1" })).text).not.toContain("all day");
    expect(world.google.created.map((created) => created.body)).toEqual(
      account === GOOGLE ? [{ summary: "Night shift", start: { dateTime: "2026-10-19T00:00:00.000Z" }, end: { dateTime: "2026-10-20T00:00:00.000Z" } }] : [],
    );
    expect(world.graph.created.map((created) => created.body)).toEqual(
      account === OUTLOOK
        ? [{ subject: "Night shift", start: { dateTime: "2026-10-19T00:00:00", timeZone: "UTC" }, end: { dateTime: "2026-10-20T00:00:00", timeZone: "UTC" } }]
        : [],
    );
  });

  // An object proposed before `all_day` existed says an all-day event by its times alone, and is carried out as it was then.
  const { all_day: _trip, ...legacyTrip } = Trip.members;
  const { all_day: _moved, ...legacyMoved } = Moved.members;

  test("an added event without all_day whose times are both 00:00 UTC is still written as its days", async () => {
    const world = calendar();
    expect((await carryOut(world, "calendar add", { ...Trip, members: legacyTrip })).text).toContain("Mon 19 Oct 2026 to Wed 21 Oct 2026, all day");
    expect(world.google.created.map((created) => created.body)).toEqual([
      { summary: "Lisbon trip", start: { date: "2026-10-19" }, end: { date: "2026-10-22" } },
    ]);
  });

  test("a change without all_day still changes an all-day event to whole days, and nothing when its times are not", async () => {
    const world = calendar();
    expect((await carryOut(world, "calendar change", { ...Moved, members: legacyMoved })).text).toContain("Tue 20 Oct 2026 to Wed 21 Oct 2026, all day");
    const outcome = await carryOut(world, "calendar change", { ...Moved, members: { ...legacyMoved, start: Date.UTC(2026, 9, 20, 9) } });
    expect(outcome.error).toBe("not_allowed");
    expect(world.google.changed).toHaveLength(1);
  });

  test("changes nothing when the object's all_day is not the event's kind", async () => {
    const world = calendar();
    const timed = await carryOut(world, "calendar change", { ...Moved, members: { ...Moved.members, all_day: false } });
    expect(timed.error).toBe("not_allowed");
    const day = Date.UTC(2026, 9, 7);
    const allDay = await carryOut(world, "calendar change", {
      ...Moved,
      members: { title: "Dentist", start: day, end: day + 86_400_000, all_day: true, target: DENTIST.id },
    });
    expect(allDay.error).toBe("not_allowed");
    expect(world.google.changed).toEqual([]);
  });
});

describe("sylo calendar cancel", () => {
  test("proposes deleting the event it names, marked as reaching its guests when it has any", async () => {
    const { run, approvals, google } = calendar();
    const command = `sylo calendar cancel --id ${REVIEW.id}`;
    expect(await run.run(command)).toBe(refusal(definition("cancel")));
    expect(await run.run(command)).toBe(PENDING);
    await run.run(`sylo calendar cancel --id ${DENTIST.id}`);
    await run.run(`sylo calendar cancel --id ${TRIP.id}`);
    expect(approvals.proposed).toEqual([
      {
        namespace: "calendar",
        action: "cancel",
        kind: "delete",
        members: { what: "event", items: [REVIEW.id] },
        connection: GOOGLE.id,
        toOthers: true,
        // The delete's object names no one: its guests come with the proposal, for the rule that holds who a message reaches.
        reaches: ["ana@example.com", "bo@example.com"],
      },
      { namespace: "calendar", action: "cancel", kind: "delete", members: { what: "event", items: [DENTIST.id] }, connection: GOOGLE.id },
      { namespace: "calendar", action: "cancel", kind: "delete", members: { what: "event", items: [TRIP.id] }, connection: GOOGLE.id },
    ]);
    expect(google.deleted).toEqual([]);
  });

  test.for([
    [PARTY.id, "error not_allowed: Only the event's organizer can cancel it.\nhint: The person can decline the invitation in their calendar."],
    ["not an id!", "error invalid_flag_value: --id isn't an event id.\nhint: Take an id from sylo calendar list."],
    ["missing0099", "error not_found: The calendar has no event with that id.\nhint: Take an id from sylo calendar list."],
  ])("refuses %s, proposing nothing", async ([id, text]) => {
    const { run, approvals } = calendar();
    await run.run("sylo help calendar cancel");
    expect(await run.run(`sylo calendar cancel --id '${id}'`)).toBe(text);
    expect(approvals.proposed).toEqual([]);
  });

  const Approved: ApprovedAction = { kind: "delete", members: { what: "event", items: [REVIEW.id] }, connection: GOOGLE.id, run: "turn-1" };

  test("deletes it on Google, which emails its guests, and names who was told", async () => {
    const world = calendar();
    expect(await carryOut(world, "calendar cancel", Approved)).toEqual({
      text: 'Cancelled "Project review" on me@example.com\'s calendar, Wed 7 Oct 2026, 15:00 to 16:00 (Europe/Lisbon). ana@example.com, bo@example.com were told it was cancelled.',
      error: undefined,
      action: "calendar cancel",
      ran: true,
    });
    expect(world.google.deleted).toEqual([{ subject: "sub-me", id: REVIEW.id, sendUpdates: "all" }]);
    // Cancelled once, it is not cancelled again.
    expect((await carryOut(world, "calendar cancel", Approved)).text).toBe("error not_allowed: That event is cancelled already.");
    expect(world.google.deleted).toHaveLength(1);
  });

  test("deletes it on Outlook, which tells the guests itself; an event without guests tells no one", async () => {
    const world = calendar([OUTLOOK]);
    expect((await carryOut(world, "calendar cancel", { ...Approved, connection: OUTLOOK.id })).text).toBe(
      'Cancelled "Project review" on me@example.com\'s calendar, Wed 7 Oct 2026, 15:00 to 16:00 (Europe/Lisbon). ana@example.com, bo@example.com were told it was cancelled.',
    );
    expect((await carryOut(world, "calendar cancel", { ...Approved, connection: OUTLOOK.id, members: { what: "event", items: [TRIP.id] } })).text).toBe(
      'Cancelled "Lisbon trip" on me@example.com\'s calendar, Wed 7 Oct 2026 to Thu 8 Oct 2026, all day.',
    );
    expect(world.graph.deleted).toEqual([
      { subject: "sub-me", id: REVIEW.id },
      { subject: "sub-me", id: TRIP.id },
    ]);
  });

  test("names the account that lacks write access when Google refuses the delete", async () => {
    const world = calendar();
    world.google.readOnly = true;
    const outcome = await carryOut(world, "calendar cancel", Approved);
    expect(outcome.error).toBe("level_too_low");
    expect(world.google.deleted).toEqual([]);
  });

  test.for(PROVIDERS)("over %s, is interrupted, never retried, when the provider fails after taking the request", async ([, account]) => {
    const world = calendar([account]);
    world.google.writing = "fail";
    world.graph.writing = "fail";
    expect((await carryOut(world, "calendar cancel", { ...Approved, connection: account.id })).text).toBe(
      [
        "error interrupted: The request was cut off, so the event may or may not have been cancelled.",
        "hint: Check with sylo calendar read before cancelling it again.",
      ].join("\n"),
    );
  });

  test("refuses an object that isn't one event to cancel: a bug, so nothing is deleted", async () => {
    const world = calendar();
    const outcome = await carryOut(world, "calendar cancel", { ...Approved, members: { what: "email", items: [REVIEW.id] } });
    expect(outcome.error).toBe("internal_error");
    expect(world.google.deleted).toEqual([]);
  });
});
