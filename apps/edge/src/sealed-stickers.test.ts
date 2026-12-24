// The person's sticker book in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real
// one does: what each change seals and sends, how big what it seals is, what the outbox does when the backend refuses, and what a book this
// edge can't read becomes. A sticker is never taken back, so no refusal may drop a change of the book, and no size may say how many it holds.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { RETIRED_STICKERS, STICKERS } from "@sylo/protocol/client/stickers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { type OutboxOutcome, sendOutbox } from "./outbox.ts";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { STICKERS_PAD_STEP, type StickerBook, type StickerRead, StickersRefused } from "./sticker-book.ts";
import { awardIn } from "./stickers.ts";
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
  readonly reach: SyloBackend;
  readonly session: LiveIntent;
  /** What the next changesets are answered, in order, in the backend's place: it never sees those. */
  readonly script: BackendAnswer<unknown>[];
  /** Every changeset posted, each as its changes (`put stickers v2`) with the code it was answered. */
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

/** The book the backend holds for the person, as one of their devices opens it: its record, version, plaintext's size and payload. */
function atBackend(backend: TestBackend): {
  readonly record: string;
  readonly version: number;
  readonly size: number;
  readonly payload: Record<string, unknown>;
} {
  const records = backend.recordsOf(person).filter((kept) => kept.kind === "stickers" && kept.deleted !== true);
  expect(records).toHaveLength(1);
  const [record] = records;
  if (record === undefined) {
    throw new Error("the backend holds no book");
  }
  const ctx = { use: "record", scope: "core", kind: "stickers", id: record.id, version: record.version } as const;
  const plaintext = person.open("core", ctx, record.envelope);
  return {
    record: record.id,
    version: record.version,
    size: new TextEncoder().encode(plaintext).length,
    payload: JSON.parse(plaintext) as Record<string, unknown>,
  };
}

