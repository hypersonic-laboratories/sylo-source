// A Sylo in the cloud moving to the person's computer, end to end in workerd (the client protocol, rules 958 to 960; the home spec, rules 52
// and 54): the computer's window begins the move with a statement its presence key signed; the cloud holds its work, exports its package to
// the backend and answers `ready`; it ends the move on the device's abort or after 30 minutes, deleting the package's parts; at the head that
// commits the move it keeps its whole storage as the tail in the relay, which the computer's runtime takes a piece at a time, with the move's
// box backup, and only once the runtime acknowledged the tail does the cloud's copy go. A head that drops the home before then rolls back.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Turns } from "@sylo/loop/chats";
import { Runs } from "@sylo/loop/runs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { HOME_MINOR } from "@sylo/protocol/client/home";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoxLife } from "../box/life.ts";
import { InOrder } from "../in-order.ts";
import { NotesDesk } from "../notes.ts";
import { importPackage, STORAGE_VERSION } from "../package.ts";
import { ReminderDesk } from "../reminders.ts";
import { RoutineDesk } from "../routines.ts";
import { Sylo, syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend } from "../test-backend.ts";
import { connect, type Device } from "../test-device.ts";
import { anyStub, Blobs, keysFor, makeEveryTable, packageKeys, restart } from "../test-package.ts";
import { BACK_KEY } from "./back.ts";
import { MOVE_KEPT_KEY, MOVE_KEY, MOVE_WHOLE_AT_KEY, MOVE_WHOLE_KEY, type MoveState } from "./move.ts";
import { acceptedTunnel, HomePerson, openTunnel, type Runtime } from "./test-home.ts";

const MINUTE = 60_000;
/** A move runs through several restarts of the object: each test has room for them. */
const LONG = { timeout: 60_000 };
const woken = new Set<string>();
const bucket = (env as unknown as { readonly BOX_BACKUPS: R2Bucket }).BOX_BACKUPS;

