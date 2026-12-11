// The person's autonomy level in the sealed store (client protocol, rules 222, 227 and 233), in workerd, with a real crypto core and a
// backend that checks every changeset as the real one does: what each change seals and sends, what the outbox does when the backend
// refuses, and what a lost storage reads back. A level that never reaches the backend comes back undone when a storage is lost, and the
// level before it may be a looser one, so no refusal may drop one, and a record that can't be read comes back as one acted on as
// conservative, never as the default.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { type Autonomy, type AutonomyRead, autonomyActs, autonomyVersion } from "@sylo/loop/store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { type OutboxOutcome, sendOutbox } from "./outbox.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const person = new TestPerson();

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

interface World {
  readonly storage: DurableObjectStorage;
  readonly store: SealedStore;
  readonly keys: SyloKeys;
  readonly session: LiveIntent;
  readonly reach: SyloBackend;
  /** What the next changesets are answered, in order, in the backend's place: it never sees those. */
  readonly script: BackendAnswer<unknown>[];
  /** Every changeset posted, each as its changes (`put keeping v2`) with the code it was answered. */
  readonly posted: { readonly changes: readonly string[]; readonly code: string }[];
  send(): Promise<OutboxOutcome>;
  drain(): Promise<OutboxOutcome[]>;
}

async function inWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(anyStorage(), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const session = opened.intent;
    const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
    const client = new BackendClient({
      url: TEST_BACKEND_URL,
      account: encodeBase64url(person.account),
      signer,
      fetch: (input, init) => backend.handle(new Request(input, init)),
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(session)).toMatchObject({ ok: true });
    const store = new SealedStore(state.storage, keys);
    const script: BackendAnswer<unknown>[] = [];
    const posted: World["posted"] = [];
    const post = async (body: Uint8Array): Promise<BackendAnswer<unknown>> => {
      const answer = script.shift() ?? (await reach.changeset(session, body));
      const parsed = JSON.parse(new TextDecoder().decode(body)) as { changes: { op: string; kind: string; version: number }[] };
      posted.push({ changes: parsed.changes.map(({ op, kind, version }) => `${op} ${kind} v${version}`), code: answer.ok ? "ok" : answer.code });
      return answer;
    };
    const send = () => sendOutbox(store.outbox, post);
    const drain = async () => {
      const outcomes: OutboxOutcome[] = [];
      for (let tries = 0; tries < 6 && outcomes.at(-1) !== "drained"; tries++) {
        outcomes.push(await send());
      }
      return outcomes;
    };
    await use({ storage: state.storage, store, keys, session, reach, script, posted, send, drain });
  });
}

function sent(world: World, from = 0): string[] {
  return world.posted.slice(from).map(({ changes, code }) => `${changes.join(", ")}: ${code}`);
}

function outboxRows(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, version, apart, batch FROM outbox ORDER BY id")
    .toArray()
    .map((row) => `${row.op} ${row.kind} v${row.version}${row.apart === 1 ? " apart" : ""}${row.batch === null ? "" : " sent"}`);
}

/** The setting the backend holds for the person, as one of their devices opens it, with its record's version; undefined when it holds none. */
function atBackend(backend: TestBackend): { readonly version: number; readonly payload: Record<string, unknown> } | undefined {
  const records = backend.recordsOf(person).filter((kept) => kept.kind === "autonomy" && kept.deleted !== true);
  expect(records.length).toBeLessThanOrEqual(1);
  const [record] = records;
  if (record === undefined) {
    return undefined;
  }
  const ctx = { use: "record", scope: "core", kind: "autonomy", id: record.id, version: record.version } as const;
  return { version: record.version, payload: JSON.parse(person.open("core", ctx, record.envelope)) as Record<string, unknown> };
}

/** Says the backend's record of the setting is at another version than the store thinks, as when it moved on without it. */
function setHeld(backend: TestBackend, version: number): void {
  const found = [...backend.records].find(([, kept]) => kept.kind === "autonomy");
  if (found === undefined) {
    throw new Error("the backend holds no level");
  }
  backend.records.set(found[0], { ...found[1], version });
}

/** Everything the storage holds in the clear, every table's every value and every key-value entry, as text a word could be found in. */
function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  const show = (value: unknown): void => {
    values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : (JSON.stringify(value) ?? ""));
  };
  for (const table of SEALED_TABLES) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      Object.values(row).forEach(show);
    }
  }
  for (const [key, value] of storage.kv.list()) {
    values.push(key);
    show(value);
  }
  return values.join("\n");
}

function levelOf(read: AutonomyRead): Autonomy | undefined {
  return read.state === "set" ? read.autonomy : undefined;
}

/** A storage that starts empty reads back what `backend` kept, as a lost storage does. */
async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

