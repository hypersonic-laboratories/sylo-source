// The Locked folder's password on the desk (change `drive_locked`): the object relays a request sealed to the key-release Worker and the Worker's answer, names the lock from its own
// record and never from a frame, keeps only the salt and the wrap, drops the wrap when the Worker turns the password off, and leaves Face ID and the passcode as they were.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedPageFrame } from "@sylo/protocol/client/drive-locked";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { inWorld, openingStatement, putStatement, type World } from "../test-files-world.ts";
import type { LockPasswordPort, PwSet, PwState, PwTry } from "./lock-password.ts";

const device = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const made = device.lockMake();
if (!made.ok) {
  throw new Error("no lock");
}
const lock = made;
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const b64 = encodeBase64url;
const REQUEST = b64(new Uint8Array(120).fill(0x41));
const STATEMENT = b64(text("a presence-signed statement"));
const ANSWER = b64(new Uint8Array(80).fill(0x42));
const SALT = b64(new Uint8Array(16).fill(0x43));
const WRAP = b64(new Uint8Array(64).fill(0x44));
let counter = 0;

/** The key-release Worker as the desk reaches it: it records what it was asked, and says what the test scripts. */
class FakeWorker implements LockPasswordPort {
  readonly asked: { readonly route: string; readonly body: Record<string, unknown> }[] = [];
  tried: PwTry = { kind: "ok", answer: ANSWER };
  set_: PwSet = { kind: "done", answer: ANSWER };
  state_: PwState = { kind: "state", set: false, seq: 0, off: false };

  async attempt(input: { lock: Uint8Array; kid: Uint8Array; generation: number; request: Uint8Array }): Promise<PwTry> {
    this.asked.push({
      route: "lockpw",
      body: { lock: b64(input.lock), kid: b64(input.kid), generation: input.generation, request: b64(input.request) },
    });
    return this.tried;
  }

  async set(input: { lock: Uint8Array; kid: Uint8Array; generation: number; statement: Uint8Array; request?: Uint8Array }): Promise<PwSet> {
    this.asked.push({
      route: "lockpwset",
      body: {
        lock: b64(input.lock),
        kid: b64(input.kid),
        generation: input.generation,
        statement: b64(input.statement),
        request: input.request === undefined ? null : b64(input.request),
      },
    });
    return this.set_;
  }

  async state(input: { lock: Uint8Array; kid: Uint8Array }): Promise<PwState> {
    this.asked.push({ route: "lockpwstate", body: { lock: b64(input.lock), kid: b64(input.kid) } });
    return this.state_;
  }
}

async function setUp(world: World): Promise<void> {
  await world.desk.lockSetup(world.socket, { type: "lock_setup", opId: "setup", lock: b64(lock.lock), kid: b64(lock.kid), lp: b64(lock.lp) });
  expect(world.sent.at(-1)).toMatchObject({ type: "files_result", outcome: "done" });
}

async function page(world: World): Promise<LockedPageFrame> {
  await world.desk.lockedList(world.socket, { type: "locked_list", requestId: `l${++counter}` });
  const found = world.sent.at(-1);
  if (found?.type !== "locked_page") {
    throw new Error("no page");
  }
  return found;
}

async function keep(world: World): Promise<ServerFrame | undefined> {
  await world.desk.lockPwKeep(world.socket, { type: "lock_pw_keep", opId: `k${++counter}`, generation: 1, salt: SALT, wrap: WRAP });
  return world.sent.at(-1);
}

async function open(world: World, generation = 1): Promise<ServerFrame | undefined> {
  await world.desk.lockPwOpen(world.socket, { type: "lock_pw_open", requestId: `o${++counter}`, generation, request: REQUEST });
  return world.sent.at(-1);
}

/** A lock with a password kept: the Worker holds one of generation 1 and the record carries its wrap. */
async function withPassword(world: World, worker: FakeWorker): Promise<void> {
  await setUp(world);
  worker.state_ = { kind: "state", set: true, seq: 1, generation: 1, off: false };
  expect(await keep(world)).toMatchObject({ type: "files_result", outcome: "done" });
}

const options = (worker: FakeWorker) => ({ folders: true, lock: true, lockPassword: worker });