afterEach(async () => {
  for (const name of woken) {
    await restart(syloStub(env, name));
  }
  woken.clear();
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface Moving {
  readonly person: HomePerson;
  readonly backend: TestBackend;
  readonly window: Device;
  readonly activationKey: string;
}

/** A person whose Sylo is in the cloud, the computer's window connected at the home's minor with a session naming `core`. */
async function inTheCloud(): Promise<Moving> {
  const person = new HomePerson({ inCloud: true });
  const backend = new TestBackend(person);
  serve(backend);
  woken.add(person.name);
  const window = await connect(person.name);
  const [welcome] = await window.open(0, HOME_MINOR);
  const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  window.send(session);
  await window.drain();
  return { person, backend, window, activationKey };
}

/** The move statement the computer's presence key signs for a move to it (crypto objects rule 278). */
function statementOf(person: HomePerson, options: { readonly at?: number; readonly to?: Uint8Array } = {}): { readonly text: string; readonly id: string } {
  const at = options.at ?? Date.now() - 1000;
  const members = {
    account: person.account,
    bundle: person.chain.last().head,
    to: options.to ?? person.homeId,
    nonce: crypto.getRandomValues(new Uint8Array(16)),
    at,
    exp: at + 30 * MINUTE,
  };
  const signed = person.device.sign("home-move", members, "passcode");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  const decoded = person.crypto.decodeObject("home-move", signed.signed);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return { text: encodeBase64url(signed.signed), id: encodeBase64url(decoded.id) };
}

/**
 * The next `home_move` frame the connection is sent, the object's alarm run while it waits; with `resend`, the statement begun again each
 * time, as the window does while it waits for `ready` (an instance that started again since holds no connection to answer).
 */
async function moveFrame(moving: Moving, state?: string, resend?: string): Promise<Extract<ServerFrame, { type: "home_move" }>> {
  const seen: string[] = [];
  return vi.waitFor(
    async () => {
      if (resend !== undefined) {
        moving.window.send({ type: "home_move_begin", statement: resend });
      }
      await runDurableObjectAlarm(syloStub(env, moving.person.name));
      const frames = await moving.window.drain();
      seen.push(...frames.map((frame) => (frame.type === "home_move" ? `home_move:${frame.state}` : frame.type)));
      const found = frames.find(
        (frame): frame is Extract<ServerFrame, { type: "home_move" }> => frame.type === "home_move" && (state === undefined || frame.state === state),
      );
      if (found === undefined) {
        throw new Error(`no home_move ${state ?? ""} yet: ${seen.join(",")}`);
      }
      return found;
    },
    { timeout: 10_000, interval: 100 },
  );
}

function packageBlobs(moving: Moving): string[] {
  return [...moving.backend.blobs.keys()].filter((key) => key.includes("/pkg-"));
}

/** One part of the tail, a piece at a time, from `ids`' next request id; none past the last part. */
async function pullPart(runtime: Runtime, part: number, ids: { next: number }): Promise<Uint8Array | undefined> {
  const pieces: Uint8Array[] = [];
  let offset = 0;
  let size = 1;
  while (offset < size) {
    const id = ids.next;
    ids.next += 1;
    runtime.send({ type: "move_get", id, part, offset });
    const answer = await runtime.next("move_part");
    expect(answer.id).toBe(id);
    if (answer.refused !== undefined) {
      expect(answer.refused).toBe("no_part");
      return undefined;
    }
    const piece = await runtime.nextData();
    expect(piece.kind).toBe(3);
    pieces.push(piece.payload);
    offset += piece.payload.length;
    size = answer.size ?? 0;
  }
  const joined = new Uint8Array(offset);
  let at = 0;
  for (const piece of pieces) {
    joined.set(piece, at);
    at += piece.length;
  }
  return joined;
}

/** Every part of the tail, as the runtime asks for them (rule 52). */
async function pullTail(runtime: Runtime): Promise<Uint8Array[]> {
  const parts: Uint8Array[] = [];
  const ids = { next: 1 };
  for (let part = 0; part < 1024; part += 1) {
    const pulled = await pullPart(runtime, part, ids);
    if (pulled === undefined) {
      return parts;
    }
    parts.push(pulled);
  }
  return parts;
}

/** The backend passes a head on to the object, as `edge_cancel` does, asked again while an instance that is restarting can't answer. */
async function pin(stub: DurableObjectStub, head: Uint8Array): Promise<void> {
  await vi.waitFor(
    async () => {
      const answered = await (stub as unknown as { edgeCancel(input: { head: Uint8Array }): Promise<{ head?: string }> }).edgeCancel({ head });
      expect(["taken", "known"]).toContain(answered.head);
    },
    { timeout: 20_000, interval: 200 },
  );
}

/** Runs `check` on the object until it passes, past the restarts a move makes. */
async function eventually(name: string, check: (state: DurableObjectState) => void): Promise<void> {
  await vi.waitFor(
    async () => {
      await runInDurableObject(syloStub(env, name), (_instance, state) => check(state));
    },
    { timeout: 20_000, interval: 200 },
  );
}

/** The alarms the object runs, counted as they start and end, so a test waits for the one it holds back and never for a clock. */
function countAlarms(): { readonly settled: () => Promise<void>; readonly begun: () => number; readonly failures: string[] } {
  let begun = 0;
  let over = 0;
  const failures: string[] = [];
  const realAlarm = Sylo.prototype.alarm;
  vi.spyOn(Sylo.prototype, "alarm").mockImplementation(function (this: Sylo, ...args: Parameters<typeof realAlarm>) {
    begun += 1;
    const running = realAlarm.apply(this, args);
    running.then(
      () => {
        over += 1;
      },
      (error: unknown) => {
        over += 1;
        failures.push(String(error));
      },
    );
    return running;
  });
  return {
    settled: () => vi.waitFor(() => expect(over).toBe(begun), { timeout: 10_000, interval: 50 }),
    begun: () => begun,
    failures,
  };
}

/** A promise a test settles from inside the object (`runInDurableObject`), so what waits on it carries on in its own context. */
function gate(): { readonly wait: () => Promise<void>; readonly release: () => void; readonly reached: () => boolean } {
  let release: () => void = () => undefined;
  let reached = false;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    wait: () => {
      reached = true;
      return held;
    },
    release,
    reached: () => reached,
  };
}

/**
 * An alarm waits where `held` says (the test makes it wait there, `gate`), then the head that names the computer commits with the tail's export
 * held: the object hands over while the alarm waits. Returns whether the tail's export began, and what lets it go once it has.
 */
async function handOverDuringAlarm(moving: Moving, held: () => boolean): Promise<{ readonly read: () => boolean; readonly release: () => Promise<void> }> {
  const stub = syloStub(env, moving.person.name);
  await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now()));
  await vi.waitFor(() => expect(held()).toBe(true), { timeout: 10_000, interval: 50 });
  moving.window.send({ type: "home_move_begin", statement: statementOf(moving.person).text });
  await eventually(moving.person.name, (state) => expect(state.storage.kv.get(MOVE_KEY)).toBeDefined());
  const tail = gate();
  const real = Sylo.prototype.exportPackage;
  vi.spyOn(Sylo.prototype, "exportPackage").mockImplementation(async function (this: Sylo, ...args: Parameters<typeof real>) {
    await tail.wait();
    return real.apply(this, args);
  });
  await pin(stub, moving.person.homeOn(moving.person.device));
  // Handing over: the devices' connections are closed before anything else.
  await moving.window.closed;
  return {
    read: tail.reached,
    release: async () => {
      await vi.waitFor(() => expect(tail.reached()).toBe(true), { timeout: 10_000 });
      await runInDurableObject(stub, () => tail.release());
    },
  };
}

async function sendMessage(window: Device, clientMessageId: string, text: string): Promise<void> {
  window.send({ type: "send", clientMessageId, text });
  await window.until((frame) => frame.type === "ack" && frame.clientMessageId === clientMessageId);
}

