// The person's to-do list in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real
// one does: what each change seals and sends, how big what it seals is, what the outbox does when the backend refuses, and what a list this
// edge can't read becomes. What the person made of the list is never taken back, so no refusal may drop a change of it, and no size may say
// how many items it holds.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { STARTERS } from "@sylo/protocol/client/starters";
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
import { type KeptTodo, TODOS_PAD_STEP, type TodoList, TodosRefused } from "./todo-list.ts";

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
  readonly reach: SyloBackend;
  readonly session: LiveIntent;
  /** What the next changesets are answered, in order, in the backend's place: it never sees those. */
  readonly script: BackendAnswer<unknown>[];
  /** Every changeset posted, each as its changes (`put todos v2`) with the code it was answered. */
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
    await use({ storage: state.storage, store, keys, reach, session, script, posted, send, drain });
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

/** The list the backend holds for the person, as one of their devices opens it: its record, version, plaintext's size and payload. */
function atBackend(backend: TestBackend): {
  readonly record: string;
  readonly version: number;
  readonly size: number;
  readonly payload: Record<string, unknown>;
} {
  const records = backend.recordsOf(person).filter((kept) => kept.kind === "todos" && kept.deleted !== true);
  expect(records).toHaveLength(1);
  const [record] = records;
  if (record === undefined) {
    throw new Error("the backend holds no list");
  }
  const ctx = { use: "record", scope: "core", kind: "todos", id: record.id, version: record.version } as const;
  const plaintext = person.open("core", ctx, record.envelope);
  return {
    record: record.id,
    version: record.version,
    size: new TextEncoder().encode(plaintext).length,
    payload: JSON.parse(plaintext) as Record<string, unknown>,
  };
}

/** Says the backend's record of the list is at another version than the store thinks, as when it moved on without it. */
function setHeld(backend: TestBackend, version: number): void {
  const found = [...backend.records].find(([, kept]) => kept.kind === "todos");
  if (found === undefined) {
    throw new Error("the backend holds no list");
  }
  backend.records.set(found[0], { ...found[1], version });
}

/** Everything the storage holds in the clear, every table's every value and every key-value entry, as text an id could be found in. */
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

const ids = ["t-aaaaaaaaaa", "t-bbbbbbbbbb", "t-cccccccc22"];

function item(index: number, more: Partial<KeptTodo> = {}): KeptTodo {
  const starter = STARTERS[index];
  if (starter === undefined) {
    throw new Error("no such starter");
  }
  return { id: `t-${String.fromCharCode(97 + index).repeat(10)}`, starter: starter.id, addedAt: 1000, state: "todo", ...more };
}

/** A change that adds the starters at `indexes`, in the way the desk does. */
const add =
  (indexes: readonly number[], at = 1000) =>
  (list: TodoList): TodoList => ({
    ...list,
    seededAt: list.seededAt ?? at,
    catalog: 1,
    items: [...list.items, ...indexes.map((index) => item(index, { addedAt: at }))],
  });

const tick =
  (id: string, at: number) =>
  (list: TodoList): TodoList => ({ ...list, items: list.items.map((each) => (each.id === id ? { ...each, state: "done", doneAt: at, by: "hand" } : each)) });

