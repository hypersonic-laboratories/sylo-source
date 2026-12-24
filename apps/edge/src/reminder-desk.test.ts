// The reminder desk on its own, in workerd, with a host of the test's making: what it does when saying or sending fails, when a reminder is
// cancelled while the alarm is mid-way, when keys change under the notices sealed ahead, and how many a turn sets across a resume. Each case here
// is one a review found broken in the desk, so each fails if its fix is taken out; the end-to-end flows are in reminders.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { SealedNotice } from "./notifier.ts";
import { moveReminder } from "./own-acts-host.ts";
import { ownWords } from "./own-words.ts";
import { NOTICES_AHEAD, RETRY_MS, ReminderDesk, type ReminderHost, type ReminderTurn } from "./reminders.ts";
import type { Sealer } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 2026-10-24 18:00 UTC, a Saturday. */
const EVENING = Date.UTC(2026, 9, 24, 18, 0);

interface Fake {
  readonly host: ReminderHost;
  readonly said: string[];
  readonly asked: (SealedNotice | undefined)[];
  readonly wakes: number[];
  /** The words of each notice sealed ahead. */
  readonly noticeLines: string[];
  readonly failures: unknown[];
  /** The names of the events logged. */
  readonly logged: string[];
  readonly broadcasts: ServerFrame[];
  clock: number;
  held: boolean;
  /** Keys that are unlocked but whose open fails for a reminder's words, as a record that cannot be read. */
  unreadable: boolean;
  /** Keys that are held but cannot open anything now, as a session whose time ran out (`held` still says the object is ready). */
  locked: boolean;
  /** The ids each message was written with. */
  readonly ids: (string | undefined)[];
  /** How many `say` calls have begun. */
  saying: number;
  era: string | undefined;
  /** The language the person set their app to; none in the default mode. */
  language: string | undefined;
  sealing: boolean;
  /** What `say` does: runs before the message counts as written. */
  sayHook: (text: string) => Promise<void>;
  askHook: (notice: SealedNotice | undefined) => Promise<boolean>;
}

/** What a case changes of the fake host: the ask's wait, or the chat's places. */
type Over = Partial<Pick<ReminderHost, "askTimeoutMs" | "place">>;

let counter = 0;

/** The table as releases before a contact's card could make a reminder made it. */
const BEFORE_REQUESTS = `CREATE TABLE reminders (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('active', 'fired')),
    zone TEXT NOT NULL,
    repeat TEXT CHECK (repeat IN ('daily', 'weekdays', 'weekly')),
    schedule TEXT,
    next INTEGER,
    owed_at INTEGER,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    fired_at INTEGER
  )`;

/** A host over `storage` whose keys seal nothing (the words are kept as they are; the desk's own storage is what is under test). */
function fake(storage: DurableObjectStorage, over: Over = {}): Fake {
  const state: Fake = {
    said: [],
    asked: [],
    wakes: [],
    noticeLines: [],
    failures: [],
    logged: [],
    broadcasts: [],
    clock: EVENING,
    held: true,
    locked: false,
    unreadable: false,
    ids: [],
    saying: 0,
    era: "core:1",
    language: undefined,
    sealing: true,
    sayHook: async () => {},
    askHook: async () => true,
    host: undefined as never,
  };
  const keys = {
    get unlocked() {
      return state.held && !state.locked;
    },
    seal: (_ctx: unknown, plain: Uint8Array) => plain.slice(),
    open: (_ctx: unknown, sealed: Uint8Array) => {
      if (state.locked || !state.held || state.unreadable) {
        throw new Error("sealed store locked");
      }
      return sealed.slice();
    },
  } as unknown as Sealer;
  const host: ReminderHost = {
    storage,
    keys,
    log: (event) => void state.logged.push(event),
    now: () => state.clock,
    held: () => state.held,
    sealNotice: (notice) => {
      if (!state.sealing || !state.held) {
        return undefined;
      }
      state.noticeLines.push("text" in notice ? notice.text : "");
      counter += 1;
      return { id: `n-${counter}`, envelope: `env-${counter}`, scope: "core" };
    },
    era: () => state.era,
    language: () => state.language,
    agent: () => "Sylo",
    ask: (notice) => {
      state.asked.push(notice);
      return state.askHook(notice);
    },
    say: async (words, messageId) => {
      state.saying += 1;
      state.ids.push(messageId);
      const text = words(state.clock);
      await state.sayHook(text);
      state.said.push(text);
    },
    broadcast: (frame) => void state.broadcasts.push(frame),
    sendTo: () => {},
    wakeAt: (at) => void state.wakes.push(at),
    failed: (error) => void state.failures.push(error),
    keepsPlace: () => false,
    place: { keep: () => false, drop: () => {}, dropAll: () => {} },
    ...over,
  };
  return Object.assign(state, { host });
}

/** A desk of a Durable Object of its own, handed to `body` with its fake host and the storage to look in. */
function withDesk(
  body: (desk: ReminderDesk, fakeHost: Fake, sql: SqlStorage, make: (more?: Over) => { desk: ReminderDesk; host: Fake }) => Promise<void>,
  over: Over = {},
): () => Promise<void> {
  return async () => {
    counter += 1;
    await runInDurableObject(syloStub(env, `reminder desk ${counter} ${crypto.randomUUID()}`), async (_instance, state) => {
      const host = fake(state.storage, over);
      const make = (more?: Over): { desk: ReminderDesk; host: Fake } => {
        const other = fake(state.storage, more);
        return { desk: new ReminderDesk(other.host), host: other };
      };
      await body(new ReminderDesk(host.host), host, state.storage.sql, make);
    });
  };
}

function rowsOf(sql: SqlStorage): { readonly id: string; readonly state: string; readonly next: number | null; readonly owed_at: number | null }[] {
  return sql.exec("SELECT id, state, next, owed_at FROM reminders ORDER BY created_at, id").toArray() as never;
}

function noticesOf(sql: SqlStorage, id?: string): { readonly fire_at: number; readonly nid: string; readonly era: string }[] {
  return (
    id === undefined
      ? sql.exec("SELECT fire_at, nid, era FROM reminder_notices ORDER BY fire_at")
      : sql.exec("SELECT fire_at, nid, era FROM reminder_notices WHERE id = ? ORDER BY fire_at", id)
  ).toArray() as never;
}

async function set(desk: ReminderDesk, host: Fake, text: string, ahead: number, repeat?: "daily"): Promise<string> {
  const added = await desk.add({ text, at: host.clock + ahead, zone: "UTC", ...(repeat === undefined ? {} : { repeat }) });
  if (!added.ok) {
    throw new Error(`not set: ${added.reason}`);
  }
  return added.id;
}

/** Moves the clock to a reminder's time and one second past. */
function pastDue(host: Fake, ahead: number): number {
  host.clock += ahead + 1000;
  return host.clock;
}