/** Says the backend's record of the book is at another version than the store thinks, as when it moved on without it. */
function setHeld(backend: TestBackend, version: number): void {
  const found = [...backend.records].find(([, kept]) => kept.kind === "stickers");
  if (found === undefined) {
    throw new Error("the backend holds no book");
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

/**
 * A change that puts `ids` in the book as earned at `at` in the look of a hedgehog, as the store keeps any id: the retired ones a book earned
 * before the catalog was cut included, which the desk no longer awards (`awardIn` refuses them) and the store still holds as earned.
 */
const earn =
  (ids: readonly string[], at: number) =>
  (book: StickerBook): StickerBook | undefined => {
    const earned = new Map(book.earned);
    for (const id of ids) {
      if (!earned.has(id)) {
        earned.set(id, { at, seen: false, species: "hedgehog" });
      }
    }
    return earned.size === book.earned.size ? undefined : { ...book, earned };
  };

describe("the sticker book, sealed: each change", () => {
  it("seals the book in core under its record and version, and queues it for the backend, which then holds it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      expect(outboxRows(world.storage)).toEqual(["put stickers v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put stickers v1: ok"]);
      const held = atBackend(backend);
      expect(held.record).toMatch(/^[A-Za-z0-9_-]{22}-stickers$/);
      expect(held).toMatchObject({
        version: 1,
        payload: { v: 1, rev: 1, earned: { "hello-kept-words": { at: 1000, seen: false, species: "hedgehog" } }, introduced: false, days: [] },
      });
      await world.store.stickers.update(earn(["mem-noted"], 2000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2, earned: { "hello-kept-words": { at: 1000 }, "mem-noted": { at: 2000 } } } });
    });
  });

  it("keeps the retired stickers of a book as they were earned through sealing, sending and a later award, and takes none back", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const retired = ["beat-week", "sec-night-owl", "tog-pinned"];
      await world.store.stickers.update(earn(retired, 1000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(Object.keys(atBackend(backend).payload.earned as object)).toEqual(retired);
      // An active sticker earned after them, and the desk's own rule: a retired id it is asked for is not added.
      const added = await world.store.stickers.update(
        (book) => awardIn(book, ["beat-three", "mem-noted"], { at: 2000, look: { species: "fox" }, quiet: false })?.book,
      );
      expect(added).toMatchObject({ outcome: "done", changed: true });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend)).toMatchObject({
        version: 2,
        payload: {
          earned: {
            "beat-week": { at: 1000, seen: false, species: "hedgehog" },
            "sec-night-owl": { at: 1000 },
            "tog-pinned": { at: 1000 },
            "mem-noted": { at: 2000, seen: false, species: "fox" },
          },
        },
      });
      expect(Object.keys(atBackend(backend).payload.earned as object)).toEqual([...retired, "mem-noted"]);
      // A change that would take one back is refused, and nothing is written.
      await expect(
        world.store.stickers.update((book) => ({ ...book, earned: new Map([...book.earned].filter(([id]) => id !== "tog-pinned")) })),
      ).rejects.toBeInstanceOf(StickersRefused);
      expect(outboxRows(world.storage)).toEqual([]);
    });
  });

  it("pads what it seals to whole 4 KiB steps: a book of one sticker and one of every sticker ever shipped seal to the same size", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      const one = world.storage.sql.exec("SELECT length(sealed) AS size FROM stickers").one().size;
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).size).toBe(STICKERS_PAD_STEP);
      await world.store.stickers.update(
        earn(
          [...STICKERS, ...RETIRED_STICKERS].map((sticker) => sticker.id),
          2000,
        ),
      );
      expect(world.storage.sql.exec("SELECT length(sealed) AS size FROM stickers").one().size).toBe(one);
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).size).toBe(STICKERS_PAD_STEP);
      // A book past one step takes whole steps still: its size says only how many steps it fills.
      const newer = Array.from({ length: 120 }, (_, index) => [`zz-newer-${index}`, { at: 3000, seen: false, species: "hedgehog" }] as const);
      await world.store.stickers.update((book) => ({ ...book, earned: new Map([...book.earned, ...newer]) }));
      expect(await world.drain()).toEqual(["drained"]);
      const { size } = atBackend(backend);
      expect(size).toBeGreaterThan(STICKERS_PAD_STEP);
      expect(size % STICKERS_PAD_STEP).toBe(0);
    });
  });

  it("keeps no sticker in the clear: every table and key-value entry holds envelopes, ids and numbers", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(
        earn(
          STICKERS.map((sticker) => sticker.id),
          1000,
        ),
      );
      const clear = dump(world.storage);
      for (const word of [...STICKERS.map((sticker) => sticker.id), "earned", "species", "hedgehog", "sweptAt"]) {
        expect(clear).not.toContain(word);
      }
      expect(world.storage.sql.exec("SELECT version, rev FROM stickers").toArray()).toEqual([{ version: 1, rev: 1 }]);
    });
  });

  it("changes nothing without a key: a change is refused and what was kept stays, and nothing is read", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      world.keys.dropKeys();
      await expect(world.store.stickers.update(earn(["mem-noted"], 2000))).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.stickers.get()).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.storage.sql.exec("SELECT version, rev FROM stickers").toArray()).toEqual([{ version: 1, rev: 1 }]);
      expect(outboxRows(world.storage)).toEqual(["put stickers v1"]);
    });
  });

  it("lets a newer change take the place of one still waiting unsent, under its version: the backend is sent the book once", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      await world.store.stickers.update(earn(["mem-noted"], 2000));
      await world.store.stickers.update(earn(["day-done"], 3000));
      expect(outboxRows(world.storage)).toEqual(["put stickers v1"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put stickers v1: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 1, payload: { rev: 3, earned: { "hello-kept-words": {}, "mem-noted": {}, "day-done": {} } } });
    });
  });

  it("queues a change made while the one before is out and unanswered after it, under the next version", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      await world.store.stickers.update(earn(["mem-noted"], 2000));
      expect(outboxRows(world.storage)).toEqual(["put stickers v1 sent", "put stickers v2"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put stickers v1: unreachable", "put stickers v1: ok", "put stickers v2: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2 } });
    });
  });
});