describe("the to-do list, sealed: each change", () => {
  it("seals the list in core under its record and version, and queues it for the backend, which then holds it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      expect(outboxRows(world.storage)).toEqual(["put todos v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put todos v1: ok"]);
      const held = atBackend(backend);
      expect(held.record).toMatch(/^[A-Za-z0-9_-]{22}-todos$/);
      expect(held).toMatchObject({
        version: 1,
        payload: { v: 1, rev: 1, catalog: 1, items: [{ starter: "connect", state: "todo" }, { starter: "connect-email" }], order: [] },
      });
      await world.store.todos.update(tick(item(0).id, 2000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2, items: [{ state: "done", doneAt: 2000, by: "hand" }, { state: "todo" }] } });
    });
  });

  it("pads what it seals to whole 4 KiB steps: a list of two items and one of every starter seal to the same size", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      const small = world.storage.sql.exec("SELECT length(sealed) AS size FROM todos").one().size;
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).size).toBe(TODOS_PAD_STEP);
      await world.store.todos.update((list) => ({ ...list, items: [...list.items, ...STARTERS.slice(2).map((_, index) => item(index + 2))] }));
      expect(world.storage.sql.exec("SELECT length(sealed) AS size FROM todos").one().size).toBe(small);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).size).toBe(TODOS_PAD_STEP);
    });
  });

  it("keeps no starter or item in the clear: every table and key-value entry holds envelopes, ids and numbers", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({ ...add(STARTERS.map((_, index) => index))(list), order: [`t:${item(0).id}`] }));
      const clear = dump(world.storage);
      for (const word of [...STARTERS.map((starter) => starter.id), ...ids, item(0).id, "starter", "items", "seededAt"]) {
        expect(clear).not.toContain(word);
      }
      expect(world.storage.sql.exec("SELECT version, rev FROM todos").toArray()).toEqual([{ version: 1, rev: 1 }]);
    });
  });

  it("changes nothing without a key: a change is refused and what was kept stays, and nothing is read", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      world.keys.dropKeys();
      await expect(world.store.todos.update(add([1]))).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.todos.get()).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.storage.sql.exec("SELECT version, rev FROM todos").toArray()).toEqual([{ version: 1, rev: 1 }]);
      expect(outboxRows(world.storage)).toEqual(["put todos v1"]);
    });
  });

  it("lets a newer change take the place of one still waiting unsent, under its version: the backend is sent the list once", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      await world.store.todos.update(add([1]));
      await world.store.todos.update(add([2]));
      expect(outboxRows(world.storage)).toEqual(["put todos v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put todos v1: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 1, payload: { rev: 3 } });
    });
  });

  it("queues a change made while the one before is out and unanswered after it, under the next version", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      await world.store.todos.update(add([1]));
      expect(outboxRows(world.storage)).toEqual(["put todos v1 sent", "put todos v2"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put todos v1: unreachable", "put todos v1: ok", "put todos v2: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2 } });
    });
  });

  it("answers no change as unchanged and writes nothing", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      expect(await world.store.todos.update(() => undefined)).toMatchObject({ outcome: "done", changed: false });
      expect(outboxRows(world.storage)).toEqual([]);
      await world.store.todos.update(add([0]));
      expect(await world.store.todos.update(() => undefined)).toMatchObject({ outcome: "done", changed: false });
      expect(outboxRows(world.storage)).toEqual(["put todos v1"]);
    });
  });
});

describe("the to-do list, sealed: what the person made of it stays", () => {
  it("refuses a change that drops an item, rewrites one or lowers the catalog, writing nothing", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      const refused = async (change: (list: TodoList) => TodoList) => {
        const error = await world.store.todos.update(change).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(TodosRefused);
        return (error as TodosRefused).code;
      };
      expect(await refused((list) => ({ ...list, items: list.items.slice(0, 1) }))).toBe("revoked");
      expect(await refused((list) => ({ ...list, items: list.items.map((each) => ({ ...each, addedAt: 5 })) }))).toBe("rewritten");
      expect(await refused((list) => ({ ...list, catalog: 0 }))).toBe("rewritten");
      expect(await refused((list) => ({ ...list, items: [...list.items, { ...item(2), parent: "t-zzzzzzzzzz" }] }))).toBe("unreadable");
      expect(world.storage.sql.exec("SELECT version, rev FROM todos").toArray()).toEqual([{ version: 1, rev: 1 }]);
    });
  });

  it("keeps a starter and a member a newer version wrote, and writes them back as they were", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({
        ...add([0])(list),
        items: [
          { ...item(0), rest: { note: "kept" } },
          { id: "t-dddddddddd", starter: "from-a-newer-catalog", addedAt: 1500, state: "todo" },
        ],
        rest: { future: 7 },
      }));
      const read = await world.store.todos.get();
      expect(read).toMatchObject({ state: "set", list: { rest: { future: 7 }, items: [{ rest: { note: "kept" } }, { starter: "from-a-newer-catalog" }] } });
      await world.store.todos.update(tick(item(0).id, 2000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).payload).toMatchObject({ future: 7, items: [{ note: "kept", state: "done" }, { starter: "from-a-newer-catalog" }] });
    });
  });

  it("keeps the person's name for an item sealed, and reads it back after a reload, beside a member a newer version wrote (rule 611)", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({
        ...add([0, 1])(list),
        items: add([0, 1])(list).items.map((each, at) => (at === 0 ? { ...each, rest: { note: "kept" } } : each)),
      }));
      await world.store.todos.update((list) => ({
        ...list,
        items: list.items.map((each, at) => (at === 0 ? { ...each, name: "Wire up my work email" } : each)),
      }));
      expect(await world.drain()).toEqual(["drained"]);
      const read = await world.store.todos.get();
      expect(read).toMatchObject({ state: "set", list: { items: [{ name: "Wire up my work email", rest: { note: "kept" } }, {}] } });
      expect((read.state === "set" ? read.list.items[1] : undefined)?.name).toBeUndefined();
      expect(atBackend(backend).payload).toMatchObject({ items: [{ name: "Wire up my work email", note: "kept" }, { starter: item(1).starter }] });
      // The sealed record holds the name only inside the ciphertext.
      expect(dump(world.storage)).not.toContain("Wire up my work email");
    });
  });

  it("refuses a name an item may not have, writing nothing", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      for (const name of ["", " padded ", "two\nlines", "x".repeat(121)]) {
        await expect(world.store.todos.update((list) => ({ ...list, items: list.items.map((each) => ({ ...each, name })) }))).rejects.toBeInstanceOf(
          TodosRefused,
        );
      }
    });
  });

  it("reads a list it can't open as unavailable and never writes over it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      world.storage.sql.exec("UPDATE todos SET sealed = X'00'");
      expect(await world.store.todos.get()).toEqual({ state: "unavailable", version: 1 });
      expect(await world.store.todos.update(add([1]))).toEqual({ outcome: "unavailable", version: 1 });
      expect(world.storage.sql.exec("SELECT version, rev FROM todos").toArray()).toEqual([{ version: 1, rev: 1 }]);
    });
  });
});