describe("pw.relay", () => {
  it("sets a password through the Worker, keeps only its salt and wrap in the lock's record, and shows them to a device that speaks the capability", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      await setUp(world);
      expect((await page(world)).info?.pw).toBeUndefined();
      await world.desk.lockPwState(world.socket, { type: "lock_pw_state", requestId: "s1" });
      expect(world.sent.at(-1)).toEqual({ type: "lock_pw_result", requestId: "s1", outcome: "state", set: false, seq: 0, off: false });
      // The statement and the request go to the Worker as they came, naming the lock the object's own record names.
      await world.desk.lockPwSet(world.socket, { type: "lock_pw_set", requestId: "set1", generation: 1, statement: STATEMENT, request: REQUEST });
      expect(world.sent.at(-1)).toEqual({ type: "lock_pw_result", requestId: "set1", outcome: "set", answer: ANSWER });
      expect(worker.asked.at(-1)).toEqual({
        route: "lockpwset",
        body: { lock: b64(lock.lock), kid: b64(lock.kid), generation: 1, statement: STATEMENT, request: REQUEST },
      });
      // The wrap is kept only once the Worker says it holds a password of that generation.
      expect(await keep(world)).toMatchObject({ outcome: "refused", code: "invalid" });
      expect((await page(world)).info?.pw).toBeUndefined();
      worker.state_ = { kind: "state", set: true, seq: 1, generation: 1, off: false };
      expect(await keep(world)).toMatchObject({ outcome: "done" });
      expect((await page(world)).info).toMatchObject({ lock: b64(lock.lock), kid: b64(lock.kid), pw: { generation: 1, salt: SALT, wrap: WRAP } });
      // A wrap for another generation than the Worker's is not kept.
      await world.desk.lockPwKeep(world.socket, { type: "lock_pw_keep", opId: "k-other", generation: 2, salt: SALT, wrap: WRAP });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "invalid" });
    }, options(worker));
  });

  it("relays a try as it came and the Worker's word as it was said, and refuses a generation the record's wrap wasn't made under without asking the Worker", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      await withPassword(world, worker);
      worker.asked.length = 0;
      expect(await open(world)).toMatchObject({ type: "lock_pw_result", outcome: "ok", answer: ANSWER });
      expect(worker.asked).toEqual([{ route: "lockpw", body: { lock: b64(lock.lock), kid: b64(lock.kid), generation: 1, request: REQUEST } }]);
      worker.tried = { kind: "wrong", left: 15, seconds: 60 };
      expect(await open(world)).toMatchObject({ outcome: "wrong", left: 15, seconds: 60 });
      worker.tried = { kind: "wait", seconds: 42 };
      expect(await open(world)).toMatchObject({ outcome: "wait", seconds: 42 });
      worker.tried = { kind: "refused", code: "unavailable" };
      expect(await open(world)).toMatchObject({ outcome: "refused", code: "unavailable" });
      const before = worker.asked.length;
      expect(await open(world, 2)).toMatchObject({ outcome: "refused", code: "invalid" });
      expect(worker.asked).toHaveLength(before);
    }, options(worker));
  });

  it("answers not_set without asking the Worker when the record holds no wrap, and invalid when there is no lock", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      expect(await open(world)).toMatchObject({ outcome: "refused", code: "invalid" });
      await setUp(world);
      expect(await open(world)).toMatchObject({ outcome: "not_set" });
      expect(worker.asked).toEqual([]);
    }, options(worker));
  });

  it("says not_here where there is no key-release Worker, and serves nothing where the desk has no port", async () => {
    const worker = new FakeWorker();
    worker.set_ = { kind: "refused", code: "not_here" };
    worker.state_ = { kind: "refused", code: "not_here" };
    await inWorld(async (world) => {
      await setUp(world);
      await world.desk.lockPwSet(world.socket, { type: "lock_pw_set", requestId: "set1", generation: 1, statement: STATEMENT, request: REQUEST });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "not_here" });
      await world.desk.lockPwState(world.socket, { type: "lock_pw_state", requestId: "s1" });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "not_here" });
    }, options(worker));
    await inWorld(
      async (world) => {
        await setUp(world);
        expect(await open(world)).toMatchObject({ outcome: "refused", code: "unavailable" });
      },
      { folders: true, lock: true },
    );
  });
});