describe("the sticker book, sealed: a refusal never drops it", () => {
  /** A world whose book holds one sticker, at the backend, with an empty outbox. */
  async function settled(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
      world.posted.length = 0;
      await use(world);
    });
  }

  it("seals the book again under the version after the backend's when its version conflicts, and the backend ends holding it", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      setHeld(backend, 5);
      await world.store.stickers.update(earn(["mem-noted"], 2000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put stickers v2: version_conflict", "put stickers v6: ok"]);
      expect(atBackend(backend)).toMatchObject({
        version: 6,
        size: STICKERS_PAD_STEP,
        payload: { rev: 2, earned: { "hello-kept-words": {}, "mem-noted": {} } },
      });
      // The next change follows the version the backend holds: taken at once.
      await world.store.stickers.update(earn(["day-done"], 3000));
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world, 2)).toEqual(["put stickers v7: ok"]);
    });
  });

  it.for(["wrong_epoch", "quota_exceeded", "not_in_intent", "invalid_request"])(
    "seals the book again under the version it had and sends it apart when the backend refuses it for good with %s",
    async (code) => {
      const backend = new TestBackend(person);
      await settled(backend, async (world) => {
        await world.store.stickers.update(earn(["mem-noted"], 2000));
        await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 2001);
        world.script.push({ ok: false, status: 400, code }, { ok: false, status: 400, code });
        expect(await world.send()).toBe("held");
        // The message's change is dropped, but for storage, where it is parked, out of the send queue, and for an epoch's turn, where it waits and is asked first; the book's is
        // set apart, never dropped.
        const isTurn = code === "wrong_epoch";
        expect(outboxRows(world.storage)).toEqual(
          code === "quota_exceeded" || isTurn ? ["put message v1", "put stickers v2 apart"] : ["put stickers v2 apart"],
        );
        expect(await world.drain()).toEqual(isTurn ? ["held", "drained"] : ["drained"]);
        const again = isTurn ? [`put message v1: ${code}`, "put message v1: ok"] : [`put stickers v2: ${code}`];
        expect(sent(world)).toEqual([`put stickers v2, put message v1: ${code}`, ...again, "put stickers v2: ok"]);
        expect(atBackend(backend)).toMatchObject({ version: 2, payload: { rev: 2, earned: { "hello-kept-words": {}, "mem-noted": {} } } });
      });
    },
  );

  it("holds up no other record when what is kept of the book can't be opened to be sealed again: its change waits apart, as it was", async () => {
    const backend = new TestBackend(person);
    await settled(backend, async (world) => {
      setHeld(backend, 5);
      await world.store.stickers.update(earn(["mem-noted"], 2000));
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 2001);
      world.storage.sql.exec("UPDATE stickers SET sealed = X'00'");
      expect(await world.store.stickers.get()).toEqual({ state: "unavailable", version: 2 });
      expect(await world.send()).toBe("held");
      expect(sent(world)).toEqual(["put stickers v2, put message v1: version_conflict", "put message v1: ok", "put stickers v2: version_conflict"]);
      expect(outboxRows(world.storage)).toEqual(["put stickers v2 apart"]);
    });
  });
});

describe("the sticker book, sealed: no id leaves it", () => {
  it("puts no sticker id in a log line or an error's words, however the backend answers and whatever can't be read", async () => {
    const lines: string[] = [];
    for (const method of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
    }
    const ids = STICKERS.map((sticker) => sticker.id);
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(ids.slice(0, 10), 1000));
      expect(await world.drain()).toEqual(["drained"]);
      // A conflict, then refusals for good, then a book that can't be opened to be sealed again.
      setHeld(backend, 5);
      await world.store.stickers.update(earn(ids.slice(10, 20), 2000));
      expect(await world.drain()).toEqual(["drained"]);
      await world.store.stickers.update(earn(ids.slice(20, 30), 3000));
      world.script.push({ ok: false, status: 400, code: "invalid_request" }, { ok: false, status: 400, code: "quota_exceeded" });
      await world.drain();
      setHeld(backend, 20);
      await world.store.stickers.update(earn(ids.slice(30), 4000));
      world.storage.sql.exec("UPDATE stickers SET sealed = X'00'");
      await world.send();
      expect(await world.store.stickers.get()).toMatchObject({ state: "unavailable" });
      const refused = await world.store.stickers.update(() => undefined).catch((error: unknown) => error);
      lines.push(String(refused));
    });
    // The read-back of a book that can't be read, and the error a refusal of a change throws.
    await readBack(backend, async (_back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, stickers: true });
    });
    await inWorld(new TestBackend(person), async (back) => {
      await back.store.stickers.update(earn(["hello-kept-words"], 5000));
      const refused = await back.store.stickers.update((book) => ({ ...book, earned: new Map() })).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(Error);
      lines.push(String(refused), (refused as Error).stack ?? "");
    });
    expect(lines.some((line) => line.includes("stickers.unread"))).toBe(true);
    for (const line of lines) {
      for (const id of ids) {
        expect(line).not.toContain(id);
      }
    }
  });
});

