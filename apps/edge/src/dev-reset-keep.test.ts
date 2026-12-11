// A dev user's reset keeps when its Sylo's storage began and the records that time guards (crypto objects spec, rules 79 and 100), in workerd
// with the crypto core: an approval signed at once after the reset is taken, one used before it is still refused, the cancel records stay and
// everything else goes; a real loss of storage keeps none of it and refuses for two minutes; and a reset for another name changes nothing.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ApprovalCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalDesk, type DeskHost, STORAGE_START_KEY } from "./approvals.ts";
import { cancelRecords } from "./cancels.ts";
import { keptAcrossReset, restoreAfterReset } from "./dev-reset-keep.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const SEND = "sylo test send --to ana@example.com --text 'Lunch at 1?'";
/** A turn that reads the manual, proposes the send, and says it waits. */
const PROPOSING = [{ commands: ["sylo help test send"] }, { commands: [SEND] }, { text: ["It's waiting for your tap."] }] as const;
/** The schema the cancel records are kept in (cancels.ts), for a record put in place as the cancel route keeps one. */
const CANCELS = "CREATE TABLE IF NOT EXISTS cancel_records (names TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (names, target))";
const TEN_MINUTES_AGO = (): number => Date.now() - 10 * 60_000;
/** Each test runs conversations through the crypto core and a restart: room for a busy machine. */
const FLOW_MS = 30_000;

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A device of minor 3 connected to the person's Sylo, holding a session for it. */
async function connected(person: TestPerson): Promise<Device> {
  const device = await connect(person.name);
  const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, 3)));
  device.send(session);
  await device.drain();
  return device;
}

/** Asks for a test send, as a turn proposes one, and waits for its approval card. */
async function cardFor(device: Device, clientMessageId: string): Promise<ApprovalCardFrame> {
  model.streamFn = scriptedModel([...PROPOSING]).streamFn;
  device.send({ type: "send", clientMessageId, text: "Text Ana about lunch" });
  const { frame } = await device.until((each) => each.type === "card" && each.kind === "approval" && each.state === "open", 10_000);
  if (frame.type !== "card" || frame.kind !== "approval") {
    throw new Error("not an approval card");
  }
  return frame;
}

/** Sends the approval, and answers with the first frame that says what became of it: the card settled, or a refusal. */
async function answered(device: Device, card: ApprovalCardFrame, approval: string): Promise<ServerFrame> {
  device.send({ type: "approve", cardId: card.cardId, approval });
  const { frame } = await device.until(
    (each) =>
      (each.type === "approval_refused" && each.cardId === card.cardId) ||
      (each.type === "card" && each.kind === "approval" && each.cardId === card.cardId && each.state === "approved" && each.outcome !== undefined),
    10_000,
  );
  return frame;
}

interface Bookkeeping {
  readonly start: unknown;
  readonly uses: readonly { readonly approval: string; readonly used: number }[];
  readonly cancels: readonly { readonly names: string; readonly target: string }[];
  readonly cards: number;
}

function tableHolds(storage: DurableObjectStorage, name: string): boolean {
  return storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name).toArray().length > 0;
}

/** The storage start and the records it guards, as the approval check reads them, and how many approval cards are kept. */
function bookkeeping(name: string): Promise<Bookkeeping> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const { storage } = state;
    const uses = tableHolds(storage, "approval_uses")
      ? storage.sql
          .exec("SELECT approval, used FROM approval_uses ORDER BY approval")
          .toArray()
          .map((row) => ({ approval: String(row.approval), used: Number(row.used) }))
      : [];
    const cards = tableHolds(storage, "approval_cards") ? Number(storage.sql.exec("SELECT count(*) AS n FROM approval_cards").one().n) : 0;
    return { start: storage.kv.get(STORAGE_START_KEY), uses, cancels: tableHolds(storage, "cancel_records") ? cancelRecords(storage) : [], cards };
  });
}

/** Clears the Sylo as `/dev/reset` does, then waits until it has restarted and answers again. */
async function devReset(name: string): Promise<void> {
  const stub = syloStub(env, name);
  expect(await stub.clearForDev(name)).toBe("cleared");
  await stub.restartForDev(name).catch(() => undefined);
  await vi.waitFor(() => runInDurableObject(syloStub(env, name), () => true), { timeout: 5000 });
}