describe("pw.off-keeps-biometric", () => {
  it("drops the wrap when the Worker turns the password off, and Face ID or the passcode still opens Locked", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      await withPassword(world, worker);
      expect((await page(world)).info?.pw).toBeDefined();
      worker.tried = { kind: "off" };
      expect(await open(world)).toEqual({ type: "lock_pw_result", requestId: expect.any(String), outcome: "off" });
      expect((await page(world)).info).toMatchObject({ lock: b64(lock.lock), kid: b64(lock.kid) });
      expect((await page(world)).info?.pw).toBeUndefined();
      // With the password off, a try is not asked of the Worker at all.
      const before = worker.asked.length;
      expect(await open(world)).toMatchObject({ outcome: "not_set" });
      expect(worker.asked).toHaveLength(before);
      // The person's own check still opens: a presence-signed opening releases an item key as before.
      const files = world.files("run:lock-pw");
      const saved = await files.save({ bytes: text("passport"), name: "passport.txt", media: "text/plain", source: { kind: "output" } });
      if (!saved.ok) {
        throw new Error("not kept");
      }
      await world.desk.itemsMove(world.socket, {
        type: "items_move",
        opId: "put1",
        items: [saved.entry.id],
        locked: true,
        lockPut: b64(text(putStatement([saved.entry.id]))),
      });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
      const item = (await page(world)).items[0];
      expect(item).toBeDefined();
      const desk = world.desk.lock;
      expect(desk?.accept("w1", text(openingStatement("w1")), [{ item: saved.entry.id, sealed: new Uint8Array(32).fill(7) }])).toEqual({ ok: true });
    }, options(worker));
  });
});

describe("pw.remove", () => {
  it("takes the wrap out of the record only after the Worker took the signed removal", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      await withPassword(world, worker);
      worker.set_ = { kind: "refused", code: "refused" };
      await world.desk.lockPwRemove(world.socket, { type: "lock_pw_remove", opId: "x1", generation: 1, statement: STATEMENT });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "refused", code: "invalid" });
      expect((await page(world)).info?.pw).toBeDefined();
      worker.set_ = { kind: "done" };
      await world.desk.lockPwRemove(world.socket, { type: "lock_pw_remove", opId: "x2", generation: 1, statement: STATEMENT });
      expect(world.sent.at(-1)).toMatchObject({ outcome: "done" });
      expect((await page(world)).info?.pw).toBeUndefined();
      expect(worker.asked.at(-1)).toEqual({
        route: "lockpwset",
        body: { lock: b64(lock.lock), kid: b64(lock.kid), generation: 1, statement: STATEMENT, request: null },
      });
    }, options(worker));
  });
});

describe("pw.never-kept", () => {
  it("keeps no request and no answer, in a log, a broadcast, the backend's bodies or the object's storage", async () => {
    const worker = new FakeWorker();
    await inWorld(async (world) => {
      await withPassword(world, worker);
      world.logged.length = 0;
      world.broadcast.length = 0;
      world.requests.length = 0;
      await open(world);
      worker.tried = { kind: "wrong", left: 19 };
      await open(world);
      await world.desk.lockPwSet(world.socket, { type: "lock_pw_set", requestId: "set1", generation: 1, statement: STATEMENT, request: REQUEST });
      const everything = [
        world.logged.join("\n"),
        JSON.stringify(world.broadcast),
        world.requests.map((body) => new TextDecoder().decode(body)).join("\n"),
      ].join("\n");
      for (const secret of [REQUEST, ANSWER, STATEMENT]) {
        expect(everything).not.toContain(secret);
      }
      // What is kept is the wrap and the salt, in the lock's sealed record: not in the clear in any row the object's storage holds.
      const rows = [...world.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'")];
      let dump = "";
      for (const row of rows) {
        dump += JSON.stringify([...world.storage.sql.exec(`SELECT * FROM "${String(row.name)}"`)], (_key, value) =>
          value instanceof ArrayBuffer ? b64(new Uint8Array(value)) : value,
        );
      }
      for (const kept of [WRAP, SALT, REQUEST, ANSWER]) {
        expect(dump).not.toContain(kept);
      }
    }, options(worker));
  });
});