describe("a move to the computer, in the cloud", () => {
  it("holds new work under the computer's statement, exports its package to the backend, and answers ready again for the same statement", LONG, async () => {
    const moving = await inTheCloud();
    const logged = vi.spyOn(console, "log");
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    const begun = await moveFrame(moving, "moving");
    expect(begun).toEqual({ type: "home_move", state: "moving", move: statement.id, to: encodeBase64url(moving.person.homeId) });
    // The person's messages are taken and kept, as always: the thread never blocks. No turn starts for them.
    await sendMessage(moving.window, "while-moving", "moving day");
    const ready = await moveFrame(moving, "ready", statement.text);
    expect(ready).toMatchObject({ state: "ready", move: statement.id, storage: STORAGE_VERSION });
    expect(packageBlobs(moving).length).toBeGreaterThan(1);
    const checked = moving.person.chain.checkHomeManifest({
      manifest: decodeBase64url(ready.manifest ?? "") ?? new Uint8Array(),
      activation: decodeBase64url(moving.activationKey) ?? new Uint8Array(),
      purpose: "move",
      move: decodeBase64url(statement.id) ?? new Uint8Array(),
    });
    expect(checked.ok).toBe(true);
    expect(logged.mock.calls.map(([line]) => String(line)).filter((line) => /"turn\.(started|began|reply)/.test(line))).toEqual([]);
    // The same statement again (a take-in resumed): the move's state as it stands. Another statement: refused, a move is under way.
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    expect(await moveFrame(moving, "ready")).toEqual(ready);
    moving.window.send({ type: "home_move_begin", statement: statementOf(moving.person).text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "moving" });
  });

  it("moves again once a Sylo an earlier version left holding the computer's store after a move back starts: the store goes then", LONG, async () => {
    const before = await inTheCloud();
    const stub = syloStub(env, before.person.name);
    await runInDurableObject(stub, (_instance, state) => {
      // The hold over, a `files` record never put back and a blob the import couldn't write, as an earlier version kept them for good.
      makeEveryTable(state.storage);
      state.storage.sql.exec("INSERT INTO home_records (scope, kind, id, version, at, envelope) VALUES ('files', 'file', 'f1', 3, 1, x'0102')");
      state.storage.sql.exec("INSERT INTO home_blobs (id, scope, size, digest, at) VALUES ('file-piece-1', 'files', 2, ?, 1)", new Uint8Array(32).buffer);
      state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "done", cleared: true, made: 1, told: Date.now() });
    });
    await restart(stub);
    const window = await connect(before.person.name);
    const [welcome] = await window.open(0, HOME_MINOR);
    const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
    if (activationKey === undefined) {
      throw new Error("no activation key");
    }
    const { id: _, ...session } = before.person.session(activationKey);
    window.send(session);
    await window.drain();
    await runInDurableObject(syloStub(env, before.person.name), (_instance, state) => {
      // The places table is the runtime's own and made empty at every start; the store is every other `home_` table.
      const left = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'home\\_%' ESCAPE '\\' AND name != 'home_blob_places'")
        .toArray();
      expect(left).toEqual([]);
    });
    const moving = { ...before, window, activationKey };
    const statement = statementOf(moving.person);
    // The `files` record it took over waits to be put back under an intent naming its scope: no move to a computer until it is.
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "putting_back" });
    await runInDurableObject(syloStub(env, before.person.name), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT id FROM back_records").toArray()).toEqual([{ id: "f1" }]);
      expect(state.storage.kv.get(MOVE_KEY)).toBeUndefined();
      // Put back, as a device's sub-intent naming `files` has it.
      state.storage.sql.exec("DROP TABLE back_records");
      state.storage.sql.exec("DROP TABLE IF EXISTS back_blobs");
    });
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    expect(await moveFrame(moving, "ready", statement.text)).toMatchObject({ state: "ready", move: statement.id });
  });

  it("tells a desktop that doesn't count the word only once the move's own package came back whole, and one that counts every time", LONG, async () => {
    const moving = await inTheCloud();
    const stub = syloStub(env, moving.person.name);
    const told = Date.now() - MINUTE;
    const own = "BQUFBQUFBQUFBQUFBQUFBQ";
    const back = async (input: { readonly move: string; readonly left: boolean }) =>
      runInDurableObject(stub, (_instance, state) => {
        state.storage.sql.exec("DROP TABLE IF EXISTS back_records");
        if (input.left) {
          // A `files` record no session names: it stays left whatever the session's step does.
          state.storage.sql.exec(
            "CREATE TABLE back_records (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, PRIMARY KEY (scope, kind, id))",
          );
          state.storage.sql.exec("INSERT INTO back_records VALUES ('files', 'file', 'f1', x'0102')");
        }
        state.storage.kv.put(BACK_KEY, { at: told, whole: false, stage: "done", cleared: true, made: 1, told, package: own, move: input.move });
      });
    const heard = async (caps: readonly string[] | undefined) => {
      const device = await connect(moving.person.name);
      device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0+home-back", ...(caps === undefined ? {} : { caps: [...caps] }) });
      const [welcome] = await device.drain();
      const key = welcome?.type === "welcome" ? welcome.activationKey : undefined;
      if (key === undefined) {
        throw new Error("no activation key");
      }
      const { id: _, ...session } = moving.person.session(key);
      device.send(session);
      // The word comes with the sync that follows the session, which may end after the first round trip.
      await device.drain();
      await device.drain();
      return device.arrivals.map((arrival) => arrival.frame).filter((frame) => frame.type === "home_back");
    };
    // Something left to put back: an older desktop, which would delete its copy at once, hears nothing.
    await back({ move: own, left: true });
    expect(await heard(undefined)).toEqual([]);
    expect(await heard(["home_back_counts"])).toEqual([{ type: "home_back", from: 1, at: told, package: own, left: 1, aside: 0 }]);
    // Nothing left, but an older package taken in place of the move's own: still nothing for it.
    await back({ move: "BgYGBgYGBgYGBgYGBgYGBg", left: false });
    expect(await heard(undefined)).toEqual([]);
    expect(await heard(["home_back_counts"])).toEqual([{ type: "home_back", from: 1, at: told, package: own, left: 0, aside: 0 }]);
    // The move's own package, whole: the older desktop hears it, without the members it doesn't know.
    await back({ move: own, left: false });
    expect(await heard(undefined)).toEqual([{ type: "home_back", from: 1, at: told }]);
  });

  it("tells its steps while it holds, before any sync, to a connection that said +home-back and speaks home_back_progress, and to no other", LONG, async () => {
    const moving = await inTheCloud();
    const stub = syloStub(env, moving.person.name);
    const at = Date.now() - MINUTE;
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put(BACK_KEY, { at, whole: false, stage: "waiting", cleared: true });
    });
    // A new instance holds no keys: a hello is answered with its welcome alone until a session comes, and the hold takes none here.
    await restart(stub);
    const heard = async (client: string, caps: readonly string[] | undefined) => {
      const device = await connect(moving.person.name);
      device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client, ...(caps === undefined ? {} : { caps: [...caps] }) });
      await device.drain();
      return device.arrivals.map((arrival) => arrival.frame).filter((frame) => frame.type === "home_back_progress" || frame.type === "home_back");
    };
    expect(await heard("test/1.0+home-back", ["home_back_progress"])).toEqual([{ type: "home_back_progress", stage: "importing", at }]);
    expect(await heard("test/1.0+home-back", ["home_back_counts"])).toEqual([]);
    expect(await heard("test/1.0", ["home_back_progress"])).toEqual([]);
  });

  it("refuses a move to the computer, putting_back, while a move back holds or keeps what it set aside, and moves nothing", LONG, async () => {
    const moving = await inTheCloud();
    const stub = syloStub(env, moving.person.name);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "CREATE TABLE back_records_aside (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, code TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (scope, kind, id))",
      );
      state.storage.sql.exec("INSERT INTO back_records_aside VALUES ('conversation', 'message', 'm1', x'0102', 'unreadable', 1)");
      state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "done", cleared: true, made: 1, told: Date.now() });
    });
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "putting_back" });
    await runInDurableObject(stub, (_instance, state) => {
      expect(state.storage.kv.get(MOVE_KEY)).toBeUndefined();
      expect(state.storage.sql.exec("SELECT id FROM back_records_aside").toArray()).toEqual([{ id: "m1" }]);
      // Held for a move back, as just after the head that drops the computer: answered at once, not left to wait out the window's half hour.
      state.storage.sql.exec("DROP TABLE back_records_aside");
      state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: false, stage: "waiting", cleared: true });
    });
    await restart(stub);
    const window = await connect(moving.person.name);
    await window.open(0, HOME_MINOR);
    await window.drain();
    const held = { ...moving, window };
    held.window.send({ type: "home_move_begin", statement: statement.text });
    expect(await moveFrame(held, "refused")).toEqual({ type: "home_move", state: "refused", code: "putting_back" });
    expect(packageBlobs(held)).toEqual([]);
  });

  it("refuses a statement that doesn't verify: for another device, or past its time", LONG, async () => {
    const moving = await inTheCloud();
    moving.window.send({ type: "home_move_begin", statement: statementOf(moving.person, { to: moving.person.other.info().id }).text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "wrong_device" });
    moving.window.send({ type: "home_move_begin", statement: statementOf(moving.person, { at: Date.now() - 40 * MINUTE }).text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "expired" });
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get(MOVE_KEY)).toBeUndefined();
    });
  });

  it("ends on the device's abort: nothing moved, the package's parts deleted at the backend, the work held started again", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    moving.window.send({ type: "home_move_abort", move: statement.id });
    expect(await moveFrame(moving, "aborted")).toEqual({ type: "home_move", state: "aborted", move: statement.id });
    await vi.waitFor(
      async () => {
        await runDurableObjectAlarm(syloStub(env, moving.person.name));
        expect(packageBlobs(moving)).toEqual([]);
      },
      { timeout: 10_000, interval: 100 },
    );
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get(MOVE_KEY)).toBeUndefined();
    });
  });

  it("takes an abort only from the device that began the move: another connection that knows its id ends nothing (rule 959)", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    // A connection whose session no device moved to signed, as anything that learned the move's id from a frame could open.
    const stranger = await connect(moving.person.name);
    await stranger.open(0, HOME_MINOR);
    stranger.send({ type: "home_move_abort", move: statement.id });
    stranger.send({ type: "ping" });
    await stranger.until((frame) => frame.type === "pong");
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get<MoveState>(MOVE_KEY)?.id).toBe(statement.id);
    });
    // After a restart the connection that began it is gone from memory: the window's next one, whose session the computer signed, still may.
    await restart(syloStub(env, moving.person.name));
    const window = await connect(moving.person.name);
    const [welcome] = await window.open(0, HOME_MINOR);
    const activationKey = welcome?.type === "welcome" ? (welcome.activationKey ?? "") : "";
    const { id: _, ...session } = moving.person.session(activationKey);
    window.send(session);
    await window.drain();
    window.send({ type: "home_move_abort", move: statement.id });
    await window.until((frame) => frame.type === "home_move" && frame.state === "aborted");
  });

  it("takes each statement once until its exp, not only the newest: an older one is refused after a newer was taken", LONG, async () => {
    const moving = await inTheCloud();
    const first = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: first.text });
    await moveFrame(moving, "moving");
    moving.window.send({ type: "home_move_abort", move: first.id });
    await moveFrame(moving, "aborted");
    const second = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: second.text });
    await moveFrame(moving, "moving");
    moving.window.send({ type: "home_move_abort", move: second.id });
    await moveFrame(moving, "aborted");
    moving.window.send({ type: "home_move_begin", statement: first.text });
    expect(await moveFrame(moving, "refused")).toEqual({ type: "home_move", state: "refused", code: "already_used" });
  });

  it("ends by itself 30 minutes after it began, told as aborted with timeout, and its state survives a restart until then", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    // A restart of the object keeps the move: it is still moving.
    await restart(syloStub(env, moving.person.name), { keepAlarm: true });
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      const kept = state.storage.kv.get<MoveState>(MOVE_KEY);
      expect(kept?.id).toBe(statement.id);
      state.storage.kv.put(MOVE_KEY, { ...kept, began: Date.now() - 31 * MINUTE });
    });
    const window = await connect(moving.person.name);
    await window.open(0, HOME_MINOR);
    await runDurableObjectAlarm(syloStub(env, moving.person.name));
    await window.until((frame) => frame.type === "home_move" && frame.state === "aborted" && frame.code === "timeout");
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get(MOVE_KEY)).toBeUndefined();
    });
  });
});