/** What a storage lost now would read back of the level: the backend holds exactly what the store keeps. */
async function expectBackendHolds(backend: TestBackend, world: World): Promise<void> {
  expect(world.store.outbox.size()).toBe(0);
  const kept = levelOf(await world.store.autonomy.get());
  if (kept === undefined) {
    throw new Error("the store keeps no level");
  }
  const { level, at, version } = kept;
  expect(atBackend(backend)?.payload).toEqual({ v: 1, level, at, rev: version });
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true, autonomy: true });
    expect(await back.store.autonomy.get()).toEqual({ state: "set", autonomy: kept });
    // And the next change follows what the backend holds: taken without a conflict.
    expect(await back.store.autonomy.set(level === "proactive" ? "conservative" : "proactive", version, 9_000_000_000_000)).toMatchObject({ outcome: "done" });
    expect(await back.drain()).toEqual(["drained"]);
    expect(back.posted.map(({ code }) => code)).toEqual(["ok"]);
  });
}

describe("the autonomy level, sealed: each change", () => {
  it("seals the level in core under its record and version, and queues it for the backend, which then holds it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      expect(await world.store.autonomy.get()).toEqual({ state: "default" });
      expect(world.store.hasAutonomy()).toBe(false);
      await world.store.autonomy.set("conservative", 0, 1000);
      expect(world.store.hasAutonomy()).toBe(true);
      expect(outboxRows(world.storage)).toEqual(["put autonomy v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ version: 1, payload: { v: 1, level: "conservative", at: 1000, rev: 1 } });
      await world.store.autonomy.set("transcendence", 1, 2000);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ version: 2, payload: { v: 1, level: "transcendence", at: 2000, rev: 2 } });
      const [record] = backend.recordsOf(person).filter((kept) => kept.kind === "autonomy");
      expect(record?.id).toMatch(/^[A-Za-z0-9_-]{22}-autonomy$/);
      await expectBackendHolds(backend, world);
    });
  });

  it("keeps no level in the clear: every table and key-value entry holds envelopes, ids and numbers, and whether it asks first", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 1000);
      const clear = dump(world.storage);
      for (const word of ["conservative", "level"]) {
        expect(clear).not.toContain(word);
      }
      expect(world.storage.sql.exec("SELECT version, rev, asks FROM autonomy").toArray()).toEqual([{ version: 1, rev: 1, asks: 1 }]);
    });
  });

  // Security-bearing: a routine's occurrence is checked before its release, with no session's keys held (commands spec, rule 75).
  it("says without a key what it acts at, as last set or read with one: proactive for none, and conservative for a record not read since it was read back", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      expect(world.store.autonomy.actsWithoutKeys()).toBe("proactive");
      for (const [level, acts] of [
        ["conservative", "conservative"],
        ["transcendence", "proactive"],
        ["proactive", "proactive"],
        ["conservative", "conservative"],
      ] as const) {
        const read = await world.store.autonomy.get();
        expect(await world.store.autonomy.set(level, autonomyVersion(read), 1000)).toMatchObject({ outcome: "done" });
        expect(world.store.autonomy.actsWithoutKeys()).toBe(acts);
      }
      expect(await world.store.autonomy.set("proactive", 4, 2000)).toMatchObject({ outcome: "done" });
      expect(await world.drain()).toEqual(["drained"]);
      world.keys.dropKeys();
      await expect(world.store.autonomy.get()).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.store.autonomy.actsWithoutKeys()).toBe("proactive");
    });
    await readBack(backend, async (world) => {
      // Read back as the backend holds it, which no key has opened here yet.
      expect(world.storage.sql.exec("SELECT asks FROM autonomy").one().asks).toBeNull();
      expect(world.store.autonomy.actsWithoutKeys()).toBe("conservative");
      expect(await world.store.autonomy.get()).toMatchObject({ state: "set", autonomy: { level: "proactive" } });
      expect(world.store.autonomy.actsWithoutKeys()).toBe("proactive");
    });
  });

  it("changes nothing without a key: a set is refused, what was kept stays, and nothing is read", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 1000);
      world.keys.dropKeys();
      await expect(world.store.autonomy.set("proactive", 1, 2000)).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.autonomy.get()).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.storage.sql.exec("SELECT version, rev FROM autonomy").toArray()).toEqual([{ version: 1, rev: 1 }]);
      expect(outboxRows(world.storage)).toEqual(["put autonomy v1"]);
    });
  });

  it("lets a newer change take the place of one still waiting unsent, under its version", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 1000);
      await world.store.autonomy.set("proactive", 1, 2000);
      await world.store.autonomy.set("conservative", 2, 3000);
      expect(outboxRows(world.storage)).toEqual(["put autonomy v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ version: 1, payload: { v: 1, level: "conservative", at: 3000, rev: 3 } });
      await expectBackendHolds(backend, world);
    });
  });
});