/** The approval's id and the run its action object names, as the check reads them. */
function approvalParts(person: TestPerson, card: ApprovalCardFrame, approval: string) {
  const action = decodeBase64url(card.action) ?? new Uint8Array();
  const signed = decodeBase64url(approval) ?? new Uint8Array();
  const decodedAction = person.crypto.decodeObject("action", action);
  const decodedApproval = person.crypto.decodeObject("approval", signed);
  if (!decodedAction.ok || !decodedApproval.ok) {
    throw new Error("not an approval of an action");
  }
  return { action, signed, run: String(decodedAction.object.run), id: decodedApproval.id };
}

describe("a dev user's reset", { timeout: FLOW_MS }, () => {
  it("takes an approval signed at once after it, still refuses one used before it, and keeps the cancel records but not the cards", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const backdated = TEN_MINUTES_AGO();
    const device = await connect(person.name);
    await device.open(0, 3);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, backdated);
      state.storage.sql.exec(CANCELS);
      state.storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('intent', 'cancelled-intent-id')");
    });
    device.close(1000);
    const before = await connected(person);
    const first = await cardFor(before, "first");
    const used = person.approval(first.action);
    expect(await answered(before, first, used)).toMatchObject({ state: "approved", outcome: "done" });
    const kept = await bookkeeping(person.name);
    expect(kept).toMatchObject({ start: backdated, uses: [{ used: 1 }], cards: 1 });

    await devReset(person.name);
    expect(await bookkeeping(person.name)).toEqual({ ...kept, cards: 0, cancels: [{ names: "intent", target: "cancelled-intent-id" }] });

    // The approval used before the reset, were its action's card open again: the use kept refuses it, where without it it would pass.
    const parts = approvalParts(person, first, used);
    const check = { approval: parts.signed, action: parts.action, kind: "send", connection: "test", run: parts.run, now: Date.now(), since: backdated };
    expect(person.chain.verifyApproval({ ...check, used: (await bookkeeping(person.name)).uses[0]?.used ?? 0 })).toEqual({
      ok: false,
      code: "approval_used_up",
    });
    expect(person.chain.verifyApproval({ ...check, used: 0 })).toMatchObject({ ok: true });

    // A new card, approved at once: no two-minute hold, as the storage start is the one the reset kept.
    const after = await connected(person);
    const second = await cardFor(after, "second");
    expect(await answered(after, second, person.approval(second.action))).toMatchObject({ state: "approved", outcome: "done" });
    expect((await bookkeeping(person.name)).uses).toHaveLength(2);
    after.close(1000);
  });

  it("is refused for another's name, and changes nothing of the storage", async () => {
    const name = `dev-reset-keep-${crypto.randomUUID()}`;
    await runInDurableObject(syloStub(env, name), (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, 1234);
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS approval_uses (approval TEXT PRIMARY KEY, used INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT INTO approval_uses (approval, used) VALUES ('a-use', 1)");
    });
    const before = await bookkeeping(name);
    expect(await syloStub(env, name).clearForDev(`${name}-other`)).toBe("refused");
    expect(await bookkeeping(name)).toEqual(before);
  });
});

describe("a real loss of storage", { timeout: FLOW_MS }, () => {
  it("keeps nothing: a new storage start and no uses, so an approval signed at once is refused for its two minutes", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const name = person.name;
    const backdated = TEN_MINUTES_AGO();
    await runInDurableObject(syloStub(env, name), (_instance, state) => {
      state.storage.kv.put(STORAGE_START_KEY, backdated);
      state.storage.sql.exec("CREATE TABLE IF NOT EXISTS approval_uses (approval TEXT PRIMARY KEY, used INTEGER NOT NULL)");
      state.storage.sql.exec("INSERT INTO approval_uses (approval, used) VALUES ('a-use', 1)");
    });
    const lostAt = Date.now();
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAll();
      state.abort("lost");
    }).catch(() => undefined);
    // The restarted object records a new start before anything else touches its empty storage.
    const after = await vi.waitFor(() => bookkeeping(name), { timeout: 5000 });
    expect(after).toMatchObject({ uses: [], cancels: [], cards: 0 });
    expect(after.start).toBeGreaterThanOrEqual(lostAt);
    // What the approval check is given after it: no uses and the new start, which refuses an approval signed at once.
    const encoded = person.crypto.encodeObject("action", {
      kind: "send",
      account: person.account,
      run: "run-1",
      idem: new Uint8Array(16).fill(5),
      connection: "test",
      to: ["ana@example.com"],
      text: "Lunch at 1?",
    });
    if (!encoded.ok) {
      throw new Error(encoded.code);
    }
    const approval = decodeBase64url(person.approval(encodeBase64url(encoded.bytes))) ?? new Uint8Array();
    const check = { approval, action: encoded.bytes, kind: "send", connection: "test", run: "run-1", now: Date.now(), used: 0 };
    expect(person.chain.verifyApproval({ ...check, since: Number(after.start) })).toEqual({ ok: false, code: "approval_used_up" });
    expect(person.chain.verifyApproval({ ...check, since: backdated })).toMatchObject({ ok: true });
  });
});