describe("the to-do list, sealed: a refusal never drops it", () => {
  async function settled(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await use(world);
    });
  }

  it("seals the list again under the version after the backend's when its version conflicts, and the backend ends holding it", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      setHeld(backend, 5);
      await world.store.todos.update(add([1]));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put todos v2: version_conflict", "put todos v6: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 6, size: TODOS_PAD_STEP, payload: { rev: 2 } });
    });
  });

  it.for(["wrong_epoch", "quota_exceeded", "not_in_intent", "invalid_request"])(
    "seals the list again under the version it had and sends it apart when the backend refuses it for good with %s",
    async (code) => {
      const backend = new TestBackend(person);
      await settled(backend, async (world) => {
        await world.store.todos.update(add([1]));
        await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 2001);
        world.script.push({ ok: false, status: 400, code }, { ok: false, status: 400, code });
        expect(await world.send()).toBe("held");
        // The message's change is dropped as it always was, but for storage, where it is parked, out of the send queue; the list's is set apart, never dropped.
        expect(outboxRows(world.storage)).toEqual(code === "quota_exceeded" ? ["put message v1", "put todos v2 apart"] : ["put todos v2 apart"]);
        expect(await world.drain()).toEqual(["drained"]);
        expect(sent(world)).toEqual([`put todos v2, put message v1: ${code}`, `put todos v2: ${code}`, "put todos v2: ok"]);
        expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2 } });
      });
    },
  );
});

describe("the to-do list, sealed: no id leaves it", () => {
  it("puts no starter or item id in a log line or an error's words, however the backend answers and whatever can't be read", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add(STARTERS.map((_, index) => index)));
      world.script.push({ ok: false, status: 400, code: "invalid_request" }, { ok: false, status: 400, code: "version_conflict" });
      await world.drain();
      world.storage.sql.exec("UPDATE todos SET sealed = X'00'");
      await world.store.todos.get();
      await world.store.todos.update(add([1])).catch(() => undefined);
    });
    const spoken = lines.join("\n");
    for (const word of [...STARTERS.map((starter) => starter.id), item(0).id]) {
      expect(spoken).not.toContain(word);
    }
  });
});

/** A storage that starts empty, as a lost one does, and reads its history back before `use`. */
async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

async function listOf(store: SealedStore): Promise<TodoList> {
  const read = await store.todos.get();
  expect(read.state).toBe("set");
  if (read.state !== "set") {
    throw new Error("no list");
  }
  return read.list;
}

