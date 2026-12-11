// A pod app's schedule is never asked for in the thread: a routine card that names an app (one an earlier build opened) is withdrawn on every device once the keys are
// held, a stopped app's open cards go the same way, and a plain routine card is left alone. Run against the real crypto core.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { RoutineDesk } from "./routines.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const work = { origin: "turn", id: "turn-1", thread: () => undefined, source: () => LEGACY_SOURCE } as const;
const SCHEDULE = { tz: "UTC", at: [420] };

async function rig(storage: DurableObjectStorage) {
  const person = new TestPerson();
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const session = person.session(keys.activationKey);
  const decode = (text: string): Uint8Array => {
    const bytes = decodeBase64url(text);
    if (bytes === undefined) {
      throw new Error("not base64url");
    }
    return bytes;
  };
  const opened = await keys.openSession(decode(session.intent), decode(session.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  const frames: ServerFrame[] = [];
  const desk = new RoutineDesk({
    storage,
    log: () => undefined,
    keys,
    heads: async () => person.heads,
    now: () => Date.now(),
    ready: () => true,
    broadcast: (frame) => frames.push(frame),
    sendTo: () => undefined,
    changed: () => undefined,
    register: async () => ({ ok: true }),
    say: async () => undefined,
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
  return { keys, desk, frames, storage };
}

const within = (run: (storage: DurableObjectStorage) => Promise<void>) =>
  runInDurableObject(syloStub(env, `routines-app-${crypto.randomUUID()}`), (_instance, state) => run(state.storage));

const openCards = (frames: readonly ServerFrame[]): RoutineCardFrame[] =>
  frames.flatMap((frame) => (frame.type === "card" && frame.kind === "routine" && frame.state === "open" ? [frame] : []));

const settledStates = (frames: readonly ServerFrame[]): string[] =>
  frames.flatMap((frame) => (frame.type === "card" && frame.kind === "routine" ? [frame.state] : []));

async function draft(rigged: Awaited<ReturnType<typeof rig>>, title: string, id = "turn-1"): Promise<void> {
  await rigged.desk.routinesFor({ ...work, id }).draft({ title, instructions: "Check it", schedule: SCHEDULE, scopes: ["core"] }, new AbortController().signal);
}

/** Makes the newest open card one that names an app, as a card an earlier build opened does, by sealing its words again with the member. */
function nameApp(rigged: Awaited<ReturnType<typeof rig>>, app: { id: string; run: string }, title: string): void {
  const row = rigged.storage.sql.exec("SELECT id, record, sealed FROM routine_cards WHERE state = 'open' ORDER BY id DESC LIMIT 1").one();
  const context = { use: "record", scope: "core", kind: "routine", id: String(row.record), version: 1 } as const;
  const words = JSON.parse(new TextDecoder().decode(rigged.keys.open(context as never, new Uint8Array(row.sealed as ArrayBuffer)))) as Record<string, unknown>;
  const sealed = rigged.keys.seal(context as never, new TextEncoder().encode(JSON.stringify({ ...words, title, app })));
  rigged.storage.sql.exec("UPDATE routine_cards SET sealed = ? WHERE id = ?", sealed, row.id);
}

describe("a pod app's routine cards", () => {
  it("closes an open card that names an app, on every device, and leaves a plain routine card open", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      await draft(rigged, "Plain", "turn-2");
      await draft(rigged, "Bitcoin price: fetch");
      nameApp(rigged, { id: "btc", run: "fetch" }, "Bitcoin price: fetch");
      rigged.frames.length = 0;

      expect(rigged.desk.closeAppCards()).toBe(1);
      expect(settledStates(rigged.frames)).toEqual(["closed"]);
      expect(rigged.desk.closeAppCards()).toBe(0);
      const left = storage.sql.exec("SELECT count(*) AS n FROM routine_cards WHERE state = 'open'").one();
      expect(Number(left.n)).toBe(1);
    });
  });

  it("withdraws the open cards of an app that was stopped, without telling a turn", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      await draft(rigged, "Bitcoin price: fetch");
      nameApp(rigged, { id: "btc", run: "fetch" }, "Bitcoin price: fetch");
      rigged.frames.length = 0;
      rigged.desk.stopApp("btc");
      expect(settledStates(rigged.frames)).toEqual(["closed"]);
      expect(openCards(rigged.frames)).toEqual([]);
    });
  });

  it("has no way to open a card for an app", () => {
    expect("offerApp" in RoutineDesk.prototype).toBe(false);
  });
});