describe("a message that cannot be written when a reminder comes due", () => {
  it(
    "is owed and tried again after the pause, once, and the reminder has moved on in the meantime rather than coming due again",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Call mom", HOUR, "daily");
      const phase: { failing: boolean } = { failing: true };
      host.sayHook = async () => {
        if (phase.failing) {
          throw new Error("the thread is busy");
        }
      };
      const now = pastDue(host, HOUR);
      host.wakes.length = 0;
      await desk.due(now);
      expect(host.failures).toHaveLength(1);
      // Moved on first: its next time is tomorrow's, so the alarm finds nothing due; what is left is the message owed.
      const [row] = rowsOf(sql);
      expect(row).toMatchObject({ id, state: "active" });
      expect(Number(row?.next)).toBeGreaterThan(now);
      expect(row?.owed_at).not.toBeNull();
      // The alarm is asked for again after the pause, not at once and not a day from now.
      expect(host.wakes.length).toBeGreaterThan(0);
      expect(Math.min(...host.wakes)).toBe(now + RETRY_MS);
      // A second alarm before the pause finds nothing to fire; after it the message is written once and owes no more.
      phase.failing = false;
      host.clock = now + RETRY_MS;
      await desk.due(host.clock);
      await desk.due(host.clock + 1000);
      expect(host.said).toHaveLength(1);
      expect(host.said[0]).toContain("Reminder: Call mom");
      expect(rowsOf(sql)[0]?.owed_at).toBeNull();
    }),
  );

  it(
    "for a reminder that does not repeat is kept as fired until it is written, then dropped",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Pay rent", HOUR);
      const phase: { failing: boolean } = { failing: true };
      host.sayHook = async () => {
        if (phase.failing) {
          throw new Error("busy");
        }
      };
      const now = pastDue(host, HOUR);
      host.wakes.length = 0;
      await desk.due(now);
      expect(rowsOf(sql)[0]).toMatchObject({ state: "fired" });
      // Nothing active is left, yet the pause still comes: the owed message is not forgotten for want of a next time.
      expect(Math.min(...host.wakes)).toBe(now + RETRY_MS);
      phase.failing = false;
      await desk.due(now + RETRY_MS);
      expect(host.said).toEqual(["Reminder: Pay rent"]);
      // written, it stays readable as fired with nothing owed until the alarm lets it go (rule 878; reminders.test.ts covers the letting go)
      expect(rowsOf(sql)).toMatchObject([{ state: "fired", owed_at: null }]);
    }),
  );

  it.each([
    ["ko", "미리 알림: Call mom", "미리 알림: Call mom (예정 시각:"],
    ["es", "Recordatorio: Call mom", "Recordatorio: Call mom (programado:"],
    ["en", "Reminder: Call mom", "Reminder: Call mom (due "],
    [undefined, "Reminder: Call mom", "Reminder: Call mom (due "],
  ])("says a reminder in the person's language (%s), and when it was due late", (language, onTime, late) =>
    withDesk(async (desk, host) => {
      host.language = language;
      await set(desk, host, "Call mom", HOUR);
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      expect(host.said).toEqual([onTime]);
      expect(host.noticeLines.every((line) => line.startsWith(onTime.split("Call")[0] as string))).toBe(true);
      await set(desk, host, "Call mom", HOUR);
      host.held = false;
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      host.held = true;
      host.clock += 2 * HOUR;
      await desk.recover();
      expect(host.said[1]?.startsWith(late)).toBe(true);
      expect(host.said[1]).not.toContain("—");
    })(),
  );

  it(
    "says when it was due when it is written long after, as keys come back, and not when it is written at once",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Call mom", HOUR);
      // Keys go; the alarm shows the reminder by its notice and owes the message.
      host.held = false;
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      expect(rowsOf(sql)[0]).toMatchObject({ state: "fired" });
      // They come back two hours on.
      host.held = true;
      host.clock += 2 * HOUR;
      await desk.recover();
      expect(host.said).toEqual(["Reminder: Call mom (due Sat, Oct 24, 7:00 PM)"]);
      // written, it stays readable as fired with nothing owed until the alarm lets it go (rule 878; reminders.test.ts covers the letting go)
      expect(rowsOf(sql)).toMatchObject([{ state: "fired", owed_at: null }]);
      // Written on the alarm itself, it is not marked late.
      await set(desk, host, "Water the plants", HOUR);
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      expect(host.said.at(-1)).toBe("Reminder: Water the plants");
    }),
  );

  it(
    "is not written twice when keys come while the alarm is writing it",
    withDesk(async (desk, host) => {
      await set(desk, host, "Call mom", HOUR);
      let release: () => void = () => {};
      host.sayHook = () => new Promise<void>((resolve) => (release = resolve));
      const now = pastDue(host, HOUR);
      const firing = desk.due(now);
      await settle(() => host.saying === 1);
      expect(host.saying).toBe(1);
      const recovering = desk.recover();
      await settle(() => host.saying > 1, 5);
      release();
      await Promise.all([firing, recovering]);
      expect(host.said).toEqual(["Reminder: Call mom"]);
      expect(host.saying).toBe(1);
    }),
  );

  it(
    "keeps the message of a repeat's later time owed when keys come back while an earlier one is still being written",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Stand up", HOUR, "daily");
      // Keys are away when it first fires: its message is owed.
      host.held = false;
      host.clock += HOUR + 1000;
      const first = host.clock - 1000;
      await desk.due(host.clock);
      expect(rowsOf(sql)[0]?.owed_at).toBe(first);
      // A day on, keys are back; the owed message is being written when the next time comes due.
      host.held = true;
      host.clock += DAY;
      let release: () => void = () => {};
      host.sayHook = () => new Promise<void>((resolve) => (release = resolve));
      const recovering = desk.recover();
      await settle(() => host.saying === 1);
      const alarm = desk.due(host.clock);
      await settle(() => host.saying > 1, 5);
      host.sayHook = async () => {};
      release();
      await Promise.all([recovering, alarm]);
      // Both times were written, the earlier one saying when it was due, and nothing is left owed.
      expect(host.said).toHaveLength(2);
      expect(host.said[0]).toContain("(due ");
      expect(host.said[1]).toBe("Reminder: Stand up");
      expect(rowsOf(sql)[0]?.owed_at).toBeNull();
    }),
  );

  it(
    "does not settle a newer time of a repeat that came due while an earlier time's message was being written",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Stand up", HOUR, "daily");
      host.held = false;
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      const first = Number(rowsOf(sql)[0]?.owed_at);
      host.held = true;
      let release: () => void = () => {};
      host.sayHook = () => new Promise<void>((resolve) => (release = resolve));
      const recovering = desk.recover();
      await settle(() => host.saying === 1);
      // The repeat fires again while that is being written, as the alarm does once keys are back: it owes its own time.
      sql.exec("UPDATE reminders SET owed_at = ? WHERE id = ?", first + DAY, id);
      release();
      await recovering;
      expect(rowsOf(sql)[0]?.owed_at).toBe(first + DAY);
    }),
  );

  it(
    "stays owed, not dropped, while the keys cannot open it, and is written when they can",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Call mom", HOUR);
      // The object counts itself ready, but the keys have run out of time: nothing opens.
      host.locked = true;
      const now = pastDue(host, HOUR);
      await desk.due(now);
      expect(host.said).toEqual([]);
      expect(rowsOf(sql)[0]).toMatchObject({ state: "fired" });
      expect(rowsOf(sql)[0]?.owed_at).not.toBeNull();
      host.locked = false;
      await desk.recover();
      expect(host.said).toHaveLength(1);
      expect(host.said[0]).toContain("Reminder: Call mom");
      // written, it stays readable as fired with nothing owed until the alarm lets it go (rule 878; reminders.test.ts covers the letting go)
      expect(rowsOf(sql)).toMatchObject([{ state: "fired", owed_at: null }]);
    }),
  );

  it(
    "stops being owed, each time it fires, when the keys are unlocked and still cannot open the words, without waiting on itself",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Stand up", HOUR, "daily");
      host.unreadable = true;
      host.clock += HOUR + 1000;
      await desk.due(host.clock);
      expect(rowsOf(sql)[0]?.owed_at).toBeNull();
      // The next day it fires again in the same desk: it must finish, and count the unreadable words once more.
      host.clock += DAY;
      await desk.due(host.clock);
      expect(host.logged.filter((event) => event === "reminder.unopened")).toHaveLength(2);
      expect(host.said).toEqual([]);
      expect(rowsOf(sql)).toHaveLength(1);
    }),
  );

  it(
    "is written with the same id each time it is tried, so a try that was cut short does not leave two",
    withDesk(async (desk, host) => {
      await set(desk, host, "Call mom", HOUR);
      const phase: { failing: boolean } = { failing: true };
      host.sayHook = async () => {
        if (phase.failing) {
          throw new Error("cut short");
        }
      };
      const now = pastDue(host, HOUR);
      await desk.due(now);
      phase.failing = false;
      await desk.due(now + RETRY_MS);
      expect(host.ids).toHaveLength(2);
      expect(host.ids[0]).toBeDefined();
      expect(host.ids[1]).toBe(host.ids[0]);
    }),
  );
});