describe("the autonomy level, sealed: a refusal never drops it", () => {
  async function settled(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("proactive", 0, 1000);
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await use(world);
    });
  }

  it("waits when the backend can't write the change in the Unlock Log, and sends it once it can", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      await world.store.autonomy.set("conservative", 1, 2000);
      world.script.push({ ok: false, status: 503, code: "log_unavailable" });
      expect(await world.send()).toBe("held");
      expect(outboxRows(world.storage)).toEqual(["put autonomy v2 sent"]);
      expect(atBackend(backend)?.payload).toMatchObject({ level: "proactive" });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put autonomy v2: log_unavailable", "put autonomy v2: ok"]);
      await expectBackendHolds(backend, world);
    });
  });

  it("seals the level again under the version after the backend's when its version conflicts", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      setHeld(backend, 5);
      await world.store.autonomy.set("conservative", 1, 2000);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put autonomy v2: version_conflict", "put autonomy v6: ok"]);
      expect(atBackend(backend)).toEqual({ version: 6, payload: { v: 1, level: "conservative", at: 2000, rev: 2 } });
      expect(await world.store.autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 2000, version: 2 } });
      await expectBackendHolds(backend, world);
    });
  });

  it.for(["wrong_epoch", "quota_exceeded", "not_in_intent", "invalid_request"])(
    "seals the level again and sends it apart when the backend refuses it for good with %s, never dropping it",
    async (code) => {
      const backend = new TestBackend(person);
      await settled(backend, async (world) => {
        await world.store.autonomy.set("conservative", 1, 2000);
        world.script.push({ ok: false, status: 400, code }, { ok: false, status: 400, code });
        expect(await world.send()).toBe("held");
        expect(outboxRows(world.storage)).toEqual(["put autonomy v2 apart"]);
        expect(await world.drain()).toEqual(["drained"]);
        expect(sent(world)).toEqual([`put autonomy v2: ${code}`, `put autonomy v2: ${code}`, "put autonomy v2: ok"]);
        await expectBackendHolds(backend, world);
      });
    },
  );

  it("never drops a change the backend keeps refusing: it waits apart, and a message beside it still goes", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      await world.store.autonomy.set("conservative", 1, 2000);
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 2001);
      const refusal = { ok: false, status: 400, code: "wrong_epoch" } as const;
      world.script.push(refusal, refusal, refusal);
      await world.send();
      await world.send();
      expect(outboxRows(world.storage)).toContain("put autonomy v2 apart");
      expect(await world.drain()).toContain("drained");
      await expectBackendHolds(backend, world);
    });
  });

  it("holds up no other record when what is kept can't be opened to be sealed again: its change waits apart, as it was", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      // The backend moved on, so the change conflicts; and what the store keeps of the level is damaged where it lies.
      setHeld(backend, 5);
      await world.store.autonomy.set("conservative", 1, 2000);
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 2001);
      world.storage.sql.exec("UPDATE autonomy SET sealed = X'00'");
      expect(await world.store.autonomy.get()).toEqual({ state: "unavailable", version: 2 });
      expect(await world.send()).toBe("held");
      // The message beside it went in a changeset of its own; the level's change is still there, apart, and was tried once more alone.
      expect(sent(world)).toEqual(["put autonomy v2, put message v1: version_conflict", "put message v1: ok", "put autonomy v2: version_conflict"]);
      expect(outboxRows(world.storage)).toEqual(["put autonomy v2 apart"]);
      // The person sets it anew, at the version the devices were told: that one is sealed, sent, and held by the backend.
      expect(await world.store.autonomy.set("conservative", 2, 3000)).toMatchObject({ outcome: "done", changed: true });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toEqual({ version: 6, payload: { v: 1, level: "conservative", at: 3000, rev: 3 } });
      await expectBackendHolds(backend, world);
    });
  });
});