describe("the commit and the tail", () => {
  it("keeps the whole storage as the tail, wipes nothing before move_ack, and hands the messages of the move to the computer in order", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    // Messages the person sends after the first package: the tail carries them.
    await sendMessage(moving.window, "tail-1", "first after the package");
    await sendMessage(moving.window, "tail-2", "second after the package");
    // The box's newest backup, which goes to the computer with the tail.
    const object = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const backup = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const boxBytes = Uint8Array.from({ length: 1_500_000 }, (_, at) => (at * 31) % 251);
    const stub = syloStub(env, moving.person.name);
    const id = await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put("box.home", { object, backup, size: boxBytes.length, header: 64, at: Date.now() });
      return state.id.toString();
    });
    await bucket.put(`${id}/${object}`, boxBytes);
    // The commit: the head naming the computer, as the backend passes it on.
    await pin(stub, moving.person.homeOn(moving.person.device));
    expect((await moving.window.closed).code).toBe(1001);
    // A relay now, the cloud's copy still whole: its transcript holds the messages until the computer took the tail.
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get("relay.tail")).toBeDefined();
      const kept = state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id IS NOT NULL").toArray();
      expect(kept.map((row) => row.client_message_id)).toEqual(expect.arrayContaining(["tail-1", "tail-2"]));
    });
    const runtime = await vi.waitFor(() => openTunnel(moving.person), { timeout: 20_000, interval: 200 });
    await runtime.hello(moving.person, { minor: 8 });
    await runtime.next("relay_welcome");
    const tail = await runtime.next("move_tail");
    expect(tail.activation).toBeDefined();
    const parts = await pullTail(runtime);
    expect(parts.length).toBeGreaterThan(0);
    // The tail's manifest checks against the activation the relay names, for the statement the computer took in under.
    const manifest = decodeBase64url(tail.manifest) ?? new Uint8Array();
    const activation = decodeBase64url(tail.activation ?? "") ?? new Uint8Array();
    const checked = moving.person.chain.checkHomeManifest({ manifest, activation, purpose: "move", move: decodeBase64url(statement.id) ?? new Uint8Array() });
    if (!checked.ok) {
      throw new Error(checked.code);
    }
    // Taken in at the computer: the messages of the move are there, in the order they were sent.
    const home = anyStub();
    const order = await runInDurableObject(home, async (_instance, state) => {
      const keys = await keysFor(state.storage, moving.person);
      const source = new Blobs();
      for (const [index, part] of parts.entries()) {
        await source.put(`pkg-${encodeBase64url(checked.package)}-${index}`, part);
      }
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(keys, moving.person),
        source,
        manifest,
        expected: { purpose: "move", move: decodeBase64url(statement.id) ?? new Uint8Array(), signer: activation },
      });
      expect(imported.ok).toBe(true);
      return state.storage.sql
        .exec("SELECT client_message_id FROM transcript WHERE client_message_id IN ('while-x', 'tail-1', 'tail-2') ORDER BY seq")
        .toArray()
        .map((row) => row.client_message_id);
    });
    expect(order).toEqual(["tail-1", "tail-2"]);
    await restart(home);
    // No box before the tail is taken; the ack wipes the cloud's copy and the tail, and the box is offered.
    runtime.send({ type: "box_get", id: 900, offset: 0 });
    expect(await runtime.next("box_part")).toEqual({ type: "box_part", id: 900, refused: "no_box" });
    runtime.send({ type: "move_ack", package: encodeBase64url(checked.package) });
    const offered = await runtime.next("box_home");
    expect(offered).toEqual({ type: "box_home", backup, size: boxBytes.length });
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get("relay.tail")).toBeUndefined();
      const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transcript'").toArray();
      expect(tables).toEqual([]);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM relay_tail").one().n).toBe(0);
    });
    // The box backup a piece at a time, never past its stored size, once.
    runtime.send({ type: "box_get", id: 901, offset: boxBytes.length });
    expect(await runtime.next("box_part")).toEqual({ type: "box_part", id: 901, refused: "out_of_range" });
    const pieces: Uint8Array[] = [];
    let offset = 0;
    let ask = 902;
    while (offset < boxBytes.length) {
      runtime.send({ type: "box_get", id: ask, offset });
      expect(await runtime.next("box_part")).toEqual({ type: "box_part", id: ask, size: boxBytes.length });
      const piece = await runtime.nextData();
      pieces.push(piece.payload);
      offset += piece.payload.length;
      ask += 1;
    }
    expect(offset).toBe(boxBytes.length);
    expect(pieces[0]?.slice(0, 16)).toEqual(boxBytes.slice(0, 16));
    runtime.send({ type: "box_ack", backup, size: boxBytes.length });
    await vi.waitFor(async () => expect(await bucket.head(`${id}/${object}`)).toBeNull(), { timeout: 5000 });
    runtime.send({ type: "box_get", id: 999, offset: 0 });
    expect(await runtime.next("box_part")).toEqual({ type: "box_part", id: 999, refused: "no_box" });
  });

  it("rolls back at once on a head that drops the home before the computer took the tail: the cloud's copy is whole", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    await sendMessage(moving.window, "kept-1", "kept in the cloud");
    const stub = syloStub(env, moving.person.name);
    await pin(stub, moving.person.homeOn(moving.person.device));
    await eventually(moving.person.name, (state) => expect(state.storage.kv.get("relay.tail")).toBeDefined());
    // Any full device's head without the home, before an ack.
    await pin(stub, moving.person.homeOn(null));
    await vi.waitFor(
      async () => {
        const again = await connect(moving.person.name);
        const [welcome] = await again.open(0, HOME_MINOR);
        expect(welcome).toHaveProperty("activationKey");
      },
      { timeout: 10_000, interval: 200 },
    );
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get("relay.tail")).toBeUndefined();
      const kept = state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'kept-1'").toArray();
      expect(kept).toHaveLength(1);
    });
  });

  it("wipes nothing when no statement was ever taken: no tail, so no ack, and a move back takes the copy as it stood (F12)", LONG, async () => {
    const moving = await inTheCloud();
    await sendMessage(moving.window, "before", "nothing to move");
    const stub = syloStub(env, moving.person.name);
    // A take-in that posted its head without `home_move_begin`, or a new person's computer that found nothing to move.
    await pin(stub, moving.person.homeOn(moving.person.device));
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get("relay.tail")).toBeUndefined();
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBe(true);
      const kept = state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'before'").toArray();
      expect(kept).toHaveLength(1);
    });
    const { runtime } = await vi.waitFor(() => acceptedTunnel(moving.person), { timeout: 20_000, interval: 200 });
    await runtime.next("relay_welcome").catch(() => undefined);
    expect(runtime.frames.some((frame) => frame.type === "move_tail")).toBe(false);
    // Back to the cloud: the copy kept whole is the Sylo, with nothing imported over it. The relay is an instance of its own: a new stub.
    await pin(syloStub(env, moving.person.name), moving.person.homeOn(null));
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get(BACK_KEY)).toMatchObject({ whole: true });
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBeUndefined();
      const kept = state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'before'").toArray();
      expect(kept).toHaveLength(1);
    });
  });

  // A computer that took the move's first package in, the cloud having made no tail, goes on with it (the home spec, rule 52). The copy kept
  // whole for it holds what the cloud took after that package, which the computer never confirmed: it stays, but no longer stands in, at a
  // move back, for what the computer did since.
  it("keeps the cloud's copy once the computer goes on with no tail: deletes none of it, and a move back no longer takes it as whole", LONG, async () => {
    const moving = await inTheCloud();
    await sendMessage(moving.window, "before", "nothing to move");
    const stub = syloStub(env, moving.person.name);
    await pin(stub, moving.person.homeOn(moving.person.device));
    let stood = 0;
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBe(true);
      stood = state.storage.kv.get<number>(MOVE_WHOLE_AT_KEY) ?? 0;
      expect(stood).toBeGreaterThan(0);
    });
    const runtime = await vi.waitFor(() => openTunnel(moving.person), { timeout: 20_000, interval: 200 });
    await runtime.hello(moving.person, { minor: 8, state: "starting" });
    await runtime.next("relay_welcome");
    runtime.send({ type: "move_get", id: 7, part: 0, offset: 0 });
    expect(await runtime.next("move_part")).toEqual({ type: "move_part", id: 7, part: 0, refused: "no_tail" });
    const pkg = encodeBase64url(new Uint8Array(16).fill(2));
    runtime.send({ type: "move_ack", package: pkg, refused: "unavailable" });
    // Answered in order: once this is, the acknowledgement before it was taken.
    runtime.send({ type: "move_get", id: 8, part: 0, offset: 0 });
    await runtime.next("move_part");
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBe(true);
      expect(state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'before'").toArray()).toHaveLength(1);
    });
    runtime.send({ type: "move_ack", package: pkg, refused: "no_tail" });
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBeUndefined();
      expect(state.storage.kv.get(MOVE_KEPT_KEY)).toBe(stood);
      expect(state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'before'").toArray()).toHaveLength(1);
    });
    // Back to the cloud: it looks for a package made after the copy, and keeps the copy, as it stood, when it finds none.
    await pin(syloStub(env, moving.person.name), moving.person.homeOn(null));
    await eventually(moving.person.name, (state) => {
      expect(state.storage.kv.get(BACK_KEY)).toMatchObject({ whole: false, kept: stood });
      expect(state.storage.kv.get(MOVE_KEPT_KEY)).toBeUndefined();
    });
  });

  it("decides on the last of a batch of heads: one that names the computer and the next that drops it move nothing and wipe nothing (F12)", LONG, async () => {
    const moving = await inTheCloud();
    await sendMessage(moving.window, "kept", "still here");
    const logged = vi.spyOn(console, "log");
    // Both heads reach the backend before the object reads either; a session naming the newest makes it read them, together.
    moving.person.homeOn(moving.person.device);
    moving.person.homeOn(null);
    const { id: _, ...session } = moving.person.session(moving.activationKey);
    moving.window.send(session);
    await eventually(moving.person.name, (state) => {
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM chain_heads").one().n).toBe(moving.person.heads.length);
    });
    // Both pinned: the connection is still the cloud Sylo's, told of no move.
    moving.window.send({ type: "ping" });
    await moving.window.until((frame) => frame.type === "pong");
    expect(moving.window.arrivals.some(({ frame }) => frame.type === "home_moved")).toBe(false);
    await runInDurableObject(syloStub(env, moving.person.name), (_instance, state) => {
      expect(state.storage.kv.get("relay.tail")).toBeUndefined();
      expect(state.storage.kv.get(MOVE_WHOLE_KEY)).toBeUndefined();
      const kept = state.storage.sql.exec("SELECT client_message_id FROM transcript WHERE client_message_id = 'kept'").toArray();
      expect(kept).toHaveLength(1);
    });
    const lines = logged.mock.calls.map(([line]) => String(line));
    expect(lines.filter((line) => line.includes('"home.mode"'))).toEqual([]);
  });

  it("runs nothing on an alarm that comes due while it hands over to the relay: the alarm comes again once it started again (F4)", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    await moveFrame(moving, "ready");
    // The tail's export waits until the test lets it go: the object hands over meanwhile, its move state gone with the commit.
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const real = Sylo.prototype.exportPackage;
    const exporting = vi.spyOn(Sylo.prototype, "exportPackage").mockImplementation(async function (this: Sylo, ...args: Parameters<typeof real>) {
      await held;
      return real.apply(this, args);
    });
    const boxAlarms = vi.spyOn(BoxLife.prototype, "alarm");
    const stub = syloStub(env, moving.person.name);
    await pin(stub, moving.person.homeOn(moving.person.device));
    await vi.waitFor(() => expect(exporting).toHaveBeenCalled(), { timeout: 10_000 });
    // Something comes due, as a routine, a reminder or a drive would: the test runs that alarm now.
    await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now() + 10 * MINUTE));
    const ran = Date.now();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(boxAlarms).not.toHaveBeenCalled();
    const again = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(again).toBeGreaterThan(ran);
    expect(again).toBeLessThanOrEqual(Date.now() + 1000);
    letGo();
    await eventually(moving.person.name, (state) => expect(state.storage.kv.get("relay.tail")).toBeDefined());
  });

  it("runs nothing past an alarm's move step that outlasts the head's commit: what is due comes again once it started again (F4)", LONG, async () => {
    const moving = await inTheCloud();
    const statement = statementOf(moving.person);
    const alarms = countAlarms();
    // The move's package export is the first the object makes, the commit's tail the second: each waits until the test lets it go.
    const gates: Array<() => void> = [];
    const real = Sylo.prototype.exportPackage;
    vi.spyOn(Sylo.prototype, "exportPackage").mockImplementation(async function (this: Sylo, ...args: Parameters<typeof real>) {
      await new Promise<void>((resolve) => {
        gates.push(resolve);
      });
      return real.apply(this, args);
    });
    moving.window.send({ type: "home_move_begin", statement: statement.text });
    const stub = syloStub(env, moving.person.name);
    // The alarm the move asks for at once begins the export and is inside the move step now, where it stays: the step waits on the package.
    await vi.waitFor(() => expect(gates).toHaveLength(1), { timeout: 10_000, interval: 50 });
    const boxAlarms = vi.spyOn(BoxLife.prototype, "alarm");
    const routines = vi.spyOn(RoutineDesk.prototype, "due");
    const reminders = vi.spyOn(ReminderDesk.prototype, "due");
    // The head that names the computer commits meanwhile: the move's state goes with it, and the object hands over. The tail is read only once
    // the step ended, so nothing it writes is lost.
    await pin(stub, moving.person.homeOn(moving.person.device));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(gates).toHaveLength(1);
    // The step ends. The move is over, so the alarm that ran it would go on to the box, the routines and the reminders: it must not.
    // From inside the object, so what waited on the gate carries on in its own context.
    await runInDurableObject(stub, () => gates[0]?.());
    await vi.waitFor(() => expect(gates).toHaveLength(2), { timeout: 10_000 });
    await alarms.settled();
    expect(alarms.failures).toEqual([]);
    expect(boxAlarms).not.toHaveBeenCalled();
    expect(routines).not.toHaveBeenCalled();
    expect(reminders).not.toHaveBeenCalled();
    const again = await runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());
    expect(again).not.toBeNull();
    expect(again ?? 0).toBeLessThanOrEqual(Date.now() + 1000);
    // The alarm it asked for comes again once the object started again, to do what is due then.
    const before = alarms.begun();
    await runInDurableObject(stub, () => gates[1]?.());
    await eventually(moving.person.name, (state) => expect(state.storage.kv.get("relay.tail")).toBeDefined());
    await vi.waitFor(() => expect(alarms.begun()).toBeGreaterThan(before), { timeout: 10_000, interval: 100 });
  });

  it("starts no turn or run in the drive of an alarm that began before the head: the move's hold lasts until the object started again (F4)", LONG, async () => {
    const moving = await inTheCloud();
    const alarms = countAlarms();
    // The alarm is in the drive step, waiting on the notes' imports, when the head commits.
    const importing = gate();
    const realImports = NotesDesk.prototype.importsDue;
    vi.spyOn(NotesDesk.prototype, "importsDue").mockImplementation(async function (this: NotesDesk) {
      await importing.wait();
      return realImports.call(this);
    });
    const tail = await handOverDuringAlarm(moving, importing.reached);
    const turns = vi.spyOn(Turns.prototype, "drive");
    const runs = vi.spyOn(Runs.prototype, "drive");
    await runInDurableObject(syloStub(env, moving.person.name), () => importing.release());
    await alarms.settled();
    expect(alarms.failures).toEqual([]);
    expect(turns).not.toHaveBeenCalled();
    expect(runs).not.toHaveBeenCalled();
    await tail.release();
  });

  it("reads the tail only once an alarm's step begun before the head ended, so nothing the step writes after the head is lost", LONG, async () => {
    const moving = await inTheCloud();
    const alarms = countAlarms();
    // The alarm is in the drive step, waiting on the notes' imports, when the head commits: once let go, it may write before it ends.
    const importing = gate();
    const realImports = NotesDesk.prototype.importsDue;
    vi.spyOn(NotesDesk.prototype, "importsDue").mockImplementation(async function (this: NotesDesk) {
      await importing.wait();
      return realImports.call(this);
    });
    const tail = await handOverDuringAlarm(moving, importing.reached);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(tail.read()).toBe(false);
    await runInDurableObject(syloStub(env, moving.person.name), () => importing.release());
    await alarms.settled();
    expect(alarms.failures).toEqual([]);
    await vi.waitFor(() => expect(tail.read()).toBe(true), { timeout: 10_000 });
    await tail.release();
    await eventually(moving.person.name, (state) => expect(state.storage.kv.get("relay.tail")).toBeDefined());
  });

  it.each([
    ["alarm:routines", () => vi.spyOn(RoutineDesk.prototype, "due")],
    ["alarm:reminders", () => vi.spyOn(ReminderDesk.prototype, "due")],
  ] as Array<[string, () => { readonly mock: { readonly calls: readonly unknown[] } }]>)(
    "does what a queued %s task did not yet when the head commits while it waits its turn: nothing, as the tail has it (F4)",
    LONG,
    async (task, spyOnDue) => {
      const moving = await inTheCloud();
      const alarms = countAlarms();
      // The task waits its turn in the object's queue, as one behind a long write does.
      const queued = gate();
      const realRun = InOrder.prototype.run;
      vi.spyOn(InOrder.prototype, "run").mockImplementation(function (this: InOrder, ...args: Parameters<typeof realRun>) {
        return args[1] === task ? queued.wait().then(() => realRun.apply(this, args)) : realRun.apply(this, args);
      });
      const tail = await handOverDuringAlarm(moving, queued.reached);
      const due = spyOnDue();
      await runInDurableObject(syloStub(env, moving.person.name), () => queued.release());
      await alarms.settled();
      expect(alarms.failures).toEqual([]);
      expect(due).not.toHaveBeenCalled();
      await tail.release();
    },
  );
});