describe("a place in the chat that cannot be let go", () => {
  const stuck: Over = {
    place: {
      keep: () => false,
      drop: () => {
        throw new Error("transcript busy");
      },
      dropAll: () => {},
    },
  };

  it(
    "does not stop a cancel: the reminder is gone, and the failure is logged without its words",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Call mom", HOUR);
      host.held = false;
      await desk.due(pastDue(host, HOUR));
      expect(rowsOf(sql)[0]?.owed_at).not.toBeNull();
      expect(desk.cancel(id)).toBe("cancelled");
      expect(rowsOf(sql)).toEqual([]);
      expect(noticesOf(sql, id)).toEqual([]);
      expect(host.logged).toContain("reminder.failed");
    }, stuck),
  );

  it(
    "does not keep owing a reminder whose words cannot be opened: it is settled once, not tried again every alarm",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Call mom", HOUR);
      host.unreadable = true;
      await desk.due(pastDue(host, HOUR));
      expect(rowsOf(sql)).toEqual([]);
      expect(host.logged.filter((event) => event === "reminder.unopened")).toHaveLength(1);
      expect(host.failures).toEqual([]);
    }, stuck),
  );
});

/** Lets the pending promises of the alarm run to the `say` it waits in. */
async function settle(done: () => boolean, tries = 20): Promise<void> {
  for (let tried = 0; tried < tries && !done(); tried += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("a reminder that cannot be moved on", () => {
  it(
    "waits for the pause before the alarm is asked for again, never for a time already past",
    withDesk(async (desk, host, sql) => {
      await set(desk, host, "Call mom", HOUR);
      // The storage refuses the step that moves a reminder on, as a failing disk would.
      const stuck = new Proxy(host.host.storage, {
        get: (target, name) => {
          if (name === "transactionSync") {
            return () => {
              throw new Error("storage busy");
            };
          }
          const value = Reflect.get(target, name, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const broken = new ReminderDesk({ ...host.host, storage: stuck });
      const now = pastDue(host, HOUR);
      host.wakes.length = 0;
      await broken.due(now);
      expect(host.failures).toHaveLength(1);
      // Still due and not shown, so the next try waits for the pause; an ask for the time it was due would come at once, again and again.
      expect(rowsOf(sql)[0]).toMatchObject({ state: "active" });
      expect(host.said).toEqual([]);
      expect(host.wakes.length).toBeGreaterThan(0);
      expect(Math.min(...host.wakes)).toBe(now + RETRY_MS);
    }),
  );
});

describe("the alarm", () => {
  it(
    "does not show a reminder cancelled while it was showing an earlier one",
    withDesk(async (desk, host, sql) => {
      const first = await set(desk, host, "First", HOUR);
      const second = await set(desk, host, "Second", HOUR + 1);
      let release: () => void = () => {};
      host.sayHook = (text) => (text.includes("First") ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve());
      const now = pastDue(host, HOUR + 1);
      const firing = desk.due(now);
      await settle(() => host.said.length === 0 && sql.exec("SELECT 1 FROM reminders WHERE state = 'fired'").toArray().length > 0);
      // The person cancels the second while the first is being written.
      expect(desk.cancel(second)).toBe("cancelled");
      release();
      await firing;
      expect(host.said).toEqual(["Reminder: First"]);
      // Only the first was shown: the second is not counted as fired, nor moved on, for a person who had cancelled it.
      expect(host.logged.filter((event) => event === "reminder.fired")).toHaveLength(1);
      expect(rowsOf(sql).map((row) => row.id)).not.toContain(second);
      expect(first).not.toBe(second);
    }),
  );

  it(
    "makes good the notices sealed ahead of a repeat once it has moved on, while keys are held",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Stand up", HOUR, "daily");
      expect(noticesOf(sql, id)).toHaveLength(NOTICES_AHEAD);
      const now = pastDue(host, HOUR);
      await desk.due(now);
      const stock = noticesOf(sql, id);
      expect(stock).toHaveLength(NOTICES_AHEAD);
      expect(Math.min(...stock.map((notice) => notice.fire_at))).toBeGreaterThan(now);
      expect(Math.max(...stock.map((notice) => notice.fire_at))).toBeGreaterThan(now + (NOTICES_AHEAD - 1) * DAY);
    }),
  );

  it(
    "gives the backend's ask a limited wait, so a backend that never answers holds the alarm no longer",
    withDesk(
      async (desk, host) => {
        await set(desk, host, "Call mom", HOUR);
        host.held = false;
        host.askHook = () => new Promise<boolean>(() => {});
        host.clock += HOUR + 1000;
        const sends = await desk.due(host.clock);
        expect(sends).toHaveLength(1);
        const started = Date.now();
        await sends[0]?.();
        expect(Date.now() - started).toBeLessThan(2000);
        expect(host.asked).toHaveLength(1);
      },
      { askTimeoutMs: 50 },
    ),
  );
});

/** The person's own turn, which read nothing from outside: whatever it asks is theirs. */
const OWN: ReminderTurn = {};

describe("a reminder with a schedule", () => {
  const Water = [480, 600, 720, 840, 960, 1080, 1200];

  it(
    "keeps several times a day as one reminder, lists its schedule, and moves on to the next time of the day and then the next day",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: Water } });
      expect(added).toMatchObject({ ok: true, at: Date.UTC(2026, 9, 24, 20, 0) });
      expect(rowsOf(sql)).toHaveLength(1);
      expect(sql.exec("SELECT repeat FROM reminders").toArray()).toEqual([{ repeat: null }]);
      expect(desk.lines()).toMatchObject([{ text: "Drink water", at: Date.UTC(2026, 9, 24, 20, 0), schedule: { at: Water } }]);
      expect(desk.frame().reminders[0]).toMatchObject({ schedule: { at: Water } });
      await desk.due(pastDue(host, 2 * HOUR));
      expect(host.said).toEqual(["Reminder: Drink water"]);
      expect(rowsOf(sql)[0]).toMatchObject({ state: "active", next: Date.UTC(2026, 9, 25, 8, 0) });
    }),
  );

  it(
    "keeps days of the month, the last day among them, and a month without the day has no occurrence that month",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "Pay rent", at: host.clock + 1, zone: "UTC", schedule: { at: [540], dates: [1, -1] } });
      expect(added).toMatchObject({ ok: true, at: Date.UTC(2026, 9, 31, 9, 0) });
      expect(desk.lines()).toMatchObject([{ schedule: { at: [540], dates: [1, -1] } }]);
      await desk.due(pastDue(host, 6 * DAY + 15 * HOUR));
      expect(rowsOf(sql)[0]).toMatchObject({ next: Date.UTC(2026, 10, 1, 9, 0) });
      const thirty = await desk.add({ text: "Report", at: host.clock + 1, zone: "UTC", schedule: { at: [540], dates: [31] } });
      expect(thirty).toMatchObject({ ok: true, at: Date.UTC(2026, 11, 31, 9, 0) });
    }),
  );

  it(
    "gives an older client the coarse repeat when one word says it whole, and none when it does not",
    withDesk(async (desk, host, sql) => {
      const idOf = async (draft: Parameters<typeof desk.add>[0]): Promise<string> => {
        const added = await desk.add(draft);
        return added.ok ? added.id : "";
      };
      const standUp = await idOf({ text: "Stand up", at: host.clock + 1, zone: "UTC", schedule: { at: [540], days: [1, 2, 3, 4, 5] } });
      const gym = await idOf({ text: "Gym", at: host.clock + 1, zone: "UTC", schedule: { at: [540], days: [1, 4] } });
      const vitamins = await idOf({ text: "Vitamins", at: host.clock + 1, zone: "UTC", schedule: { at: [480] } });
      const repeats = new Map(
        sql
          .exec("SELECT id, repeat FROM reminders")
          .toArray()
          .map((row) => [row.id, row.repeat]),
      );
      expect([repeats.get(standUp), repeats.get(gym), repeats.get(vitamins)]).toEqual(["weekdays", null, "daily"]);
    }),
  );

  it(
    "is one reminder however many times it is asked for, and the repeat does not use up the turn's share",
    withDesk(async (desk, host, sql) => {
      const book = desk.bookFor(OWN, "turn-twin");
      const first = await book.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: Water } });
      expect(first).toMatchObject({ ok: true });
      for (let tried = 0; tried < 7; tried += 1) {
        const again = await book.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: Water } });
        expect(again).toMatchObject({ ok: true, already: true, id: first.ok ? first.id : "" });
      }
      expect(rowsOf(sql)).toHaveLength(1);
      expect(desk.activeCount()).toBe(1);
      // Other words, other times or another zone is another reminder.
      expect(await book.add({ text: "Drink tea", at: host.clock + 1, zone: "UTC", schedule: { at: Water } })).toMatchObject({ ok: true });
      expect(await book.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: [480] } })).toMatchObject({ ok: true });
      expect(await book.add({ text: "Drink water", at: host.clock + 1, zone: "Europe/Lisbon", schedule: { at: Water } })).toMatchObject({ ok: true });
      expect(rowsOf(sql)).toHaveLength(4);
    }),
  );

  it(
    "is one reminder when the words differ only as a person would not read them: case, spacing, punctuation and the form of the letters",
    withDesk(async (desk, host, sql) => {
      const schedule = { at: [540], days: [1, 2, 3, 4, 5] };
      const first = await desk.add({ text: "check the build", at: host.clock + 1, zone: "UTC", schedule });
      expect(first).toMatchObject({ ok: true });
      for (const text of ["Check the build", "CHECK THE BUILD.", "check   the build!", "Check the build…", "check the\u00a0build", "Ｃheck the build"]) {
        expect(await desk.add({ text, at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true, already: true, id: first.ok ? first.id : "" });
      }
      expect(rowsOf(sql)).toHaveLength(1);
      // Other words, a number or a symbol that changes them, or another schedule is another reminder.
      expect(await desk.add({ text: "Check the builds", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "Pay $5", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "pay 5", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      // A sign, a number mark or a decimal point changes what is said; a full stop that ends the line does not.
      expect(await desk.add({ text: "pay -5", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "call #2", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "call 2", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "room 10-12", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "room 10 12", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "mix 3.5", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "mix 35", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "Pay 5.", at: host.clock + 1, zone: "UTC", schedule })).toMatchObject({ ok: true, already: true });
      expect(await desk.add({ text: "check the build", at: host.clock + 1, zone: "UTC", schedule: { at: [600], days: [1, 2, 3, 4, 5] } })).toMatchObject({
        ok: true,
      });
      expect(rowsOf(sql)).toHaveLength(12);
    }),
  );

  it(
    "is one reminder when the same one-time reminder is set twice, and when a repeat is asked for as the word and as the schedule",
    withDesk(async (desk, host, sql) => {
      expect(await desk.add({ text: "Call mom", at: host.clock + HOUR, zone: "UTC" })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "Call mom", at: host.clock + HOUR, zone: "UTC" })).toMatchObject({ ok: true, already: true });
      expect(await desk.add({ text: "Stand up", at: host.clock + 1, zone: "UTC", repeat: "daily" })).toMatchObject({ ok: true });
      expect(await desk.add({ text: "Stand up", at: host.clock + 1, zone: "UTC", schedule: { at: [1080] } })).toMatchObject({ ok: true });
      expect(rowsOf(sql)).toHaveLength(2);
    }),
  );

  it(
    "keeps nothing for a schedule that names days and dates, or a time no day has",
    withDesk(async (desk, host, sql) => {
      expect(await desk.add({ text: "x", at: host.clock + 1, zone: "UTC", schedule: { at: [540], days: [1], dates: [1] } })).toEqual({
        ok: false,
        reason: "unavailable",
      });
      expect(await desk.add({ text: "x", at: host.clock + 1, zone: "UTC", schedule: { at: [540, 540] } })).toEqual({ ok: false, reason: "unavailable" });
      expect(rowsOf(sql)).toEqual([]);
    }),
  );
});