describe("the autonomy level, sealed: what can't be read is acted on as conservative", () => {
  function plant(world: World, payload: unknown): void {
    const row = world.storage.sql.exec("SELECT record, version FROM autonomy").one();
    const ctx = { use: "record", scope: "core", kind: "autonomy", id: String(row.record), version: Number(row.version) } as const;
    const sealed = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify(payload)));
    world.storage.sql.exec("UPDATE autonomy SET sealed = ?", sealed.slice().buffer);
  }

  const unreadable: readonly (readonly [string, unknown])[] = [
    ["a payload version it doesn't know", { v: 2, level: "conservative", at: 1000, rev: 1 }],
    ["no payload version", { level: "proactive", at: 1000, rev: 1 }],
    ["a level that isn't one", { v: 1, level: "full", at: 1000, rev: 1 }],
    ["a level that isn't text", { v: 1, level: 1, at: 1000, rev: 1 }],
    ["no time", { v: 1, level: "proactive", rev: 1 }],
    ["another version than its row's", { v: 1, level: "proactive", at: 1000, rev: 4 }],
    ["something that is no object", ["proactive"]],
  ];

  it.for(unreadable)("reads a level with %s as unavailable at its version, acted on as conservative, never as the default", async ([, payload]) => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("proactive", 0, 1000);
      plant(world, payload);
      const read = await world.store.autonomy.get();
      expect(read).toEqual({ state: "unavailable", version: 1 });
      expect(autonomyActs(read)).toBe("conservative");
      // What it was read as is what a check without keys answers from then on.
      expect(world.store.autonomy.actsWithoutKeys()).toBe("conservative");
      expect(await world.store.autonomy.set("proactive", 0, 2000)).toEqual({ outcome: "changed", read: { state: "unavailable", version: 1 } });
      expect(await world.store.autonomy.set("proactive", 1, 2000)).toMatchObject({ outcome: "done", changed: true });
    });
  });

  it("reads an envelope that doesn't open as unavailable", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("proactive", 0, 1000);
      world.storage.sql.exec("UPDATE autonomy SET version = 9");
      expect(await world.store.autonomy.get()).toEqual({ state: "unavailable", version: 1 });
    });
  });
});

describe("the autonomy level, sealed: a lost storage reads it back", () => {
  it("reads back the level of a history that holds nothing else, and nothing when the backend holds none", async () => {
    const backend = new TestBackend(person);
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, autonomy: false });
      expect(await world.store.autonomy.get()).toEqual({ state: "default" });
    });
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 1000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toEqual({
        ok: true,
        messages: 0,
        erasures: 0,
        notes: 0,
        pages: 0,
        journal: 0,
        profile: false,
        keeping: false,
        brief: false,
        autonomy: true,
        stickers: false,
        todos: false,
      });
      expect(await world.store.autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 1000, version: 1 } });
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("reads back the level with the conversation and the setting, each in its own record", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 500);
      await world.store.keeping.set({ remember: false, say: true, leaveOut: [] }, 0, 900);
      await world.store.autonomy.set("conservative", 0, 1000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, keeping: true, autonomy: true });
      expect(levelOf(await world.store.autonomy.get())?.level).toBe("conservative");
    });
  });

  it("takes the level last set, whichever store's record holds it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("proactive", 0, 1000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 5000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world) => {
      expect(await world.store.autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 5000, version: 1 } });
    });
  });

  it("reads back as unavailable when one store's record can't be read, though another's reads: nothing says it isn't the one last set", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 1000);
      const row = world.storage.sql.exec("SELECT record FROM autonomy").one();
      const ctx = { use: "record", scope: "core", kind: "autonomy", id: String(row.record), version: 1 } as const;
      const sealed = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify({ v: 9, level: "conservative" })));
      world.storage.sql.exec("UPDATE outbox SET envelope = ? WHERE kind = 'autonomy'", sealed.slice().buffer);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("proactive", 0, 5000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world) => {
      const read = await world.store.autonomy.get();
      expect(read.state).toBe("unavailable");
      expect(autonomyActs(read)).toBe("conservative");
    });
  });

  it("keeps a level made in this storage before the history was read back: the person's later word stays", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 500);
      await world.store.autonomy.set("proactive", 0, 1000);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.autonomy.set("conservative", 0, 7000);
      const outcome = await new History(world.store, world.keys, world.reach).restore(world.session);
      expect(outcome).toMatchObject({ ok: true, messages: 1, autonomy: false });
      expect(await world.store.autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 7000, version: 1 } });
    });
  });

  it("reads back a record that doesn't read as a level as unavailable, acted on as conservative: never as the default", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 500);
      await world.store.autonomy.set("conservative", 0, 1000);
      const row = world.storage.sql.exec("SELECT record FROM autonomy").one();
      const ctx = { use: "record", scope: "core", kind: "autonomy", id: String(row.record), version: 1 } as const;
      const sealed = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify({ v: 2, level: "full", at: 1000, rev: 1 })));
      world.storage.sql.exec("UPDATE outbox SET envelope = ? WHERE kind = 'autonomy'", sealed.slice().buffer);
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, autonomy: true });
      const read = await world.store.autonomy.get();
      expect(read).toEqual({ state: "unavailable", version: 1 });
      expect(autonomyActs(read)).toBe("conservative");
      // A set naming that version writes it anew, after the record the backend holds.
      expect(await world.store.autonomy.set("proactive", 1, 2000)).toMatchObject({ outcome: "done", changed: true });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put autonomy v2: ok"]);
    });
  });
});
