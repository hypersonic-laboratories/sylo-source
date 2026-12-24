// The signed-in build's adapter (./live.ts), run as the screen runs it: its hooks called again after each change, over the real Unlock Log
// core (core/unlock-log: UnlockLogCore, its entries, receipts and keeper, and the core's own hook) with a faked backend and a faked reader
// under it. The reader stands in for the crypto core, as core-reader.ts says a test may: it opens what the test sealed and says what the
// test tells it to of each check. What the designed screen then shows is read from here; nothing draws.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutinesFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { RoutineEvent } from "@/core/chat/store";
import type { LogReader } from "@/core/unlock-log/core-reader";
import type { Suspect } from "@/core/unlock-log/entries";

import { memoryStore } from "../../core/platform/device-store";
import { LogKeeper } from "../../core/unlock-log/keeper";
import { NOT_YET_LOGGED_MS } from "../../core/unlock-log/receipts";
import { UnlockLogCore, WATCH_MS } from "../../core/unlock-log/unlock-log-core";
import { checkWords, entryWords, failureWords, LOG_WORDS } from "../../core/unlock-log/words";
import { REST_MS, takesPress } from "../chat/cards/rest";
import { type LogScreen, useLiveUnlockLog, useLogScreen } from "./live";
import { type EntryRow, type LogView, PAGE } from "./model";

// A screen's hooks, kept between calls as React keeps them: state and refs by the order they are asked for, effects run after each call
// when what they depend on changed. `close` ends the screen: its effects are undone and its own state is gone.
const screen = vi.hoisted(() => ({
  cells: [] as unknown[],
  at: 0,
  queued: [] as { run: () => unknown; deps: readonly unknown[] | undefined }[],
  effects: [] as { deps: readonly unknown[] | undefined; undo: unknown }[],
  session: { unlockLog: undefined as unknown },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useState: <T>(first: T | (() => T)) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = typeof first === "function" ? (first as () => T)() : first;
    const set = (next: T | ((before: T) => T)) => {
      screen.cells[at] = typeof next === "function" ? (next as (before: T) => T)(screen.cells[at] as T) : next;
    };
    return [screen.cells[at] as T, set];
  },
  useRef: <T>(first: T) => {
    const at = screen.at++;
    if (!(at in screen.cells)) screen.cells[at] = { current: first };
    return screen.cells[at] as { current: T };
  },
  useMemo: <T>(make: () => T) => make(),
  useEffect: (run: () => unknown, deps?: readonly unknown[]) => {
    screen.queued.push({ run, deps });
  },
  useSyncExternalStore: <T>(_subscribe: unknown, getSnapshot: () => T) => getSnapshot(),
}));
// live.ts names these by the app's alias, which only the app's bundler knows
vi.mock("@/core/unlock-log/use-unlock-log", () => import("../../core/unlock-log/use-unlock-log"));
vi.mock("@/session/session", () => ({
  useSession: <T>(pick: (state: typeof screen.session) => T) => pick(screen.session),
}));

/** Calls the screen's hooks once more and runs the effects whose dependencies changed. A state set while drawing is drawn again, as React does. */
function draw<T>(hooks: () => T): T {
  let shown: T;
  let before: string;
  do {
    before = JSON.stringify(screen.cells.map((cell) => (typeof cell === "object" ? null : cell)));
    screen.at = 0;
    screen.queued = [];
    shown = hooks();
  } while (JSON.stringify(screen.cells.map((cell) => (typeof cell === "object" ? null : cell))) !== before);
  screen.queued.forEach(({ run, deps }, at) => {
    const had = screen.effects[at];
    const isSame = had?.deps !== undefined && deps !== undefined && deps.length === had.deps.length && deps.every((dep, i) => Object.is(dep, had.deps?.[i]));
    if (isSame) return;
    if (typeof had?.undo === "function") had.undo();
    screen.effects[at] = { deps, undo: run() };
  });
  return shown;
}

function close(): void {
  for (const effect of screen.effects) {
    if (typeof effect.undo === "function") effect.undo();
  }
  screen.cells = [];
  screen.effects = [];
}

const ZONE = "Europe/Lisbon";
/** Monday 12 October 2026, 09:41 in Lisbon. */
const NOW = Date.UTC(2026, 9, 12, 8, 41, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ORIGIN = "https://api.example.com";
const ACCOUNT = new Uint8Array(32).fill(9);
const THIS_DEVICE = new Uint8Array(16).fill(1);
const MAC_DEVICE = new Uint8Array(16).fill(2);

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);
/** A 32-byte id that reads as its name: an intent's or a receipt's. */
const idOf = (name: string) => bytes(name.padEnd(32, ".")).slice(0, 32);

interface FakeIntent {
  readonly name: string;
  readonly kind: string;
  /** The device whose key signed it: this one, the Mac, or one no head lists. */
  readonly by: "this" | "mac" | "nobody";
  readonly scopes: readonly string[];
  readonly nbf: number;
  readonly exp: number;
  readonly routine?: string;
  readonly parent?: string;
}

interface FakeReceipt {
  readonly name: string;
  readonly seq: number;
  readonly intent: string;
  readonly at: number;
  readonly prev?: string;
}

/** What the test seals into an entry: opened by the fake reader as the core's reader would open it. */
interface Sealed {
  /** The body's id; two entries with one id are a repeat. */
  readonly id: string;
  readonly event: string;
  readonly authenticated?: boolean;
  /** Carries a log pin, signed by a listed device or by nobody. */
  readonly pin?: "signed" | "unsigned";
  readonly intent?: string;
  readonly receipt?: string;
  readonly reads?: { readonly intent: string; readonly items: readonly Record<string, string | number>[] };
  /** The envelope doesn't open: the code it is refused with. */
  readonly refused?: string;
}

interface Stored {
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly sealed: Sealed;
}

const hashOf = (seq: number) => new Uint8Array(32).fill(seq % 251);

/**
 * A person's account as the Unlock Log core meets it: a backend that serves the log a page at a time, a device whose reader opens and
 * checks what the test sealed, the chat's listing of routines and of where the key-release service's record stands, and a clock.
 */