describe("the to-do list, sealed: a lost storage reads it back", () => {
  it("reads back the list as it was, ticks and order included, and the next change follows the backend's version", async () => {
    const backend = new TestBackend(person);
    let kept: TodoList | undefined;
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({ ...add([0, 1, 2])(list), order: [`t:${item(0).id}`, `t:${item(2).id}`] }));
      await world.store.todos.update(tick(item(2).id, 2000));
      expect(await world.drain()).toEqual(["drained"]);
      kept = await listOf(world.store);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, todos: true });
      expect(await listOf(back.store)).toEqual(kept);
      expect(back.store.outbox.size()).toBe(0);
      await back.store.todos.update(tick(item(0).id, 3000));
      expect(await back.drain()).toEqual(["drained"]);
      expect(sent(back)).toEqual(["put todos v2: ok"]);
    });
  });

  it("reads back a name the person gave an item, and takes it from another copy only where this one holds none", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({
        ...add([0, 1])(list),
        items: add([0, 1])(list).items.map((each, at) => (at === 0 ? { ...each, name: "Mine" } : each)),
      }));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back) => {
      expect((await listOf(back.store)).items.map((each) => each.name)).toEqual(["Mine", undefined]);
    });
    // A storage that began its own list before its history was read back: the name comes across for the same starter.
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({
        ...list,
        seededAt: 5000,
        catalog: 1,
        items: [{ ...item(0), id: "t-qqqqqqqqqq", addedAt: 5000 }],
        order: ["t:t-qqqqqqqqqq"],
      }));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back) => {
      const list = await listOf(back.store);
      expect(list.items.find((each) => each.starter === "connect")?.name).toBe("Mine");
    });
  });

  it("brings every store's list together: an item once, a tick found in either kept, and what only one held added after", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      expect(await world.drain()).toEqual(["drained"]);
    });
    // A storage whose read-back never ran started a list of its own, later, under its own store's record.
    await inWorld(backend, async (world) => {
      await world.store.todos.update((list) => ({
        ...list,
        seededAt: 5000,
        catalog: 1,
        items: [
          { ...item(0), id: "t-qqqqqqqqqq", addedAt: 5000, state: "done", doneAt: 5500, by: "fact" },
          { ...item(2), id: "t-rrrrrrrrrr", addedAt: 5000 },
        ],
        order: ["t:t-qqqqqqqqqq", "t:t-rrrrrrrrrr"],
      }));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, todos: true });
      const list = await listOf(back.store);
      // One item for each starter, whichever list held it: the base is the list with the most items, the rest is added after it.
      expect(list.items.map((each) => each.starter).sort()).toEqual(["connect", "connect-calendar", "connect-email"]);
      // Which list is the base depends on how the backend lists them; the items only one held come across either way.
      expect(list.items.map((each) => each.id)).toEqual(expect.arrayContaining([item(1).id, "t-rrrrrrrrrr"]));
      // The tick the other list held for the same starter is not lost.
      expect(list.items.find((each) => each.starter === "connect")).toMatchObject({ state: "done", doneAt: 5500, by: "fact" });
      expect(list.order).toHaveLength(2);
    });
  });

  it("keeps a list made in this storage before its history was read back, and changes nothing when it already holds the backend's", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0, 1]));
      const before = world.storage.sql.exec("SELECT version, rev, sealed FROM todos").one();
      expect(await new History(world.store, world.keys, world.reach).restore(world.session)).toMatchObject({ ok: true, todos: false });
      expect(world.storage.sql.exec("SELECT version, rev, sealed FROM todos").one()).toEqual(before);
    });
  });

  it("reads a list back as unavailable when no record of it can be read: never as an empty list, so nothing is written over it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.todos.update(add([0]));
      expect(await world.drain()).toEqual(["drained"]);
    });
    const [id, record] = [...backend.records].find(([, held]) => held.kind === "todos") ?? [];
    if (id === undefined || record === undefined) {
      throw new Error("the backend holds no list");
    }
    backend.records.set(id, { ...record, envelope: new Uint8Array([1, 2, 3]) });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, todos: true });
      expect(await back.store.todos.get()).toEqual({ state: "unavailable", version: 1 });
      expect(await back.store.todos.update(add([1]))).toEqual({ outcome: "unavailable", version: 1 });
      expect(back.store.outbox.size()).toBe(0);
    });
  });
});