describe("lab: only code cancels a reminder", () => {
  it(
    "a writer flagged codeRemoves is refused whatever its words, turn or run, and the reminder stays; code's own book still cancels it",
    withDesk(async (desk, host) => {
      const made = await desk.bookFor(OWN, "turn-x").add({ text: "Call Sam", at: host.clock + HOUR, zone: "UTC" });
      const id = made.ok ? made.id : "";
      const whys: string[] = [];
      // the turn's model and a task run it started both hold the flag; each is the person's own and its check says yes
      const model: ReminderTurn = { ...OWN, codeRemoves: () => true, refused: (why) => void whys.push(why) };
      const task: ReminderTurn = { codeRemoves: () => true, refused: (why) => void whys.push(why) };
      expect(await desk.bookFor(model, "turn-y").cancel(id)).toBe("not_allowed");
      expect(await desk.bookFor(task, "run-y").cancel(id)).toBe("not_allowed");
      expect(whys).toEqual(["code", "code"]);
      expect(desk.activeCount()).toBe(1);
      // the default mode never sets the flag: as before
      expect(await desk.bookFor({ ...OWN, codeRemoves: () => false }, "turn-z").cancel("none")).toBe("unknown");
      expect(await desk.bookFor(OWN, "turn-w").cancel(id)).toBe("cancelled");
      expect(desk.activeCount()).toBe(0);
    }),
  );
});