describe("the sticker book, sealed: what can't be read is never written over", () => {
  /** Writes `payload`'s JSON where the book is kept, sealed as the store seals, under the row's own record and version. */
  function plant(world: World, payload: unknown, pad = 0): void {
    const row = world.storage.sql.exec("SELECT record, version FROM stickers").one();
    const ctx = { use: "record", scope: "core", kind: "stickers", id: String(row.record), version: Number(row.version) } as const;
    const sealed = world.keys.seal(ctx, new TextEncoder().encode(JSON.stringify(payload) + " ".repeat(pad)));
    world.storage.sql.exec("UPDATE stickers SET sealed = ?", sealed.slice().buffer);
  }

  const book = { v: 1, rev: 1, earned: { "hello-kept-words": { at: 1000, seen: false } }, introduced: false, days: [] };
  const unreadable: readonly (readonly [string, unknown])[] = [
    ["a payload version it doesn't know", { ...book, v: 2 }],
    ["no payload version", { ...book, v: undefined }],
    ["another version than its row's", { ...book, rev: 4 }],
    ["stickers that aren't a map", { ...book, earned: ["hello-kept-words"] }],
    ["an id that isn't one", { ...book, earned: { "Hello named": { at: 1000, seen: false } } }],
    ["a sticker without its time", { ...book, earned: { "hello-kept-words": { seen: false } } }],
    ["a sticker whose look isn't one", { ...book, earned: { "hello-kept-words": { at: 1000, seen: false, species: "a fox\n" } } }],
    ["days out of order", { ...book, days: [20_000, 19_999] }],
    ["a zone that isn't one", { ...book, zone: "Europe/Lisbon now" }],
    ["no word of whether it was introduced", { ...book, introduced: undefined }],
    ["something that is no object", ["hello-kept-words"]],
  ];

  it.for(unreadable)("reads a book with %s as unavailable at its version, and neither awards into it nor writes over it", async ([, payload]) => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      plant(world, payload);
      const before = world.storage.sql.exec("SELECT sealed FROM stickers").one().sealed;
      expect(await world.store.stickers.get()).toEqual({ state: "unavailable", version: 1 });
      const apply = vi.fn(earn(["mem-noted"], 2000));
      expect(await world.store.stickers.update(apply)).toEqual({ outcome: "unavailable", version: 1 });
      expect(apply).not.toHaveBeenCalled();
      expect(world.storage.sql.exec("SELECT sealed FROM stickers").one().sealed).toEqual(before);
      expect(outboxRows(world.storage)).toEqual(["put stickers v1"]);
    });
  });

  it("reads a book a newer edge wrote, padded, and keeps its ids and members through a change of its own", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      const newer = {
        v: 1,
        rev: 1,
        earned: { "hello-kept-words": { at: 1000, seen: true, species: "hedgehog", glint: "gold" }, "zz-from-later": { at: 1500, seen: false, quiet: true } },
        introduced: true,
        zone: "Europe/Lisbon",
        days: [20_000, 20_001],
        sweptAt: 9,
        shelf: { order: ["zz-from-later"] },
      };
      plant(world, newer, 3000);
      expect(await world.store.stickers.update(earn(["mem-noted"], 2000))).toMatchObject({ outcome: "done", changed: true });
      expect(await world.drain()).toEqual(["drained"]);
      expect(atBackend(backend).payload).toEqual({
        ...newer,
        rev: 2,
        earned: { ...newer.earned, "mem-noted": { at: 2000, seen: false, species: "hedgehog" } },
      });
    });
  });
});

/** A storage that starts empty, as a lost one does, and reads its history back before `use`. */
async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

/** The book a store holds, as its stickers by id. */
async function bookOf(store: SealedStore): Promise<Record<string, unknown>> {
  const read = await store.stickers.get();
  expect(read.state).toBe("set");
  return read.state === "set" ? Object.fromEntries(read.book.earned) : {};
}