function account() {
  let clock = NOW;
  const log: Stored[] = [];
  const intents = new Map<string, FakeIntent>();
  const receipts = new Map<string, FakeReceipt>();
  const badReceipts = new Set<string>();
  /** What the backend was asked: the `after` of each page of the log it served. */
  const served = { asked: [] as number[], isDown: false, failAfter: undefined as number | undefined, hasDevice: true };
  let refuseChain: string | undefined;
  /** An entry's checkpoint by a key no head lists any more, which shows a fork until that key is set aside. */
  let forkBy: Uint8Array | undefined;
  let uniq = 0;

  const reader: LogReader = {
    account: () => ACCOUNT,
    open: (envelope) => {
      const sealed = JSON.parse(text(envelope)) as Sealed;
      if (sealed.refused !== undefined) return { ok: false, code: sealed.refused };
      return {
        ok: true,
        authenticated: sealed.authenticated ?? sealed.event === "intent",
        body: {
          id: bytes(sealed.id),
          event: sealed.event,
          ...(sealed.pin === undefined
            ? {}
            : { pin: { seq: 1, hash: hashOf(1), by: bytes(sealed.pin === "signed" ? "key-this" : "key-nobody"), sig: new Uint8Array(64) } }),
          ...(sealed.intent === undefined ? {} : { intent: bytes(sealed.intent) }),
          ...(sealed.receipt === undefined ? {} : { receipt: bytes(sealed.receipt) }),
          ...(sealed.reads === undefined ? {} : { intent: idOf(sealed.reads.intent), items: sealed.reads.items.map((item) => ({ ...item })) }),
        },
      };
    },
    pinSigned: (pin) => ({ signed: text(pin.by) === "key-this", current: true }),
    verify: (input) => {
      if (refuseChain !== undefined) return { ok: false, code: refuseChain };
      if (forkBy !== undefined && !input.dismissed.some((kid) => text(kid) === "key-gone")) {
        return { ok: false, code: "log_fork", fork: { seq: 1, held: hashOf(1), served: hashOf(2), pin: { entry: 2, by: forkBy, current: false } } };
      }
      const last = input.entries.at(-1);
      return { ok: true, pin: last === undefined ? null : { seq: last.seq, hash: hashOf(last.seq) } };
    },
    decode: (type, data) => {
      if (type === "intent") {
        const intent = intents.get(text(data));
        if (intent === undefined) return { ok: false, code: "malformed" };
        return {
          ok: true,
          id: idOf(intent.name),
          object: {
            by: bytes(`key-${intent.by}`),
            kind: intent.kind,
            scopes: intent.scopes.map((scope) => ({ scope, epoch: 1 })),
            nbf: intent.nbf,
            exp: intent.exp,
            ...(intent.routine === undefined ? {} : { routine: intent.routine }),
            ...(intent.parent === undefined ? {} : { parent: idOf(intent.parent) }),
          },
        };
      }
      const receipt = receipts.get(text(data));
      if (receipt === undefined) return { ok: false, code: "malformed" };
      return {
        ok: true,
        id: idOf(receipt.name),
        object: {
          intent: idOf(receipt.intent),
          seq: receipt.seq,
          scopes: [{ scope: "core", epoch: 1 }],
          due: receipt.at - 2000,
          at: receipt.at,
          ...(receipt.prev === undefined ? {} : { prev: idOf(receipt.prev) }),
        },
      };
    },
    deviceOfKey: (kid) => ({ "key-this": THIS_DEVICE, "key-mac": MAC_DEVICE })[text(kid)],
    verifyReceipt: (data) => {
      const receipt = receipts.get(text(data));
      if (receipt === undefined || badReceipts.has(receipt.name)) return { ok: false, code: "bad_signature" };
      return { ok: true, id: idOf(receipt.name), seq: receipt.seq };
    },
    keyHistory: (kid) =>
      text(kid) === "key-gone" ? { device: MAC_DEVICE, current: false, deviceListed: false, unlisted: { seq: 3, at: NOW - DAY } } : undefined,
  };

  const fetch = async (url: string): Promise<Response> => {
    const { pathname, searchParams } = new URL(url);
    if (served.isDown) throw new TypeError("offline");
    if (pathname === "/v1/bundle") return Response.json({ heads: [encodeBase64url(new Uint8Array(8))] });
    if (pathname === "/v1/devices") {
      return Response.json({
        devices: [
          { device: encodeBase64url(THIS_DEVICE), platform: "ios", at: NOW, listed: true },
          { device: encodeBase64url(MAC_DEVICE), platform: "macos", at: NOW, listed: true },
        ],
      });
    }
    if (pathname === "/v1/unlock-log") {
      const after = Number(searchParams.get("after"));
      if (served.failAfter !== undefined && after >= served.failAfter) throw new TypeError("offline");
      served.asked.push(after);
      const page = log.filter((entry) => entry.seq > after).slice(0, Number(searchParams.get("limit")));
      const end = page.at(-1)?.seq;
      return Response.json({
        entries: page.map((entry) => ({
          seq: entry.seq,
          at: entry.at,
          writer: entry.writer,
          ...(entry.seq === 1 ? {} : { prev: encodeBase64url(hashOf(entry.seq - 1)) }),
          envelope: encodeBase64url(bytes(JSON.stringify(entry.sealed))),
        })),
        ...(log.length === 0 ? {} : { head: { seq: log.length, hash: encodeBase64url(hashOf(log.length)) } }),
        ...(end !== undefined && end < log.length ? { next: end } : {}),
      });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };

  const chat = fakeChat();
  const core = new UnlockLogCore({
    device: async () => (served.hasDevice ? { id: THIS_DEVICE, logReader: () => reader, adoptChain: async () => true } : undefined),
    target: { origin: ORIGIN, backendToken: async () => "token", fetch: fetch as never },
    keeper: new LogKeeper(memoryStore()),
    chat,
    now: () => clock,
  });

  const append = (writer: string, sealed: Omit<Sealed, "id"> & { readonly id?: string }) => {
    uniq += 1;
    log.push({ seq: log.length + 1, at: clock, writer, sealed: { id: `body-${uniq}`, ...sealed } });
  };
  const intent = (made: Omit<FakeIntent, "nbf" | "exp"> & { readonly lasts?: number }) => {
    intents.set(made.name, { nbf: clock, exp: clock + (made.lasts ?? 12 * HOUR), ...made });
    return made.name;
  };

  return {
    core,
    chat,
    served,
    log,
    /** The clock moves, and nothing else happens. */
    tick: (ms: number) => {
      clock += ms;
      vi.setSystemTime(clock);
    },
    /** Time passes: the clock moves and what was waiting on it (the core's half-minute read) runs. */
    pass: (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    },
    now: () => clock,
    /** A session a device signs and logs. */
    session: (name: string, by: FakeIntent["by"] = "this", options: Partial<Sealed> = {}) => {
      append("app", { event: "intent", intent: intent({ name, kind: "session", by, scopes: ["conversation", "core"] }), ...options });
      return name;
    },
    /** A routine this device signs and logs. */
    routine: (name: string, routine: string) => {
      append("app", { event: "intent", intent: intent({ name, kind: "routine", by: "this", scopes: ["core", "connectors"], routine, lasts: 400 * DAY }) });
      return name;
    },
    /** The backend's entry for records it served, or changed, under a permission. */
    opened: (under: string, count: number, options: { readonly writer?: string; readonly event?: string; readonly id?: string } = {}) =>
      append(options.writer ?? "backend", {
        event: options.event ?? "read",
        ...(options.id === undefined ? {} : { id: options.id }),
        reads: { intent: under, items: Array.from({ length: count }, (_, at) => ({ scope: "core", kind: "memory", id: `m${at + 1}`, version: at + 1 })) },
      }),
    /** A release of a routine's keys with the next receipt of the service's record; `isLogged: false` leaves it out of the log. */
    release: (name: string, seq: number, under: string, options: { readonly isLogged?: boolean; readonly isBad?: boolean; readonly prev?: string } = {}) => {
      receipts.set(name, { name, seq, intent: under, at: clock, ...(options.prev === undefined ? {} : { prev: options.prev }) });
      if (options.isBad === true) badReceipts.add(name);
      if (options.isLogged !== false) append("service", { event: "release", receipt: name });
      return { seq, id: encodeBase64url(idOf(name)) };
    },
    /** Any entry, sealed as given. */
    append,
    /** The log forks from what a device since removed had checked. */
    fork: () => {
      forkBy = bytes("key-gone");
    },
    refuseChain: (code: string | undefined) => {
      refuseChain = code;
    },
    /** Your Sylo lists its routines and where the key-release service's record stands. */
    lists: (releases: RoutinesFrame["releases"], titled: readonly { readonly routine: string; readonly intent: string; readonly title: string }[] = []) =>
      chat.list({
        type: "routines",
        routines: titled.map((each) => ({
          routine: each.routine,
          title: each.title,
          schedule: { tz: "UTC", at: [420] },
          scopes: [{ scope: "core", epoch: 1 }],
          root: encodeBase64url(idOf(each.intent)),
          intent: encodeBase64url(idOf(each.intent)),
          exp: NOW + 1,
          state: "active" as const,
        })),
        ...(releases === undefined ? {} : { releases }),
      }),
  };
}

function fakeChat() {
  let routines: RoutinesFrame | undefined;
  const listeners = new Set<(event: RoutineEvent) => void>();
  return {
    getSnapshot: () => ({ routines }),
    onRoutines: (listener: (event: RoutineEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: (next: RoutinesFrame) => {
      routines = next;
      for (const listener of listeners) listener({ kind: "routines", routines: next });
    },
  };
}

type World = ReturnType<typeof account>;

/** The screen as it stands now. */
const shown = (): LogScreen => draw(() => useLogScreen(useLiveUnlockLog(), { now: Date.now(), zone: ZONE, locale: "en-GB" }));
/** The screen opened on an account: the core watches from the first draw, as the hook has it. */
function open(world: World): LogScreen {
  screen.session.unlockLog = world.core;
  return shown();
}
/** Lets the reading the core is doing (or one more) finish, without the screen asking for anything; the screen draws what it brought, as React has it do. */
async function settle(world: World): Promise<void> {
  await world.core.refresh();
  shown();
}
/** The half minute passes and the core reads again by itself. */
async function halfMinute(world: World): Promise<void> {
  world.pass(WATCH_MS);
  await settle(world);
}

type Listed = Extract<LogView, { kind: "log" }>;
function listed(view: LogView): Listed {
  if (view.kind !== "log") throw new Error(`the screen shows "${view.kind}", not the log`);
  return view;
}
const rows = (view: LogView): EntryRow[] => listed(view).days.flatMap((day) => day.rows);
const seqs = (view: LogView): number[] => rows(view).map((row) => row.seq);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  close();
  screen.session.unlockLog = undefined;
  vi.useRealTimers();
});

describe("the Unlock Log, as a signed-in build reads it", () => {
  test("it says it is reading, then shows the entries newest first under the day each was logged", async () => {
    const world = account();
    world.tick(-2 * DAY);
    const first = world.session("saturday");
    world.opened(first, 2);
    world.tick(DAY);
    const second = world.session("sunday", "mac");
    world.opened(second, 1);
    world.tick(DAY - 10 * MINUTE);
    const third = world.session("monday");
    world.opened(third, 3);
    world.tick(10 * MINUTE);

    expect(open(world).view).toEqual({ kind: "reading", words: LOG_WORDS.reading });
    await settle(world);
    const view = listed(shown().view);
    expect(view.days.map((day) => [day.title, day.rows.map((row) => row.seq)])).toEqual([
      ["Today", [6, 5]],
      ["Yesterday", [4, 3]],
      ["Saturday 10 October", [2, 1]],
    ]);
    expect(rows(view).map((row) => [row.time, row.what, row.who])).toEqual([
      ["09:31", "Opened 3 items of your memory", "The backend, for your Sylo, under this device's permission"],
      ["09:31", "Your Sylo was let in while you chatted", "This device"],
      ["09:41", "Opened 1 item of your memory", "The backend, for your Sylo, under your Mac's permission"],
      ["09:41", "Your Sylo was let in while you chatted", "Your Mac"],
      ["09:41", "Opened 2 items of your memory", "The backend, for your Sylo, under this device's permission"],
      ["09:41", "Your Sylo was let in while you chatted", "This device"],
    ]);
    expect(view.summary.lines[0]).toEqual({ key: "chain-0", text: "All 6 entries link up, as this device checked them.", tone: "good" });
    expect(view.lastRead).toBe("Last read 09:41");
    expect(view.older).toBe(0);
    expect(view.held).toBeUndefined();
    expect(view.empty).toBeUndefined();
  });

  test("every sentence about an entry and about the checks is the core's own, whole", async () => {
    const world = account();
    const session = world.session("s");
    world.opened(session, 2);
    world.opened(session, 1, { event: "write" });
    world.opened("never-logged", 1);
    const routine = world.routine("r", "morning");
    world.release("receipt-1", 1, routine);
    world.append("backend", { event: "rewrap" });
    world.append("app", { event: "intent", refused: "open_failed" });
    world.lists({ since: NOW - HOUR, seq: 1, id: encodeBase64url(idOf("receipt-1")) }, [{ routine: "morning", intent: "r", title: "Morning brief" }]);
    open(world);
    await settle(world);
    const view = listed(shown().view);
    const snapshot = world.core.getSnapshot();
    expect(snapshot.entries).toHaveLength(8);
    expect(rows(view).map(({ what, who, when, detail, suspect }) => ({ what, who, when, ...(detail === undefined ? {} : { detail }), suspect }))).toEqual(
      snapshot.entries.map((entry) => entryWords(entry)),
    );
    expect(view.summary.lines.map((line) => line.text)).toEqual(checkWords(snapshot.checks).lines);
    expect(view.summary.suspectsLine).toBe(`${LOG_WORDS.suspect}: 3 entries`);
  });

  test("an entry of each suspect kind stands out where it happened, with why, and counts at the top", async () => {
    const world = account();
    const session = world.session("s");
    world.tick(MINUTE);
    world.opened(session, 1, { writer: "service" });
    world.tick(MINUTE);
    world.session("unsealed", "this", { authenticated: false });
    world.tick(MINUTE);
    world.append("app", { event: "intent", refused: "open_failed" });
    world.tick(MINUTE);
    world.session("pinned", "this", { pin: "unsigned" });
    world.tick(MINUTE);
    world.opened(session, 1, { id: "twice" });
    world.opened(session, 1, { id: "twice" });
    world.tick(MINUTE);
    world.opened("never-logged", 2);
    world.tick(MINUTE);
    world.append("app", { event: "intent", intent: "not-an-intent" });
    world.tick(MINUTE);
    world.append("service", { event: "release", receipt: "not-a-receipt" });
    world.tick(MINUTE);
    world.append("backend", { event: "rewrap" });
    world.tick(MINUTE);
    world.opened(session, 1);
    open(world);
    await settle(world);
    const view = listed(shown().view);
    const all = rows(view);
    const reasons = (kind: Suspect) => entryWords({ seq: 0, at: 0, writer: "", kind: "other", event: "", suspect: [kind] }).suspect;
    const expected: [number, Suspect][] = [
      [11, "unknown-event"],
      [10, "undecodable"],
      [9, "undecodable"],
      [8, "unlogged-intent"],
      [7, "repeated"],
      [5, "pin-unsigned"],
      [4, "unopened"],
      [3, "unauthenticated"],
      [2, "writer"],
    ];
    // where each happened: the list is still every entry, newest first
    expect(all.map((row) => row.seq)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    for (const [seq, kind] of expected) {
      const row = all.find((each) => each.seq === seq);
      expect(row, `entry ${seq}`).toMatchObject({ standing: "suspect", suspect: reasons(kind) });
      expect(row?.label.startsWith(`${LOG_WORDS.suspect}. ${reasons(kind)[0]}`), `entry ${seq}'s label`).toBe(true);
    }
    for (const seq of [12, 6, 1]) expect(all.find((each) => each.seq === seq)).toMatchObject({ standing: "plain", suspect: [] });
    expect(view.summary).toMatchObject({ standing: "problem", suspects: 9, suspectsLine: "Shown as suspect: 9 entries" });
    expect(view.summary.label.startsWith("This device's checks. Shown as suspect: 9 entries.")).toBe(true);
    // an entry this device couldn't open, and ones whose bodies don't read as they should, say so and keep what the core gave of them
    expect(all.find((each) => each.seq === 4)).toMatchObject({ what: "An entry this device couldn't open", who: "Unknown", glyph: "sealed" });
    expect(all.find((each) => each.seq === 4)?.facts).toContainEqual({ label: "Refused as", lines: ["open_failed"], isCode: true });
    expect(all.find((each) => each.seq === 9)).toMatchObject({ what: "A permission was signed", who: "A device" });
    expect(all.find((each) => each.seq === 10)).toMatchObject({ what: "Keys released for a routine", who: "The key-release service, to your Sylo" });
    expect(all.find((each) => each.seq === 10)?.check).toBeUndefined();
    expect(all.find((each) => each.seq === 11)?.facts).toContainEqual({ label: "Event", lines: ["rewrap"], isCode: true });

    // only the suspect ones, and back
    shown().setFilter("suspect");
    expect(seqs(shown().view)).toEqual(expected.map(([seq]) => seq));
    expect(listed(shown().view).filter).toBe("suspect");
    // "Show all" stands where "Show only these" stood: the second tap of a double tap doesn't undo the first
    world.tick(REST_MS - 1);
    shown().setFilter("all");
    expect(listed(shown().view).filter).toBe("suspect");
    world.tick(1);
    shown().setFilter("all");
    expect(listed(shown().view).filter).toBe("all");
    expect(seqs(shown().view)).toHaveLength(12);
  });

  test("showing only the suspect entries ends when none is suspect any more, and never comes back by itself", async () => {
    const world = account();
    world.session("s");
    // a read under a permission the log doesn't hold yet
    world.opened("late", 1);
    open(world);
    await settle(world);
    shown().setFilter("suspect");
    expect(listed(shown().view).filter).toBe("suspect");
    expect(seqs(shown().view)).toEqual([2]);

    // the permission is logged after all: nothing is suspect, and every entry shows again
    world.session("late");
    await halfMinute(world);
    expect(listed(shown().view).summary.suspects).toBe(0);
    expect(listed(shown().view).filter).toBe("all");
    expect(seqs(shown().view)).toEqual([2, 1]);

    // a suspect entry arrives later and waits behind its count: the entries on screen stay, where the filter coming back would empty the list
    world.opened("never-logged", 1);
    await halfMinute(world);
    const view = listed(shown().view);
    expect(view.summary.suspects).toBe(1);
    expect(view.filter).toBe("all");
    expect(seqs(view)).toEqual([2, 1]);
    expect(view.held).toEqual({ count: 2, text: "2 new entries. Shown as suspect: 1", tone: "problem" });
  });

  test("a tick stands only where the check passed: releases not compared, none, matched, not yet logged, missing and unlinked", async () => {
    const world = account();
    const routine = world.routine("r", "morning");
    world.tick(MINUTE);
    const first = world.release("receipt-1", 1, routine);
    open(world);
    await settle(world);
    // your Sylo hasn't said where the service's record stands: nothing is compared, and nothing says it was
    let view = listed(shown().view);
    expect(view.summary.standing).toBe("open");
    expect(view.summary.lines).toEqual([
      { key: "chain-0", text: "All 2 entries link up, as this device checked them.", tone: "good" },
      { key: "releases-0", text: "Releases haven't been compared with the key-release service's record yet.", tone: "waiting" },
    ]);
    expect(rows(view)[0]).toMatchObject({ standing: "plain", check: "waiting", detail: "Opens your memory. Its receipt hasn't been checked yet." });

    world.lists({ since: NOW - HOUR, ...first }, [{ routine: "morning", intent: "r", title: "Morning brief" }]);
    await settle(world);
    view = listed(shown().view);
    expect(view.summary.standing).toBe("checked");
    expect(view.summary.lines.map((line) => line.tone)).toEqual(["good", "good"]);
    expect(view.summary.lines[1]?.text).toBe("The one release in the key-release service's record is in your log.");
    expect(rows(view)[0]).toMatchObject({
      what: 'Keys released for "Morning brief"',
      standing: "plain",
      check: "good",
      detail: "Opens your memory. Its receipt checks out.",
    });

    // the service signed a second release the log doesn't hold yet
    world.tick(MINUTE);
    const second = world.release("receipt-2", 2, routine, { isLogged: false, prev: "receipt-1" });
    world.lists({ since: NOW - HOUR, ...second });
    await settle(world);
    view = listed(shown().view);
    expect(view.summary.standing).toBe("open");
    expect(view.summary.lines[1]).toMatchObject({ text: "1 release isn't in your log yet. It usually shows within a minute.", tone: "waiting" });
    expect(view.summary.facts).toContainEqual({ label: "Not in your log", lines: ["Release 2"] });

    // ten minutes on it is missing, and the release after it can't be linked
    world.tick(NOT_YET_LOGGED_MS + MINUTE);
    const third = world.release("receipt-3", 3, routine, { prev: "receipt-2" });
    world.lists({ since: NOW - HOUR, ...third });
    await settle(world);
    shown().showNew();
    view = listed(shown().view);
    expect(view.summary.standing).toBe("problem");
    expect(view.summary.lines[1]).toMatchObject({ text: "1 release the key-release service signed is missing from your log.", tone: "problem" });
    expect(view.summary.label.startsWith("This device's checks. 1 release the key-release service signed is missing from your log.")).toBe(true);
    expect(rows(view)[0]).toMatchObject({
      standing: "caution",
      check: "caution",
      detail: "Opens your memory. Its receipt is signed, but a release before it is missing.",
    });
  });

  test("no release yet is said plainly, with no tick for a check that had nothing to check", async () => {
    const world = account();
    world.session("s");
    world.lists({ since: NOW - HOUR });
    open(world);
    await settle(world);
    const view = listed(shown().view);
    expect(view.summary.lines[1]).toEqual({ key: "releases-0", text: "No routine's keys have been released.", tone: "plain" });
    expect(view.summary.standing).toBe("open");
  });

  test("a receipt that doesn't check out is marked as a failure on its entry and at the top", async () => {
    const world = account();
    const routine = world.routine("r", "morning");
    const bad = world.release("receipt-1", 1, routine, { isBad: true });
    world.lists({ since: NOW - HOUR, ...bad });
    open(world);
    await settle(world);
    const view = listed(shown().view);
    expect(rows(view)[0]).toMatchObject({ standing: "failed", check: "problem", detail: "Opens your memory. Its receipt doesn't check out." });
    expect(rows(view)[0]?.facts).toContainEqual({ label: "Refused as", lines: ["bad_signature"], isCode: true });
    expect(view.summary).toMatchObject({ standing: "problem" });
    expect(view.summary.lines[1]).toMatchObject({ text: "The key-release service's receipts in your log don't check out.", tone: "problem" });
  });

  test("the service's record starting again is told, and a release from before it and one logged twice are said as that", async () => {
    const world = account();
    const routine = world.routine("r", "morning");
    const before = world.release("receipt-1", 1, routine);
    world.lists({ since: NOW - HOUR, ...before });
    open(world);
    await settle(world);
    world.tick(HOUR);
    const since = world.now();
    world.tick(MINUTE);
    const after = world.release("receipt-2", 1, routine);
    world.append("service", { event: "release", receipt: "receipt-2" });
    world.lists({ since, ...after });
    await settle(world);
    shown().showNew();
    const view = listed(shown().view);
    expect(view.summary.lines.map((line) => line.tone)).toEqual(["good", "good", "caution"]);
    expect(view.summary.lines[2]?.text).toMatch(/^The key-release service's record started again on /);
    expect(view.summary.standing).toBe("open");
    expect(view.summary.facts.map((fact) => fact.label)).toEqual(
      expect.arrayContaining(["Started again", "Record before", "Matched before", "Latest release", "Record since"]),
    );
    expect(rows(view).map((row) => [row.check, row.detail])).toEqual([
      ["plain", "Opens your memory. Logged again."],
      ["good", "Opens your memory. Its receipt checks out."],
      ["plain", "Opens your memory. From before the key-release service's record started again."],
      [undefined, "Can open your memory and connected accounts"],
    ]);
  });

  test.each([
    ["log_fork", "Your log was changed after this device checked it. It isn't shown until you look into it."],
    ["log_broken", "Your log's entries don't link up. It isn't shown."],
    ["log_stale", "Your log is shorter than this device last saw it. Entries may have been removed."],
  ])("a log that fails its check (%s) shows the failure and no entry", async (code, words) => {
    const world = account();
    world.session("s");
    world.refuseChain(code);
    open(world);
    await settle(world);
    const view = listed(shown().view);
    expect(view.summary).toMatchObject({ standing: "problem", lines: [{ key: "chain-0", text: words, tone: "problem" }], suspects: 0 });
    expect(view.summary.facts).toContainEqual({ label: "Refused as", lines: [code], isCode: true });
    expect(view.days).toEqual([]);
    expect(view.empty).toBeUndefined();
    // the read after it fails the same way, and the screen never goes back to "reading" over the failure
    const seen: string[] = [];
    world.core.subscribe(() => seen.push(`${world.core.getSnapshot().status}: ${shown().view.kind}`));
    await halfMinute(world);
    expect(seen).toContain("reading: log");
    expect(seen.every((each) => each.endsWith(": log"))).toBe(true);
    expect(listed(shown().view).summary.lines[0]?.tone).toBe("problem");
    // once it passes, everything it holds shows
    world.refuseChain(undefined);
    await halfMinute(world);
    expect(seqs(shown().view)).toEqual([1]);
  });

  test("a fork shows what was found, its two hashes and, for a key no longer listed, the control that sets it aside and shows the rest of the log", async () => {
    const world = account();
    world.opened(world.session("s"), 1);
    world.fork();
    open(world);
    await settle(world);
    const { fork } = listed(shown().view).summary;
    expect(fork?.lines).toEqual([
      "Entry 1: this device holds one hash for it, and your log now gives another.",
      "Entry 2 shows it: it carries a checkpoint signed by a key of a device no longer on your account.",
      expect.stringMatching(/^That device was removed from your account on /),
    ]);
    expect(fork?.facts.map((fact) => fact.lines[0])).toEqual([encodeBase64url(hashOf(1)), encodeBase64url(hashOf(2))]);
    expect(fork?.setAside?.key).toBe(encodeBase64url(bytes("key-gone")));
    // nothing sets it aside but the person: every read after it fails the same way
    await halfMinute(world);
    expect(seqs(shown().view)).toEqual([]);

    // a try that didn't take says so, and the next clears it
    const setAside = vi.spyOn(world.core, "setAside").mockRejectedValueOnce(new Error("no store"));
    await shown().setAside();
    expect(shown()).toMatchObject({ didSetAsideFail: true, isSettingAside: false });
    expect(seqs(shown().view)).toEqual([]);
    const going = shown().setAside();
    expect(shown()).toMatchObject({ didSetAsideFail: false, isSettingAside: true });
    await shown().setAside();
    await going;
    expect(setAside).toHaveBeenCalledTimes(2);
    expect(seqs(shown().view)).toEqual([2, 1]);
    expect(listed(shown().view).summary.fork).toBeUndefined();
    expect(shown().isSettingAside).toBe(false);
    // what was done stays on screen, now and at every later read
    const aside = { key: "aside-0", text: "You set one key's checkpoints aside on this device, so they no longer count here.", tone: "plain" };
    expect(listed(shown().view).summary.lines).toContainEqual(aside);
    await halfMinute(world);
    expect(listed(shown().view).summary.lines).toContainEqual(aside);
  });

  test("a log that fails its check after a read that passed keeps nothing of that read's checks", async () => {
    const world = account();
    const routine = world.routine("r", "morning");
    const first = world.release("receipt-1", 1, routine);
    world.lists({ since: NOW - HOUR, ...first });
    open(world);
    await settle(world);
    expect(listed(shown().view).summary.lines.map((line) => line.tone)).toEqual(["good", "good"]);

    // the next read is refused: nothing is said of releases compared with a log no longer shown
    world.refuseChain("log_fork");
    await halfMinute(world);
    const view = listed(shown().view);
    expect(world.core.getSnapshot().checks.releases.state).toBe("unknown");
    expect(view.days).toEqual([]);
    expect(view.summary.lines).toEqual([
      { key: "chain-0", text: "Your log was changed after this device checked it. It isn't shown until you look into it.", tone: "problem" },
    ]);
    expect(view.summary.lines.some((line) => line.tone === "good")).toBe(false);
    expect(view.summary.standing).toBe("problem");
  });

  test("a log that failed its check and then can't be reached says both, and neither that it is being read nor that it is empty", async () => {
    const world = account();
    world.session("s");
    world.refuseChain("log_fork");
    open(world);
    await settle(world);
    world.served.isDown = true;
    world.tick(5 * MINUTE);
    await halfMinute(world);
    // the core is back at "idle" with nothing loaded: the failure it found is still what the page says
    expect(world.core.getSnapshot()).toMatchObject({ status: "idle", failure: "unreachable", entries: [] });
    const view = listed(shown().view);
    expect(view.unreachable).toBe(LOG_WORDS.unreachable);
    expect(view.unreachable).toBe(failureWords("unreachable", true));
    expect(view.summary.lines).toEqual([
      { key: "chain-0", text: "Your log was changed after this device checked it. It isn't shown until you look into it.", tone: "problem" },
    ]);
    expect(view.days).toEqual([]);
    expect(view.empty).toBeUndefined();
    // when it was last read is when the check failed, not now
    expect(view.lastRead).toBe("Last read 09:41");
  });

  test("it shows fifty entries, then older ones fifty at a time on request", async () => {
    const world = account();
    const session = world.session("s");
    for (let at = 0; at < 119; at += 1) world.opened(session, 1);
    open(world);
    await settle(world);
    // the core read the log in two pages of a hundred
    expect(world.served.asked.slice(0, 2)).toEqual([0, 100]);
    expect(seqs(shown().view)).toEqual(Array.from({ length: PAGE }, (_, at) => 120 - at));
    expect(listed(shown().view).older).toBe(70);
    shown().showOlder();
    expect(seqs(shown().view)).toHaveLength(100);
    expect(listed(shown().view).older).toBe(20);
    shown().showOlder();
    expect(seqs(shown().view)).toEqual(Array.from({ length: 120 }, (_, at) => 120 - at));
    expect(listed(shown().view).older).toBe(0);
    expect(listed(shown().view).summary.lines[0]?.text).toBe("All 120 entries link up, as this device checked them.");
  });

  test("a first read whose second page fails shows nothing half-read, says so, and reads whole when asked again", async () => {
    const world = account();
    const session = world.session("s");
    for (let at = 0; at < 149; at += 1) world.opened(session, 1);
    world.served.failAfter = 100;
    open(world);
    await settle(world);
    expect(shown().view).toEqual({ kind: "unreached", words: "Couldn't reach your log just now. Nothing has been read yet." });
    world.served.failAfter = undefined;
    await shown().ask();
    expect(seqs(shown().view)).toHaveLength(PAGE);
    expect(listed(shown().view).older).toBe(100);
    expect(listed(shown().view).unreachable).toBeUndefined();
  });

  test("when the backend can't be reached, what was read stays, with when it was last read", async () => {
    const world = account();
    world.session("s");
    open(world);
    await settle(world);
    world.served.isDown = true;
    world.tick(20 * MINUTE);
    await halfMinute(world);
    let view = listed(shown().view);
    expect(view.unreachable).toBe(LOG_WORDS.unreachable);
    expect(view.lastRead).toBe("Last read 09:41");
    expect(seqs(view)).toEqual([1]);
    expect(view.summary.facts[0]).toMatchObject({ label: "Last read" });
    // a read the person asks for that fails ends in the same words, not in a spinner
    await shown().ask();
    expect(shown().isAsking).toBe(false);
    expect(listed(shown().view).unreachable).toBe(LOG_WORDS.unreachable);
    // and a day later it still says which day that was
    world.tick(DAY);
    expect(listed(shown().view).lastRead).toBe("Last read Mon 12 Oct, 09:41");
    world.served.isDown = false;
    await shown().ask();
    view = listed(shown().view);
    expect(view.unreachable).toBeUndefined();
    expect(view.lastRead).toBe("Last read 10:01");
  });

  test("the half-minute read never moves the list: what it brings waits behind a count until it is shown", async () => {
    const world = account();
    const session = world.session("s");
    world.opened(session, 1);
    world.opened(session, 2);
    open(world);
    await settle(world);
    const before = rows(shown().view);
    expect(before.map((row) => row.seq)).toEqual([3, 2, 1]);

    world.opened(session, 4);
    world.opened(session, 5);
    await halfMinute(world);
    let view = listed(shown().view);
    // the same rows, in the same order, saying the same things
    expect(rows(view)).toEqual(before);
    expect(view.held).toEqual({ count: 2, text: "2 new entries", tone: "plain" });
    // the checks are never held back: they speak of the whole log as it was just read
    expect(view.summary.lines[0]?.text).toBe("All 5 entries link up, as this device checked them.");

    // another half minute, another entry: still nothing moves
    world.opened(session, 1);
    await halfMinute(world);
    view = listed(shown().view);
    expect(seqs(view)).toEqual([3, 2, 1]);
    expect(view.held?.text).toBe("3 new entries");

    shown().showNew();
    view = listed(shown().view);
    expect(seqs(view)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(view.held).toBeUndefined();
    // the rows that were there are unchanged under the new ones
    expect(rows(view).slice(3)).toEqual(before);
  });

  test("a suspect entry that arrives is counted at the top at once, and its count says so while it waits", async () => {
    const world = account();
    world.session("s");
    open(world);
    await settle(world);
    world.opened("never-logged", 1);
    await halfMinute(world);
    const view = listed(shown().view);
    expect(seqs(view)).toEqual([1]);
    expect(view.summary).toMatchObject({ standing: "problem", suspects: 1, suspectsLine: "Shown as suspect: 1 entry" });
    expect(view.held).toEqual({ count: 1, text: "1 new entry. Shown as suspect: 1", tone: "problem" });
  });

  test("a read the person asks for shows what it brought, is on its way until the core is done, and takes no second press", async () => {
    const world = account();
    const session = world.session("s");
    open(world);
    await settle(world);
    world.opened(session, 1);
    const reads = vi.spyOn(world.core, "refresh");
    const asked = shown().ask();
    const again = shown().ask();
    expect(again).toBe(asked);
    expect(shown().isAsking).toBe(true);
    await asked;
    expect(shown().isAsking).toBe(false);
    expect(reads).toHaveBeenCalledTimes(1);
    const view = listed(shown().view);
    expect(seqs(view)).toEqual([2, 1]);
    expect(view.held).toBeUndefined();
  });

  test("only a pull turns the pull's own spinner: Read again is on its way without it", async () => {
    const world = account();
    world.session("s");
    open(world);
    await settle(world);
    const asked = shown().ask();
    expect([shown().isAsking, shown().isPulling]).toEqual([true, false]);
    await asked;
    expect([shown().isAsking, shown().isPulling]).toEqual([false, false]);
    const pulled = shown().ask("pull");
    expect([shown().isAsking, shown().isPulling]).toEqual([true, true]);
    await pulled;
    expect([shown().isAsking, shown().isPulling]).toEqual([false, false]);
    // a pull while a read asked for is on its way joins that read, and its spinner ends with it
    const reads = vi.spyOn(world.core, "refresh");
    const first = shown().ask();
    expect(shown().ask("pull")).toBe(first);
    expect(shown().isPulling).toBe(true);
    await first;
    expect([shown().isAsking, shown().isPulling]).toEqual([false, false]);
    expect(reads).toHaveBeenCalledTimes(1);
    // and a pull that can't reach the backend ends too
    world.served.isDown = true;
    await shown().ask("pull");
    expect([shown().isAsking, shown().isPulling]).toEqual([false, false]);
  });

  test("a press on a row rests after the rows change place, however they came to, and not after a read that left them be", async () => {
    const world = account();
    const session = world.session("s");
    for (let at = 0; at < 59; at += 1) world.opened(session, 1);
    open(world);
    expect(shown().listMovedAt).toBeUndefined();
    await settle(world);
    // the list appearing where "Reading your log" stood
    expect(shown().listMovedAt).toBe(Date.now());
    const rests = () => !takesPress(shown().listMovedAt, Date.now());
    expect(rests()).toBe(true);
    world.tick(REST_MS);
    expect(rests()).toBe(false);

    // the half-minute read: what it brings waits, no row moves, and a press counts at once
    world.tick(MINUTE);
    let before = shown().listMovedAt;
    world.opened(session, 1);
    await halfMinute(world);
    expect(listed(shown().view).held?.count).toBe(1);
    expect(shown().listMovedAt).toBe(before);
    expect(rests()).toBe(false);

    // "Show": every row slides down under the new one
    world.tick(MINUTE);
    shown().showNew();
    expect(shown().listMovedAt).toBe(Date.now());
    expect(rests()).toBe(true);

    // a read the person asked for lands when the backend answers, which may be seconds after the press
    world.tick(MINUTE);
    world.opened(session, 1);
    const asked = shown().ask();
    world.tick(3000);
    await asked;
    expect(seqs(shown().view)[0]).toBe(62);
    expect(shown().listMovedAt).toBe(Date.now());
    expect(rests()).toBe(true);
    world.tick(REST_MS);
    expect(rests()).toBe(false);

    // a read asked for that brings nothing moves nothing
    world.tick(MINUTE);
    before = shown().listMovedAt;
    await shown().ask();
    expect(shown().listMovedAt).toBe(before);

    // older entries added under the last row, and the filter
    world.tick(MINUTE);
    shown().showOlder();
    expect(shown().listMovedAt).toBe(Date.now());
    world.tick(MINUTE);
    world.opened("never-logged", 1);
    await shown().ask();
    world.tick(MINUTE);
    shown().setFilter("suspect");
    expect(shown().listMovedAt).toBe(Date.now());

    // a row whose words change where it stands (your Sylo names the routine its permission is for) may change its height
    world.tick(MINUTE);
    shown().setFilter("all");
    world.tick(MINUTE);
    const routine = world.routine("r", "morning");
    world.opened(routine, 1);
    await shown().ask();
    world.tick(MINUTE);
    before = shown().listMovedAt;
    world.lists(undefined, [{ routine: "morning", intent: "r", title: "Morning brief" }]);
    await halfMinute(world);
    expect(rows(shown().view)[0]?.who).toBe('The backend, for your Sylo, under "Morning brief"');
    expect(shown().listMovedAt).toBe(Date.now());
    expect(shown().listMovedAt).not.toBe(before);
  });

  test("an empty log says nothing has been opened and what the log is, and its first entries show without being asked for", async () => {
    const world = account();
    world.lists({ since: NOW - HOUR });
    open(world);
    await settle(world);
    let view = listed(shown().view);
    expect(view.empty).toEqual({ title: LOG_WORDS.empty, line: LOG_WORDS.intro });
    expect(view.summary.lines.map((line) => [line.text, line.tone])).toEqual([
      ["Your log is empty.", "plain"],
      ["No routine's keys have been released.", "plain"],
    ]);
    expect(view.summary.standing).toBe("open");
    world.session("s");
    await halfMinute(world);
    view = listed(shown().view);
    expect(view.empty).toBeUndefined();
    expect(seqs(view)).toEqual([1]);
    expect(view.held).toBeUndefined();
  });

  test("a build or a device that can't read the log says so, and asking reads nothing", async () => {
    // no core in the session: this build has no backend
    expect(shown().view).toEqual({ kind: "unavailable", words: LOG_WORDS.unavailable });
    await shown().ask();
    expect(shown().view.kind).toBe("unavailable");
    close();
    // a core, on a device that can't run the crypto core
    const world = account();
    world.session("s");
    world.served.hasDevice = false;
    open(world);
    await settle(world);
    expect(shown().view).toEqual({ kind: "unavailable", words: LOG_WORDS.unavailable });
    expect(world.served.asked).toEqual([]);
  });

  test("a first read that can't reach the backend ends in words, and the log shows once it can", async () => {
    const world = account();
    world.session("s");
    world.served.isDown = true;
    expect(open(world).view.kind).toBe("reading");
    await settle(world);
    expect(shown().view).toEqual({ kind: "unreached", words: "Couldn't reach your log just now. Nothing has been read yet." });
    world.served.isDown = false;
    await halfMinute(world);
    expect(seqs(shown().view)).toEqual([1]);
  });

  test("closing the screen stops the reading, and nothing of the log is written to the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const world = account();
    const session = world.session("s");
    world.opened(session, 2);
    world.opened("never-logged", 1);
    open(world);
    await settle(world);
    rows(shown().view);
    const asked = world.served.asked.length;
    close();
    world.pass(WATCH_MS * 3);
    await world.core.refresh();
    // the one read is the test's own; the half minutes brought none
    expect(world.served.asked).toHaveLength(asked + 1);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