describe("lab: reminders are the model's to set and cancel (no gates)", () => {
  it(
    "with no gates an add goes though the words check says no, in a turn or a task whose ask is not carried, and a cancel and a change go",
    withDesk(async (desk, host) => {
      const at = host.clock + HOUR;
      const open: ReminderTurn = {};
      const made = await desk.bookFor(open, "run-a").add({ text: "Call Sam", at, zone: "UTC" });
      expect(made.ok).toBe(true);
      const id = made.ok ? made.id : "";
      expect(await desk.bookFor(open, "run-b").cancel(id)).toBe("cancelled");
      expect(desk.activeCount()).toBe(0);
    }),
  );

  it(
    "an add the code made first is not set twice by the model's: the same words at the same time answer already set",
    withDesk(async (desk, host) => {
      const at = host.clock + HOUR;
      const first = await desk.bookFor(OWN, "turn-code").add({ text: "Call Sam", at, zone: "UTC" });
      const again = await desk.bookFor({}, "run-model").add({ text: "Call Sam", at, zone: "UTC" });
      expect(first.ok && again.ok && again.already === true && again.id === first.id).toBe(true);
      expect(desk.activeCount()).toBe(1);
    }),
  );
});

describe("the notices sealed ahead", () => {
  it(
    "are sealed again under the current keys when the keys' epoch has moved on, as a device removal moves it",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Stand up", HOUR, "daily");
      const before = noticesOf(sql, id);
      expect(before).toHaveLength(NOTICES_AHEAD);
      expect(new Set(before.map((notice) => notice.era))).toEqual(new Set(["core:1"]));
      // Nothing changes while the epoch is the same.
      desk.refill();
      expect(noticesOf(sql, id).map((notice) => notice.nid)).toEqual(before.map((notice) => notice.nid));
      // A device is removed: the epoch moves, and every notice under the old one is replaced.
      host.era = "core:2";
      desk.refill();
      const after = noticesOf(sql, id);
      expect(after).toHaveLength(NOTICES_AHEAD);
      expect(new Set(after.map((notice) => notice.era))).toEqual(new Set(["core:2"]));
      expect(after.some((notice) => before.some((old) => old.nid === notice.nid))).toBe(false);
    }),
  );

  it(
    "are deleted at once when the epoch has moved on even while no keys are held, so none is sent after, and made again when keys come back",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Stand up", HOUR, "daily");
      host.held = false;
      host.era = "core:2";
      desk.refill();
      expect(noticesOf(sql, id)).toEqual([]);
      // The alarm now asks the backend with no notice, so the push has no words of the person's.
      host.clock += HOUR + 1000;
      const sends = await desk.due(host.clock);
      await sends[0]?.();
      expect(host.asked).toEqual([undefined]);
      host.held = true;
      await desk.recover();
      const after = noticesOf(sql, id);
      expect(after).toHaveLength(NOTICES_AHEAD);
      expect(new Set(after.map((notice) => notice.era))).toEqual(new Set(["core:2"]));
    }),
  );

  it(
    "are not all dropped when keys are, which is when the alarm needs them",
    withDesk(async (desk, host, sql) => {
      const id = await set(desk, host, "Stand up", HOUR, "daily");
      host.held = false;
      host.era = undefined;
      desk.forget();
      expect(noticesOf(sql, id)).toHaveLength(NOTICES_AHEAD);
    }),
  );
});