/** An approval desk on a storage of its own, for its tables made as the desk makes them. */
function deskOn(storage: DurableObjectStorage): ApprovalDesk {
  return new ApprovalDesk({
    storage,
    log: () => undefined,
    keys: {} as DeskHost["keys"],
    heads: async () => [],
    now: () => Date.now(),
    broadcast: () => undefined,
    minorOf: () => 1000,
    sendTo: () => undefined,
    changed: () => undefined,
    carryOut: () => Promise.reject(new Error("nothing is carried out here")),
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
}

describe("what the reset keeps", () => {
  it("is the start, the uses and the cancel records, put back in tables made as before, and nothing else", async () => {
    await runInDurableObject(syloStub(env, `dev-reset-keep-${crypto.randomUUID()}`), async (_instance, state) => {
      const { storage } = state;
      deskOn(storage);
      storage.kv.put(STORAGE_START_KEY, 1234);
      storage.sql.exec("INSERT INTO approval_uses (approval, used) VALUES ('Zmlyc3Q', 1), ('c2Vjb25k', 3)");
      storage.sql.exec(CANCELS);
      storage.sql.exec("INSERT INTO cancel_records (names, target) VALUES ('routine', 'r-1'), ('task', 't-1')");
      storage.kv.put("other", "goes");
      const shape = storage.sql.exec("SELECT name, sql FROM sqlite_master WHERE name IN ('approval_uses', 'cancel_records') ORDER BY name").toArray();
      const kept = keptAcrossReset(storage);
      await storage.deleteAll();
      expect(kept !== undefined && restoreAfterReset(storage, kept)).toBe(true);
      expect(storage.kv.get(STORAGE_START_KEY)).toBe(1234);
      expect(storage.kv.get("other")).toBeUndefined();
      expect(storage.sql.exec("SELECT name, sql FROM sqlite_master WHERE name IN ('approval_uses', 'cancel_records') ORDER BY name").toArray()).toEqual(shape);
      expect(storage.sql.exec("SELECT approval, used FROM approval_uses ORDER BY approval").toArray()).toEqual([
        { approval: "Zmlyc3Q", used: 1 },
        { approval: "c2Vjb25k", used: 3 },
      ]);
      expect(cancelRecords(storage)).toEqual(
        expect.arrayContaining([
          { names: "routine", target: "r-1" },
          { names: "task", target: "t-1" },
        ]),
      );
      expect(tableHolds(storage, "approval_cards")).toBe(false);
      // A desk made after it finds its uses where it left them.
      expect(deskOn(storage).usesOf(decodeBase64url("c2Vjb25k") ?? new Uint8Array())).toBe(3);
    });
  });

  it("is nothing without a storage start, and all or nothing: a failure part way writes neither the records nor the start", async () => {
    await runInDurableObject(syloStub(env, `dev-reset-keep-${crypto.randomUUID()}`), async (_instance, state) => {
      const { storage } = state;
      deskOn(storage);
      storage.kv.delete(STORAGE_START_KEY);
      expect(keptAcrossReset(storage)).toBeUndefined();
      storage.kv.put(STORAGE_START_KEY, 1234);
      storage.sql.exec("INSERT INTO approval_uses (approval, used) VALUES ('first', 1)");
      const kept = keptAcrossReset(storage);
      if (kept === undefined) {
        throw new Error("nothing kept");
      }
      await storage.deleteAll();
      const broken = { ...kept, tables: [...kept.tables, { name: "broken", create: "CREATE TABLE broken (", insert: "", rows: [] }] };
      expect(restoreAfterReset(storage, broken)).toBe(false);
      expect(storage.kv.get(STORAGE_START_KEY)).toBeUndefined();
      expect(tableHolds(storage, "approval_uses")).toBe(false);
      // Counted again between the read and the write, a use keeps its higher count.
      storage.sql.exec(kept.tables[0]?.create ?? "");
      storage.sql.exec("INSERT INTO approval_uses (approval, used) VALUES ('first', 2)");
      expect(restoreAfterReset(storage, kept)).toBe(true);
      expect(storage.sql.exec("SELECT used FROM approval_uses WHERE approval = 'first'").one().used).toBe(2);
    });
  });
});
