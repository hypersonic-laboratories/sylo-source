// How a move to the computer ends before its package is ready (the client protocol, rule 959), in a cloud Sylo's move over sides a test holds: an
// export refused for good, or for longer than its tries, ends the move and says why, and a window gone with no package ready lets the cloud's Sylo go.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { HomeMoveFrame } from "@sylo/protocol/client/home";
import { describe, expect, it } from "vitest";
import type { ExportedPackage, PackageRefusal } from "../package.ts";
import { BEGUN_GONE_MS, CloudMove, EXPORT_TRIES_MS, MOVE_KEY, type MoveSides, SETTLE_MS } from "./move.ts";

const T0 = Date.UTC(2026, 10, 7, 12, 0, 0);
const ID = new Uint8Array(32).fill(7);
const TO = new Uint8Array(16).fill(3);

/** A key-value store as the object's: what the move keeps between its alarms. */
function kvStore(): SyncKvStorage {
  const held = new Map<string, unknown>();
  return {
    get: (key: string) => held.get(key),
    put: (key: string, value: unknown) => void held.set(key, value),
    delete: (key: string) => held.delete(key),
    list: () => held.entries(),
  } as unknown as SyncKvStorage;
}

interface Held {
  move: CloudMove;
  readonly told: HomeMoveFrame[];
  readonly kv: SyncKvStorage;
  readonly clock: { now: number };
  rekeys: number;
  resumed: number;
  socket: WebSocket | undefined;
}

/** A cloud Sylo's move whose export answers `exported` each time, its window connected as `socket` says. */
function moving(exported: () => ExportedPackage | PackageRefusal): Held {
  const kv = kvStore();
  const clock = { now: T0 };
  const told: HomeMoveFrame[] = [];
  const window = {} as WebSocket;
  const held: Held = { move: undefined as unknown as CloudMove, told, kv, clock, rekeys: 0, resumed: 0, socket: window };
  const sides: MoveSides = {
    kv,
    keys: { verifyHomeMove: () => ({ ok: true, id: ID, to: TO, device: TO, role: "presence", exp: T0 + 30 * 60_000 }) },
    now: () => clock.now,
    log: () => undefined,
    working: () => false,
    outboxEmpty: () => true,
    parkBox: async () => undefined,
    flush: () => undefined,
    export: async () => exported(),
    deleteBlobs: async () => true,
    rekey: () => {
      held.rekeys += 1;
    },
    wakeAt: () => undefined,
    broadcast: (frame) => told.push(frame),
    answer: (_socket, frame) => told.push(frame),
    began: () => held.socket,
    tagBegun: () => undefined,
    resume: () => {
      held.resumed += 1;
    },
  };
  held.move = new CloudMove(sides);
  return held;
}

async function begun(held: Held): Promise<void> {
  await held.move.begin(held.socket ?? ({} as WebSocket), encodeBase64url(new Uint8Array(64).fill(1)));
  expect(held.told).toEqual([{ type: "home_move", state: "moving", move: encodeBase64url(ID), to: encodeBase64url(TO) }]);
  held.told.length = 0;
}

const aborted = (code?: string): HomeMoveFrame =>
  code === undefined
    ? { type: "home_move", state: "aborted", move: encodeBase64url(ID) }
    : { type: "home_move", state: "aborted", move: encodeBase64url(ID), code };

describe("a move whose export the backend refuses", () => {
  it("ends at once on a refusal no try cures, and tells the window why, rather than leaving it waiting half an hour", async () => {
    const held = moving(() => ({ ok: false, code: "quota_exceeded" }));
    await begun(held);
    await held.move.alarm();
    expect(held.told).toEqual([aborted("quota_exceeded")]);
    expect(held.kv.get(MOVE_KEY)).toBeUndefined();
    expect(held.resumed).toBe(1);
  });

  it("tries again while no session or no backend answers, asking the devices for a session, and ends once that lasts five minutes", async () => {
    let code = "no_session";
    const held = moving(() => ({ ok: false, code }));
    await begun(held);
    for (const step of [0, 60_000, 120_000, 180_000, 240_000]) {
      held.clock.now = T0 + step;
      await held.move.alarm();
      code = code === "no_session" ? "unavailable" : "no_session";
    }
    expect(held.told).toEqual([]);
    expect(held.rekeys).toBe(3);
    expect(held.move.moving()).toBe(true);
    held.clock.now = T0 + EXPORT_TRIES_MS;
    await held.move.alarm();
    expect(held.told).toEqual([aborted(code)]);
    expect(held.move.moving()).toBe(false);
  });

  it("is not ended before five minutes of refusals in a row, and answers ready once the export goes through", async () => {
    let answer: ExportedPackage | PackageRefusal = { ok: false, code: "unavailable" };
    const held = moving(() => answer);
    await begun(held);
    await held.move.alarm();
    held.clock.now = T0 + EXPORT_TRIES_MS - 1;
    await held.move.alarm();
    expect(held.move.moving()).toBe(true);
    answer = {
      ok: true,
      package: new Uint8Array(16),
      manifest: new Uint8Array(8),
      storage: 3,
      seq: 1,
      parts: 1,
      bytes: 10,
      counts: { tables: 1, rows: 1, kv: 1 },
    };
    await held.move.alarm();
    expect(held.told.map((frame) => frame.state)).toEqual(["ready"]);
  });
});

describe("a move whose window went before its package was ready", () => {
  it("lets the cloud's Sylo go two minutes after the connection that began it went, unless the window begins it again", async () => {
    const held = moving(() => ({ ok: false, code: "unavailable" }));
    await begun(held);
    held.socket = undefined;
    await held.move.alarm();
    held.clock.now = T0 + BEGUN_GONE_MS - 1;
    await held.move.alarm();
    expect(held.move.moving()).toBe(true);
    // The window reopened and began it again: the two minutes start over the next time it goes.
    held.socket = {} as WebSocket;
    await held.move.alarm();
    held.socket = undefined;
    held.clock.now = T0 + BEGUN_GONE_MS + 1000;
    await held.move.alarm();
    expect(held.move.moving()).toBe(true);
    held.clock.now = T0 + 2 * BEGUN_GONE_MS + 1000;
    await held.move.alarm();
    expect(held.told).toEqual([aborted()]);
    expect(held.move.moving()).toBe(false);
  });

  it("waits the move's half hour once its package is ready, as the computer is taking it in with no window to begin it again", async () => {
    const exported: ExportedPackage = {
      ok: true,
      package: new Uint8Array(16),
      manifest: new Uint8Array(8),
      storage: 3,
      seq: 1,
      parts: 1,
      bytes: 10,
      counts: { tables: 1, rows: 1, kv: 1 },
    };
    const held = moving(() => exported);
    await begun(held);
    await held.move.alarm();
    expect(held.told.map((frame) => frame.state)).toEqual(["ready"]);
    held.socket = undefined;
    for (const step of [SETTLE_MS, 2 * BEGUN_GONE_MS, 10 * BEGUN_GONE_MS]) {
      held.clock.now = T0 + step;
      await held.move.alarm();
    }
    expect(held.move.moving()).toBe(true);
  });
});