describe("a reminder changed in place", () => {
  const mine: ReminderTurn = { changes: () => Promise.resolve(true) };

  it(
    "keeps its id, moves its time and words together, and seals the notice again for the new time alone",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "call the dentist", at: host.clock + 14 * HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const book = desk.bookFor(mine, "turn-c1");
      expect(await book.change?.(id, { text: "ask about the night guard", at: host.clock + 40 * HOUR, zone: "UTC" })).toEqual({
        ok: true,
        at: host.clock + 40 * HOUR,
      });
      expect(desk.lines()).toEqual([{ id, at: host.clock + 40 * HOUR, zone: "UTC", text: "ask about the night guard" }]);
      expect(sql.exec("SELECT fire_at FROM reminder_notices WHERE id = ?", id).toArray()).toEqual([{ fire_at: host.clock + 40 * HOUR }]);
      expect(host.noticeLines.at(-1)).toBe("Reminder: ask about the night guard");
      expect(host.broadcasts.at(-1)).toMatchObject({ type: "reminders", reminders: [{ id, text: "ask about the night guard" }] });
      expect(host.wakes.at(-1)).toBe(host.clock + 40 * HOUR);
      // It fires once, at the new time, with the new words.
      await desk.due(pastDue(host, 15 * HOUR));
      expect(host.said).toEqual([]);
      await desk.due(pastDue(host, 25 * HOUR));
      expect(host.said).toEqual(["Reminder: ask about the night guard"]);
    }),
  );

  it(
    "seals the notice again when only the words change, so the notification says the new ones",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "old", at: host.clock + HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const before = sql.exec("SELECT nid FROM reminder_notices WHERE id = ?", id).toArray();
      await desk.bookFor(mine, "turn-c2").change?.(id, { text: "new", at: host.clock + HOUR, zone: "UTC" });
      const after = sql.exec("SELECT nid FROM reminder_notices WHERE id = ?", id).toArray();
      expect(after).toHaveLength(1);
      expect(after).not.toEqual(before);
      expect(host.noticeLines.at(-1)).toBe("Reminder: new");
    }),
  );

  it(
    "makes one that fires once repeat and one that repeats fire once, with the repeat and schedule kept to match",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "Drink water", at: host.clock + HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const book = desk.bookFor(mine, "turn-c3");
      await book.change?.(id, { text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: [480] } });
      expect(sql.exec("SELECT repeat, schedule IS NOT NULL AS kept FROM reminders").toArray()).toEqual([{ repeat: "daily", kept: 1 }]);
      expect(desk.lines()).toMatchObject([{ id, at: Date.UTC(2026, 9, 25, 8, 0), schedule: { at: [480] } }]);
      await book.change?.(id, { text: "Drink water", at: host.clock + DAY, zone: "UTC" });
      expect(sql.exec("SELECT repeat, schedule, next FROM reminders").toArray()).toEqual([{ repeat: null, schedule: null, next: host.clock + DAY }]);
      expect(sql.exec("SELECT count(*) AS n FROM reminder_notices").one().n).toBe(1);
    }),
  );

  it(
    "changes a reminder when the list is full, and counts as none of the turn's",
    withDesk(async (desk, host) => {
      const ids: string[] = [];
      for (let each = 1; each <= 20; each += 1) {
        const added = await desk.add({ text: `n ${each}`, at: host.clock + each * HOUR, zone: "UTC" });
        ids.push(added.ok ? added.id : "");
      }
      const book = desk.bookFor(mine, "turn-c4");
      for (const [index, id] of ids.slice(0, 6).entries()) {
        expect(await book.change?.(id, { text: `m ${index}`, at: host.clock + 50 * HOUR, zone: "UTC" })).toMatchObject({ ok: true });
      }
    }),
  );

  it(
    "leaves everything as it was for an id it does not hold, one already fired, a time that has passed, a twin, and the very same reminder",
    withDesk(async (desk, host, sql) => {
      const one = await desk.add({ text: "one", at: host.clock + HOUR, zone: "UTC" });
      await desk.add({ text: "two", at: host.clock + 2 * HOUR, zone: "UTC" });
      const id = one.ok ? one.id : "";
      const book = desk.bookFor(mine, "turn-c5");
      const rows = JSON.stringify(sql.exec("SELECT id, next, sealed FROM reminders ORDER BY id").toArray());
      const notices = JSON.stringify(sql.exec("SELECT * FROM reminder_notices ORDER BY id, fire_at").toArray());
      const told = host.broadcasts.length;
      expect(await book.change?.("m-zzzzzzzzzz", { text: "x", at: host.clock + HOUR, zone: "UTC" })).toEqual({ ok: false, reason: "unknown" });
      expect(await book.change?.(id, { text: "one", at: host.clock - HOUR, zone: "UTC" })).toEqual({ ok: false, reason: "unavailable" });
      expect(await book.change?.(id, { text: "Two.", at: host.clock + 2 * HOUR, zone: "UTC" })).toEqual({ ok: false, reason: "present" });
      expect(await book.change?.(id, { text: "one", at: host.clock + HOUR, zone: "UTC" })).toEqual({ ok: true, at: host.clock + HOUR, already: true });
      expect(JSON.stringify(sql.exec("SELECT id, next, sealed FROM reminders ORDER BY id").toArray())).toBe(rows);
      expect(JSON.stringify(sql.exec("SELECT * FROM reminder_notices ORDER BY id, fire_at").toArray())).toBe(notices);
      expect(host.broadcasts).toHaveLength(told);
      host.sayHook = async () => {
        throw new Error("not now");
      };
      await desk.due(pastDue(host, HOUR));
      expect(sql.exec("SELECT state FROM reminders WHERE id = ?", id).toArray()).toEqual([{ state: "fired" }]);
      expect(await book.change?.(id, { text: "later", at: host.clock + 9 * HOUR, zone: "UTC" })).toEqual({ ok: false, reason: "unknown" });
    }),
  );

  it(
    "says a message still owed first, with the words it fired with, and changes nothing while that cannot be said",
    withDesk(async (desk, host) => {
      const added = await desk.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: [1200] } });
      const id = added.ok ? added.id : "";
      host.sayHook = async () => {
        throw new Error("not now");
      };
      await desk.due(pastDue(host, 2 * HOUR));
      const draft = { text: "Call Anna", at: host.clock + 5 * DAY, zone: "UTC" };
      const book = desk.bookFor(mine, "turn-c6");
      expect(await book.change?.(id, draft)).toEqual({ ok: false, reason: "unavailable" });
      expect(desk.lines()).toMatchObject([{ id, text: "Drink water" }]);
      host.sayHook = async () => {};
      expect(await book.change?.(id, draft)).toMatchObject({ ok: true });
      expect(host.said).toEqual(["Reminder: Drink water"]);
      await desk.recover();
      expect(host.said).toEqual(["Reminder: Drink water"]);
      expect(desk.lines()).toMatchObject([{ id, text: "Call Anna", at: draft.at }]);
    }),
  );

  // Second review, R3: nothing is awaited between the check and the write.
  it(
    "asks whether it may only once a message still owed is said",
    withDesk(async (desk, host) => {
      const added = await desk.add({ text: "Drink water", at: host.clock + 1, zone: "UTC", schedule: { at: [1200] } });
      const id = added.ok ? added.id : "";
      host.sayHook = async () => {
        throw new Error("not now");
      };
      await desk.due(pastDue(host, 2 * HOUR));
      let own = true;
      host.sayHook = async () => {
        own = false;
      };
      const book = desk.bookFor({ ...mine, changes: () => Promise.resolve(own ? (true as const) : ("owner" as const)) }, "turn-c10");
      expect(await book.change?.(id, { text: "x", at: host.clock + DAY, zone: "UTC" })).toEqual({ ok: false, reason: "not_allowed" });
      expect(host.said).toEqual(["Reminder: Drink water"]);
      expect(desk.lines()).toMatchObject([{ id, text: "Drink water" }]);
    }),
  );

  // Review M3: the same schedule from a later day is a change, kept and told as it is kept.
  it(
    "moves the start of a repeat, and a zone alone",
    withDesk(async (desk, host) => {
      const added = await desk.add({ text: "Vitamins", at: host.clock + 1, zone: "UTC", schedule: { at: [540] } });
      const id = added.ok ? added.id : "";
      const book = desk.bookFor(mine, "turn-c7");
      const start = Date.UTC(2026, 10, 4, 9, 0);
      expect(await book.change?.(id, { text: "Vitamins", at: start, zone: "UTC", schedule: { at: [540] } })).toEqual({ ok: true, at: start });
      expect(desk.lines()).toMatchObject([{ id, at: start }]);
      expect(await book.change?.(id, { text: "Vitamins", at: start, zone: "UTC", schedule: { at: [540] } })).toEqual({ ok: true, at: start, already: true });
      const there = await book.change?.(id, { text: "Vitamins", at: start, zone: "Asia/Seoul", schedule: { at: [540] } });
      expect(there).toEqual({ ok: true, at: Date.UTC(2026, 10, 5, 0, 0) });
      expect(desk.lines()).toMatchObject([{ id, zone: "Asia/Seoul" }]);
    }),
  );

  it(
    "keeps the reminder and its notices as they were when sealing them again fails part way",
    withDesk(async (desk, host, sql) => {
      const added = await desk.add({ text: "one", at: host.clock + HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const kept = JSON.stringify([sql.exec("SELECT * FROM reminders").toArray(), sql.exec("SELECT * FROM reminder_notices").toArray()]);
      const broken = host.host as { sealNotice: ReminderHost["sealNotice"] };
      broken.sealNotice = () => {
        throw new Error("no");
      };
      expect(await desk.bookFor(mine, "turn-c8").change?.(id, { text: "two", at: host.clock + 2 * HOUR, zone: "UTC" })).toEqual({
        ok: false,
        reason: "unavailable",
      });
      expect(JSON.stringify([sql.exec("SELECT * FROM reminders").toArray(), sql.exec("SELECT * FROM reminder_notices").toArray()])).toBe(kept);
    }),
  );

  it(
    "shows the check the reminder as it is and as it would be, and asks it nothing for one it does not hold",
    withDesk(async (desk, host) => {
      const added = await desk.add({ text: "call the dentist", at: host.clock + 14 * HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const asked: unknown[] = [];
      const changes = async (change: unknown) => {
        asked.push(change);
        return true as const;
      };
      const book = desk.bookFor({ ...mine, changes }, "turn-c9");
      await book.change?.("m-zzzzzzzzzz", { text: "x", at: host.clock + HOUR, zone: "UTC" });
      expect(asked).toEqual([]);
      await book.change?.(id, { text: "ask", at: host.clock + 1, zone: "UTC", schedule: { at: [540], days: [1] } });
      expect(asked).toEqual([
        { was: "call the dentist; 2026-10-25 08:00 (UTC); repeats: no, once", will: "ask; 2026-10-24 18:00 (UTC); repeats: on Monday at 09:00" },
      ]);
    }),
  );

  it(
    "changes nothing without keys, or in work whose host says it may not",
    withDesk(async (desk, host) => {
      const added = await desk.add({ text: "one", at: host.clock + HOUR, zone: "UTC" });
      const id = added.ok ? added.id : "";
      const draft = { text: "x", at: host.clock + 2 * HOUR, zone: "UTC" };
      const whys: string[] = [];
      const refused = (why: string): void => void whys.push(why);
      expect(desk.bookFor({}, "t").change).toBeUndefined();
      expect(await desk.bookFor({ ...mine, changes: () => Promise.resolve("owner" as const), refused }, "t").change?.(id, draft)).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(await desk.bookFor({ ...mine, changes: () => Promise.resolve(false), refused }, "t").change?.(id, draft)).toEqual({
        ok: false,
        reason: "not_asked",
      });
      expect(await desk.bookFor({ ...mine, changes: () => Promise.resolve("unchecked" as const), refused }, "t").change?.(id, draft)).toEqual({
        ok: false,
        reason: "unchecked",
      });
      expect(whys).toEqual(["owner", "not_asked"]);
      host.locked = true;
      expect(await desk.bookFor(mine, "t").change?.(id, draft)).toEqual({ ok: false, reason: "unavailable" });
      host.locked = false;
      expect(desk.lines()).toMatchObject([{ text: "one", at: host.clock + HOUR }]);
    }),
  );
});

describe("the person's own words", () => {
  it("reads their me as the reminder's you, ignores case and punctuation, and takes no word of anyone else's", () => {
    expect(ownWords("Call your mom.", ["remind me to call my Mom tonight"])).toBe(true);
    expect(ownWords("Take the bins out", ["Remind me: take the bins out at 7"])).toBe(true);
    expect(ownWords("Don’t forget the keys", ["remind me don't forget the keys"])).toBe(true);
    expect(ownWords("Call mom about the rx-4c1e plan", ["remind me to call mom"])).toBe(false);
    expect(ownWords("", ["remind me"])).toBe(false);
    expect(ownWords("Call mom", [])).toBe(false);
  });

  it("takes a possessive for the name and a number stuck to its unit for both", () => {
    expect(ownWords("Call Sam", ["Remind me to call Sam's dad"])).toBe(true);
    expect(ownWords("Call Sam's dad", ["Remind me to call Sam"])).toBe(false);
    expect(ownWords("Call at 9am", ["remind me to call at 9 am"])).toBe(true);
    expect(ownWords("Call at 9 am", ["remind me to call at 9am"])).toBe(true);
  });
});

describe("a reminder made from a contact's card", () => {
  const Card = "AAAAAAAAAAAAAAAAAAAAAA";
  const Other = "BBBBBBBBBBBBBBBBBBBBBB";
  const Words = "A contact's request";
  const mine: ReminderTurn = { changes: () => Promise.resolve(true) };

  const coming = (desk: ReminderDesk): string[] => {
    const lines = desk.lines();
    return lines === "unavailable" ? [] : lines.map((line) => line.id);
  };

  async function fromCard(desk: ReminderDesk, host: Fake, request = Card, ahead = HOUR): Promise<string> {
    const before = coming(desk);
    const placed = desk.placeRequest(request, { at: host.clock + ahead, zone: "UTC" });
    expect(placed.outcome).toBe("made");
    placed.tell();
    const [id] = coming(desk).filter((each) => !before.includes(each));
    return id ?? "";
  }

  it(
    "is kept, listed and told as the fixed words with the record's id beside them, and never logs the id",
    withDesk(async (desk, host) => {
      const id = await fromCard(desk, host);
      expect(desk.lines()).toEqual([{ id, at: host.clock + HOUR, zone: "UTC", text: Words, request: Card }]);
      expect(host.broadcasts.at(-1)).toMatchObject({ type: "reminders", reminders: [{ id, text: Words, request: Card }] });
      expect(host.noticeLines).toEqual([`Reminder: ${Words}`]);
      expect(host.logged).toEqual(["reminder.set"]);
      // Without keys neither the words nor the id is told.
      host.held = false;
      expect(desk.frame().reminders).toEqual([{ id, at: host.clock + HOUR, zone: "UTC" }]);
    }),
  );

  it(
    "tells nobody and asks for no alarm before its caller says it is kept",
    withDesk(async (desk, host) => {
      const [told, woken] = [host.broadcasts.length, host.wakes.length];
      const placed = desk.placeRequest(Card, { at: host.clock + HOUR, zone: "UTC" });
      expect(placed.outcome).toBe("made");
      expect([host.broadcasts.length, host.wakes.length, host.logged]).toEqual([told, woken, []]);
      placed.tell();
      expect([host.broadcasts.length, host.wakes.length, host.logged]).toEqual([told + 1, woken + 1, ["reminder.set"]]);
    }),
  );

  it(
    "fires and is listed as fired in the fixed words, with keys and without them",
    withDesk(async (desk, host) => {
      await fromCard(desk, host);
      await fromCard(desk, host, Other, 2 * HOUR);
      await desk.due(pastDue(host, HOUR));
      expect(host.said).toEqual([`Reminder: ${Words}`]);
      host.held = false;
      for (const send of await desk.due(pastDue(host, HOUR))) {
        await send();
      }
      expect(host.asked).toHaveLength(1);
      expect(host.asked[0]).toBeDefined();
      host.held = true;
      await desk.recover();
      expect(host.said).toEqual([`Reminder: ${Words}`, `Reminder: ${Words}`]);
      const fired = desk.fired();
      expect(fired === "unavailable" ? fired : fired.map((line) => [line.text, line.request])).toEqual([
        [Words, Other],
        [Words, Card],
      ]);
      expect(new Set(host.noticeLines)).toEqual(new Set([`Reminder: ${Words}`]));
      expect(host.ids.join()).not.toContain(Card);
    }),
  );

  it(
    "is never the match of an add of the same words and time, and two cards make two, one card one",
    withDesk(async (desk, host) => {
      const first = await fromCard(desk, host);
      const own = await desk.add({ text: Words, at: host.clock + HOUR, zone: "UTC" });
      expect(own).toMatchObject({ ok: true });
      expect(own).not.toHaveProperty("already");
      expect(await desk.add({ text: Words, at: host.clock + HOUR, zone: "UTC" })).toMatchObject({ already: true });
      await fromCard(desk, host, Other);
      const told = host.broadcasts.length;
      const again = desk.placeRequest(Card, { at: host.clock + HOUR, zone: "UTC" });
      again.tell();
      expect(again.outcome).toBe("made");
      expect(host.broadcasts).toHaveLength(told);
      expect(coming(desk).filter((id) => id === first)).toHaveLength(1);
      expect(desk.requests()).toEqual(new Set([Card, Other]));
      const lines = desk.lines();
      expect(lines === "unavailable" ? lines : lines.map((line) => line.request).sort()).toEqual([Card, Other, undefined]);
    }),
  );

  it(
    "takes no id that is not a record's, no time that has passed, and no id from a draft a command gives an add",
    withDesk(async (desk, host) => {
      expect(desk.placeRequest("Bring the folder", { at: host.clock + HOUR, zone: "UTC" })).toMatchObject({ outcome: "unavailable" });
      expect(desk.placeRequest(Card, { at: host.clock - HOUR, zone: "UTC" })).toMatchObject({ outcome: "unavailable" });
      const draft = { text: Words, at: host.clock + HOUR, zone: "UTC", request: Card };
      expect(await desk.bookFor(mine, "turn-r0").add(draft)).toMatchObject({ ok: true });
      expect((desk.lines() as object[])[0]).not.toHaveProperty("request");
    }),
  );

  it(
    "keeps both words and id when its time changes, and new words, the same ones too, let the id go",
    withDesk(async (desk, host) => {
      const id = await fromCard(desk, host);
      const book = desk.bookFor(mine, "turn-r1");
      const at = host.clock + 3 * HOUR;
      expect(await book.change?.(id, { text: Words, at, zone: "UTC", request: Card })).toEqual({ ok: true, at });
      expect(desk.lines()).toEqual([{ id, at, zone: "UTC", text: Words, request: Card }]);
      // Neither another record's id nor words of someone's beside the id is taken.
      expect(await book.change?.(id, { text: "Bring the blue folder", at, zone: "UTC", request: Card })).toEqual({ ok: true, at });
      expect(desk.lines()).toEqual([{ id, at, zone: "UTC", text: "Bring the blue folder" }]);
      const second = await fromCard(desk, host);
      expect(await book.change?.(second, { text: Words, at: host.clock + HOUR, zone: "UTC" })).toEqual({ ok: true, at: host.clock + HOUR });
      expect((desk.lines() as object[])[0]).not.toHaveProperty("request");
      expect(await book.change?.(second, { text: Words, at, zone: "UTC", request: Other })).toMatchObject({ ok: true });
      expect(JSON.stringify(desk.lines())).not.toContain('request":');
    }),
  );

  it(
    "keeps its words and lets the id go when the record does, whether it is coming, fired or owed, and another card keeps its own",
    withDesk(async (desk, host, sql) => {
      await fromCard(desk, host);
      await fromCard(desk, host, Card, 2 * HOUR);
      await desk.due(pastDue(host, HOUR));
      host.held = false;
      await desk.due(pastDue(host, HOUR));
      // Without keys nothing can be read, so nothing is dropped and it is asked for again when they come.
      expect(desk.dropRequests(() => true)).toBe(false);
      host.held = true;
      await fromCard(desk, host, Card, HOUR);
      const kept = await fromCard(desk, host, Other, 2 * HOUR);
      expect(desk.dropRequests((request) => request === Card)).toBe(true);
      expect(sql.exec("SELECT id FROM reminders WHERE request IS NOT NULL").toArray()).toEqual([{ id: kept }]);
      expect(host.broadcasts.at(-1)).toMatchObject({ reminders: [{ text: Words }, { text: Words, request: Other }] });
      await desk.recover();
      await desk.due(pastDue(host, HOUR));
      expect(host.said).toEqual([`Reminder: ${Words}`, `Reminder: ${Words}`, `Reminder: ${Words}`]);
    }),
  );

  it(
    "tells nobody where no reminder lost an id",
    withDesk(async (desk, host, _sql, make) => {
      await set(desk, host, "Call mom", HOUR);
      await fromCard(desk, host);
      // As after a start: nothing is remembered of what the connections were last told.
      const again = make();
      expect(again.desk.dropRequests(() => false)).toBe(true);
      expect(again.host.broadcasts).toEqual([]);
    }),
  );

  it(
    "loses an id left beside other words, as code that knew no cards would leave it, whichever records are gone",
    withDesk(async (desk, host, sql) => {
      const id = await fromCard(desk, host);
      const kept = await fromCard(desk, host, Other, 2 * HOUR);
      sql.exec("UPDATE reminders SET sealed = ? WHERE id = ?", new TextEncoder().encode("Bring the blue folder"), id);
      expect(desk.dropRequests(() => false)).toBe(true);
      expect(sql.exec("SELECT id FROM reminders WHERE request IS NOT NULL").toArray()).toEqual([{ id: kept }]);
    }),
  );

  it(
    "is moved in place when the person's own words move it, and an ordinary one as it always was",
    withDesk(async (desk, host) => {
      const id = await fromCard(desk, host);
      const own = await set(desk, host, "Call mom", HOUR);
      const told: unknown[] = [];
      const deps = {
        turns: { current: () => "turn-r2" },
        reminders: desk,
        cardsFor: () => ({ todo: async () => {}, reminder: async (change: unknown) => void told.push(change) }),
        log: () => {},
      } as unknown as Parameters<typeof moveReminder>[0];
      const at = host.clock + 5 * HOUR;
      expect(await moveReminder(deps, id, { at, zone: "UTC" })).toBe("edited");
      expect(told).toEqual([{ change: "set", line: { id, at, zone: "UTC", text: Words, request: Card } }]);
      expect(await moveReminder(deps, own, { at, zone: "UTC" })).toBe("edited");
      const lines = desk.lines();
      expect(lines === "unavailable" ? lines : lines.map((line) => [line.text, line.at, line.request]).sort()).toEqual([
        [Words, at, Card],
        ["Call mom", at, undefined],
      ]);
      expect(await moveReminder(deps, "m-aaaaaaaaaa", { at, zone: "UTC" })).toBe("gone");
    }),
  );

  it("reads a storage made before a card could make one: its reminders are listed and fire, and it takes one from a card", async () => {
    await runInDurableObject(syloStub(env, `reminder desk old ${crypto.randomUUID()}`), async (_instance, state) => {
      const { sql } = state.storage;
      sql.exec("DROP TABLE IF EXISTS reminders");
      sql.exec(BEFORE_REQUESTS);
      const host = fake(state.storage);
      const insert = "INSERT INTO reminders (id, state, zone, next, sealed, created_at) VALUES (?, 'active', 'UTC', ?, ?, ?)";
      sql.exec(insert, "m-aaaaaaaaaa", host.clock + HOUR, new TextEncoder().encode("Call mom"), host.clock);
      const desk = new ReminderDesk(host.host);
      expect(desk.lines()).toEqual([{ id: "m-aaaaaaaaaa", at: host.clock + HOUR, zone: "UTC", text: "Call mom" }]);
      await fromCard(desk, host, Card, 2 * HOUR);
      await desk.due(pastDue(host, 2 * HOUR));
      expect(host.said).toEqual(["Reminder: Call mom (due Sat, Oct 24, 7:00 PM)", `Reminder: ${Words}`]);
      // Made again on the same storage, it adds no second column and loses nothing.
      const again = new ReminderDesk(fake(state.storage).host);
      expect(again.activeCount()).toBe(0);
    });
  });
});