describe("the sticker book, sealed: a lost storage reads it back", () => {
  it("reads back the book from a history that holds nothing else, every sticker as it was earned, and the next change follows the backend's version", async () => {
    const backend = new TestBackend(person);
    let kept: StickerRead | undefined;
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words", "sec-night-owl"], 1000));
      await world.store.stickers.update((book) => ({
        ...book,
        earned: new Map([...book.earned].map(([id, sticker]) => [id, { ...sticker, seen: true }])),
        introduced: true,
        zone: "Europe/Lisbon",
        days: [20_000, 20_001],
      }));
      await world.store.stickers.update(earn(["beat-three"], 3000));
      expect(await world.drain()).toEqual(["drained"]);
      kept = await world.store.stickers.get();
    });
    await readBack(backend, async (back, outcome) => {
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
        autonomy: false,
        stickers: true,
        todos: false,
      });
      // The moments and their days, the dates, what was seen and the introduction: all as they were.
      expect(await back.store.stickers.get()).toEqual(kept);
      expect(back.store.outbox.size()).toBe(0);
      await back.store.stickers.update(earn(["mem-noted"], 4000));
      expect(await back.drain()).toEqual(["drained"]);
      // Three changes went to the backend as one, version 1; the book's own version is 3.
      expect(sent(back)).toEqual(["put stickers v2: ok"]);
      expect(atBackend(backend)).toMatchObject({ version: 2, size: STICKERS_PAD_STEP, payload: { rev: 4, introduced: true } });
    });
  });

  it("reads back the book with the conversation it was kept with", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.transcript.commit({ from: "sylo", text: "Hello", messageId: "m-1" }, 1000);
      await world.store.stickers.update(earn(["sec-early-bird"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, messages: 1, stickers: true });
      expect(await bookOf(back.store)).toEqual({ "sec-early-bird": { at: 1000, seen: false, species: "hedgehog" } });
    });
  });

  it("brings every store's book together: each sticker once, as the book that holds it earned it, in the order earned, sent as one book", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words", "sec-night-owl"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    // A storage whose read-back never ran started a book of its own, later, under its own store's record.
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["mem-noted"], 5000));
      await world.store.stickers.update(earn(["hello-kept-words"], 6000));
      await world.store.stickers.update((book) => ({ ...book, introduced: true }));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, stickers: true });
      const read = await back.store.stickers.get();
      expect(read.state === "set" ? [...read.book.earned.keys()] : []).toEqual(["hello-kept-words", "sec-night-owl", "mem-noted"]);
      expect(await bookOf(back.store)).toMatchObject({ "hello-kept-words": { at: 1000 }, "sec-night-owl": { at: 1000 }, "mem-noted": { at: 5000 } });
      expect(read).toMatchObject({ book: { introduced: true } });
      expect(await back.drain()).toEqual(["drained"]);
      expect(sent(back)).toHaveLength(1);
    });
  });

  it("keeps a book made in this storage before its history was read back, and adds to it what the backend held", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["sec-night-owl", "hello-kept-words"], 1000));
      await world.store.stickers.update((book) => ({ ...book, earned: new Map([...book.earned].map(([id, sticker]) => [id, { ...sticker, seen: true }])) }));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 5000));
      const outcome = await new History(world.store, world.keys, world.reach).restore(world.session);
      expect(outcome).toMatchObject({ ok: true, stickers: true });
      // Its own sticker stays as this book earned it (never rewritten), seen now as the backend's was; the rest comes back as it was.
      expect(await bookOf(world.store)).toEqual({
        "hello-kept-words": { at: 5000, seen: true, species: "hedgehog" },
        "sec-night-owl": { at: 1000, seen: true, species: "hedgehog" },
      });
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual(["put stickers v1: ok"]);
    });
  });

  it("changes nothing in a book of this storage that already holds all the backend's", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words", "mem-noted"], 5000));
      const before = world.storage.sql.exec("SELECT version, rev, sealed FROM stickers").one();
      expect(await new History(world.store, world.keys, world.reach).restore(world.session)).toMatchObject({ ok: true, stickers: false });
      expect(world.storage.sql.exec("SELECT version, rev, sealed FROM stickers").one()).toEqual(before);
    });
  });

  it("reads a book back as unavailable when no record of it can be read: never as an empty book, so nothing earned is written over", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    const [id, record] = [...backend.records].find(([, held]) => held.kind === "stickers") ?? [];
    if (id === undefined || record === undefined) {
      throw new Error("the backend holds no book");
    }
    backend.records.set(id, { ...record, envelope: new Uint8Array([1, 2, 3]) });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, stickers: true });
      expect(await back.store.stickers.get()).toEqual({ state: "unavailable", version: 1 });
      expect(await back.store.stickers.update(earn(["mem-noted"], 2000))).toEqual({ outcome: "unavailable", version: 1 });
      expect(back.store.outbox.size()).toBe(0);
    });
  });

  it("takes the books that read over one that doesn't, so a book that can't be read never stops every sticker after it", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["hello-kept-words"], 1000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    const [id, record] = [...backend.records].find(([, held]) => held.kind === "stickers") ?? [];
    if (id === undefined || record === undefined) {
      throw new Error("the backend holds no book");
    }
    backend.records.set(id, { ...record, envelope: new Uint8Array([1, 2, 3]) });
    await inWorld(backend, async (world) => {
      await world.store.stickers.update(earn(["mem-noted"], 5000));
      expect(await world.drain()).toEqual(["drained"]);
    });
    await readBack(backend, async (back, outcome) => {
      expect(outcome).toMatchObject({ ok: true, stickers: true });
      expect(await bookOf(back.store)).toEqual({ "mem-noted": { at: 5000, seen: false, species: "hedgehog" } });
    });
  });
});
