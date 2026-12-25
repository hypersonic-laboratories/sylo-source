// The outbox never drops a change for storage (backend API spec, rule 39.6; Drive spec D5-1). A changeset refused `quota_exceeded` loses nothing: what fills the
// Drive is parked, out of the send queue, so it holds nothing behind it, and what is living (a chat message, a memory note) goes again at once.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { inWorld, type World } from "./files/test-files-world.ts";
import { type PostChangeset, sendOutbox } from "./outbox.ts";
import { OUTBOX_RETRY_MS, type RecordContext, type RecordCopies, SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

const person = new TestPerson();

async function storeOn(storage: DurableObjectStorage): Promise<SealedStore> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const bytes = (text: string) => decodeBase64url(text) ?? new Uint8Array();
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return new SealedStore(storage, keys);
}

interface Change {
  readonly op: string;
  readonly scope: string;
  readonly kind: string;
}

/** What a backend with no room does: a changeset that grows what fills the Drive is refused, and the rest is taken. */
function backend(room: { open: boolean; roomForOne?: boolean }) {
  const posts: Change[][] = [];
  const post: PostChangeset = async (body) => {
    const changes = (JSON.parse(new TextDecoder().decode(body)).changes ?? []) as Change[];
    posts.push(changes);
    const fills = changes.some((change) => change.kind === "app-kv" && change.op === "put");
    return fills && !room.open ? { ok: false, status: 403, code: "quota_exceeded" } : { ok: true, body: {} };
  };
  return { posts, post };
}

/** A saved item of an app waiting to be sent, as `sealed-app-kv.ts` queues it. */
function queueSavedItem(storage: DurableObjectStorage, record: string): void {
  storage.sql.exec(
    "INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('put', 'core', 'app-kv', ?, 1, ?)",
    record,
    new Uint8Array([1, 2, 3]),
  );
}

/** A wipe of an app's saved items: the delete of a record that was sent, which frees room and so is never what the plan's room refuses. */
function queueSavedItemDelete(storage: DurableObjectStorage, record: string): void {
  storage.sql.exec("INSERT INTO outbox (op, scope, kind, record, version, envelope) VALUES ('delete', 'core', 'app-kv', ?, 2, X'')", record);
}

describe("outbox.never-drops-for-room", () => {
  it("parks a put that fills the Drive and lets a delete beside it go at once, since a delete frees room", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = await storeOn(state.storage);
      const { posts, post } = backend({ open: false });
      queueSavedItem(state.storage, "k-new");
      queueSavedItemDelete(state.storage, "k-old");
      expect(await sendOutbox(store.outbox, post)).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => change.op))).toEqual([["put", "delete"], ["delete"]]);
      expect(store.outbox.size()).toBe(1);
      expect(store.outbox.parked()).toBe(1);
    });
  });

  it("parks what fills the Drive, sends the chat beside it at once and after it, and settles the parked change once room returns", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = await storeOn(state.storage);
      const events: string[] = [];
      const log = (event: string, _fields: Record<string, unknown> = {}) => void events.push(event);
      const world = { open: false };
      const { posts, post } = backend(world);

      await store.transcript.admit({ from: "person", text: "Before the item", clientMessageId: "c-1" }, 1000);
      queueSavedItem(state.storage, "k-1");
      await store.transcript.admit({ from: "person", text: "After the item", clientMessageId: "c-2" }, 2000);
      expect(store.outbox.size()).toBe(3);

      // One changeset of all three is refused for the saved item: the item is parked, the two messages go again and are taken.
      expect(await sendOutbox(store.outbox, post, log)).toBe("drained");
      expect(posts.map((changes) => changes.map((change) => change.kind))).toEqual([
        ["message", "app-kv", "message"],
        ["message", "message"],
      ]);
      expect(events).not.toContain("outbox.dropped");
      expect(events).toContain("outbox.parked");
      expect(store.outbox.size()).toBe(1);
      expect(store.outbox.parked()).toBe(1);
      expect(store.outbox.pending()).toBe(0);

      // A message sent while the item is parked is sent at once, and the parked item is not asked again: it holds nothing behind it.
      await store.transcript.admit({ from: "person", text: "While it is parked", clientMessageId: "c-3" }, 3000);
      expect(await sendOutbox(store.outbox, post, log)).toBe("drained");
      expect(posts.at(-1)?.map((change) => change.kind)).toEqual(["message"]);
      expect(posts).toHaveLength(3);

      // Offered again with no room: refused again, parked again, still not dropped.
      expect(store.outbox.unpark(0)).toBe(1);
      expect(await sendOutbox(store.outbox, post, log)).toBe("drained");
      expect(store.outbox.size()).toBe(1);
      expect(store.outbox.parked()).toBe(1);

      // Room returns (a delete frees it): offered again and settled.
      world.open = true;
      expect(store.outbox.unpark(0)).toBe(1);
      expect(await sendOutbox(store.outbox, post, log)).toBe("drained");
      expect(store.outbox.size()).toBe(0);
      expect(events).not.toContain("outbox.dropped");
    });
  });

  it("is offered again only after the wait it was given, so a backend that keeps refusing is asked no oftener", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = await storeOn(state.storage);
      const { post } = backend({ open: false });
      queueSavedItem(state.storage, "k-1");
      await sendOutbox(store.outbox, post);
      expect(store.outbox.parked()).toBe(1);
      expect(store.outbox.unpark(60_000, Date.now())).toBe(0);
      expect(store.outbox.unpark(60_000, Date.now() + 61_000)).toBe(1);
      expect(store.outbox.parkedSince()).toBeUndefined();
    });
  });

  it("never drops a chat message or a memory note the backend keeps refusing: it goes alone, then is parked, and goes on when the backend takes it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = await storeOn(state.storage);
      const events: string[] = [];
      const log = (event: string, _fields: Record<string, unknown> = {}) => void events.push(event);
      await store.transcript.admit({ from: "person", text: "One", clientMessageId: "c-1" }, 1000);
      await store.transcript.admit({ from: "person", text: "Two", clientMessageId: "c-2" }, 2000);
      // The records' sub-cap is reached, or the day's cap of log entries: nothing the backend is asked is taken.
      const refusing: PostChangeset = async () => ({ ok: false, status: 403, code: "quota_exceeded" });
      expect(await sendOutbox(store.outbox, refusing, log)).toBe("drained");
      expect(store.outbox.size()).toBe(2);
      expect(store.outbox.parked()).toBe(2);
      expect(events).not.toContain("outbox.dropped");
      // Room returns: both are sent.
      const { posts, post } = backend({ open: true });
      expect(store.outbox.unpark(0)).toBe(2);
      expect(await sendOutbox(store.outbox, post, log)).toBe("drained");
      expect(posts.flat().map((change) => change.kind)).toEqual(["message", "message"]);
      expect(store.outbox.size()).toBe(0);
    });
  });
});

// A desk's own record, of a kind no part of the store keeps: `RecordCopies` queues its changes, and the backend compares each one's version with the one it holds.
const Kind = "desk-record";
const at = (id: string, version: number): RecordContext => ({ use: "record", scope: "core", kind: Kind, id, version });

interface Sent {
  readonly op: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

/** A backend's records: each change follows its record's version, and a changeset's key answers for its first body alone. */
class Versions {
  readonly #kept = new Map<string, { version: number; words: string | undefined }>();
  readonly #answered = new Map<string, string>();

  take(body: Uint8Array): Awaited<ReturnType<PostChangeset>> {
    const text = new TextDecoder().decode(body);
    const { id: key, changes } = JSON.parse(text) as { readonly id: string; readonly changes: readonly Sent[] };
    const before = this.#answered.get(key);
    if (before !== undefined) {
      return before === text ? { ok: true, body: {} } : { ok: false, status: 409, code: "id_reused" };
    }
    const conflicts = changes.flatMap((change, index) => (this.#follows(change) ? [] : [{ index, version: this.#kept.get(change.id)?.version ?? 0 }]));
    if (conflicts.length > 0) {
      return { ok: false, status: 409, code: "version_conflict", conflicts };
    }
    for (const { id, version, envelope } of changes) {
      this.#kept.set(id, { version, words: envelope === undefined ? undefined : new TextDecoder().decode(decodeBase64url(envelope)) });
    }
    this.#answered.set(key, text);
    return { ok: true, body: {} };
  }

  #follows({ op, id, version }: Sent): boolean {
    const now = this.#kept.get(id);
    return version === (now?.version ?? 0) + 1 && (op === "put" || now?.words !== undefined);
  }

  /** Another hand moves on each record held that `isMoved` says. */
  move(isMoved: () => boolean): void {
    for (const now of this.#kept.values()) {
      now.version += now.words !== undefined && isMoved() ? 1 : 0;
    }
  }

  words(): Record<string, string> {
    return Object.fromEntries([...this.#kept].flatMap(([id, { words }]) => (words === undefined ? [] : [[id, words]])));
  }
}

/** A desk of three records in `world`, each put and taken away at `random`. */
class RandomDesk {
  readonly #kept = new Map<string, { version: number; words: string }>();
  readonly #copies: RecordCopies;
  readonly #random: (below: number) => number;
  #writes = 0;

  constructor(world: World, random: (below: number) => number) {
    this.#copies = world.store.copies;
    this.#random = random;
    this.#copies.remakes?.("core", Kind, (id, version) => {
      const kept = this.#kept.get(id);
      if (kept === undefined) {
        return undefined;
      }
      kept.version = version + 1;
      return { ctx: at(id, kept.version), envelope: new TextEncoder().encode(kept.words) };
    });
  }

  change(): void {
    const id = `r${this.#random(3)}`;
    const kept = this.#kept.get(id);
    if (kept !== undefined && this.#random(2) === 0) {
      this.#kept.delete(id);
      this.#copies.drop(at(id, kept.version));
      return;
    }
    this.#writes += 1;
    // One that comes back starts again at its first version.
    const next = { version: (kept?.version ?? 0) + 1, words: `${id} ${this.#writes}` };
    this.#kept.set(id, next);
    this.#copies.put(at(id, next.version), new TextEncoder().encode(next.words));
  }

  words(): Record<string, string> {
    return Object.fromEntries([...this.#kept].map(([id, { words }]) => [id, words]));
  }
}

/**
 * One run of thirty changes of a random desk, sent now and then to a backend that loses requests and answers, whose records another hand moves and whose answers come after
 * more changes: every change sent is its record's oldest here, and both sides end alike. Answers how often a delete refused before went with a put of its record behind it.
 */
async function anyOrder(world: World, run: number): Promise<number> {
  let seed = run;
  const random = (below: number): number => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return ((seed ^ (seed >>> 13)) >>> 0) % below;
  };
  const { outbox } = world.store;
  const desk = new RandomDesk(world, random);
  const versions = new Versions();
  let behind = 0;
  const take = (body: Uint8Array): Awaited<ReturnType<PostChangeset>> => {
    const { changes } = JSON.parse(new TextDecoder().decode(body)) as { readonly changes: readonly Sent[] };
    for (const { op, id, version } of changes) {
      const waiting = world.storage.sql.exec("SELECT op, version FROM outbox WHERE record = ? ORDER BY id", id).toArray();
      expect(waiting[0], `run ${run}`).toEqual({ op, version });
      behind += outbox.due("session") !== undefined && changes.length === 1 && op === "delete" && waiting.length > 1 ? 1 : 0;
    }
    return versions.take(body);
  };
  const post: PostChangeset = async (body) => {
    versions.move(() => random(2) === 0);
    const lost = random(5);
    const answer = lost === 0 ? undefined : take(body);
    if (random(3) === 0) {
      desk.change();
    }
    return lost < 2 || answer === undefined ? { ok: false, status: 0, code: "unreachable" } : answer;
  };
  let now = 0;
  const send = (by: PostChangeset) => sendOutbox(outbox, by, () => undefined, "session", now);
  for (let step = 0; step < 30; step += 1) {
    desk.change();
    if (random(2) === 0) {
      now += random(2) * 60_000;
      await send(post);
    }
  }
  for (let tries = 0; tries < 20 && outbox.size() > 0; tries += 1) {
    now += 120_000;
    await send(async (body) => take(body));
  }
  expect(outbox.size(), `run ${run}`).toBe(0);
  expect(versions.words(), `run ${run}`).toEqual(desk.words());
  return behind;
}

describe("a desk's record taken back or put again", () => {
  const put = (world: World, id: string, version: number): void => {
    const ctx = at(id, version);
    world.store.copies.put(ctx, world.keys.seal(ctx, new TextEncoder().encode(`${id} ${version}`)));
  };
  /** The version of each record the backend holds, those deleted left out. */
  const held = (world: World): Record<string, number> =>
    Object.fromEntries(
      world.backend
        .recordsOf(world.person)
        .filter((record) => record.kind === Kind && record.deleted !== true)
        .map((record) => [record.id, record.version]),
    );
  const reaching = async (world: World): Promise<PostChangeset> => {
    const intent = await world.host.anyIntent();
    if (intent === undefined) {
      throw new Error("no intent");
    }
    return (body) => world.reach.changeset(intent, body);
  };

  it.each(
    [true, false].flatMap((isKept) => [true, false].flatMap((isApplied) => [true, false].map((isAccompanied) => ({ isKept, isApplied, isAccompanied })))),
  )("leaves nothing at the backend after an unanswered changeset (kept before $isKept, applied $isApplied, beside another $isAccompanied)", async (each) => {
    await inWorld(async (world) => {
      const post = await reaching(world);
      const version = each.isKept ? 2 : 1;
      if (each.isKept) {
        put(world, "gone", 1);
        expect(await sendOutbox(world.store.outbox, post)).toBe("drained");
        expect(held(world)).toEqual({ gone: 1 });
      }
      put(world, "gone", version);
      if (each.isAccompanied) {
        put(world, "stays", 1);
      }
      // The answer is lost, whether or not the backend took it.
      const unanswered: PostChangeset = async (body) => {
        if (each.isApplied) {
          expect(await post(body)).toMatchObject({ ok: true });
        }
        return { ok: false, status: 0, code: "unavailable" };
      };
      expect(await sendOutbox(world.store.outbox, unanswered)).toBe("held");
      world.store.copies.drop(at("gone", version));
      expect(await sendOutbox(world.store.outbox, post)).toBe("drained");
      expect(held(world)).toEqual(each.isAccompanied ? { stays: 1 } : {});
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("is put again by its desk after the version the backend holds, and is dropped where no desk makes it again", async () => {
    await inWorld(async (world) => {
      const post = await reaching(world);
      put(world, "a", 3);
      expect(await sendOutbox(world.store.outbox, post)).toBe("drained");
      expect(held(world)).toEqual({});

      const asked: [string, number][] = [];
      world.store.copies.remakes?.("core", Kind, (id, version) => {
        asked.push([id, version]);
        const ctx = at(id, version + 1);
        return id === "unknown" ? undefined : { ctx, envelope: world.keys.seal(ctx, new Uint8Array([1])) };
      });
      put(world, "a", 3);
      put(world, "unknown", 3);
      put(world, "a", 4);
      expect(await sendOutbox(world.store.outbox, post)).toBe("drained");
      expect(asked).toEqual([
        ["a", 0],
        ["unknown", 0],
      ]);
      // The version that waited behind it is in the one made again.
      expect(held(world)).toEqual({ a: 1 });
      expect(world.store.outbox.size()).toBe(0);
    });
  });

  it("waits on its own, longer each time, when the one its desk made again is refused with another version at every try, and holds up nothing of its lane", async () => {
    await inWorld(async (world) => {
      const { outbox } = world.store;
      const post = await reaching(world);
      world.store.copies.remakes?.("core", Kind, (id, after) => {
        const ctx = at(id, after + 1);
        return { ctx, envelope: world.keys.seal(ctx, new Uint8Array([1])) };
      });
      const asked: string[][] = [];
      let version = 10;
      const moving: PostChangeset = async (body) => {
        const { changes } = JSON.parse(new TextDecoder().decode(body)) as { readonly changes: readonly { readonly id: string }[] };
        asked.push(changes.map(({ id }) => id));
        const index = changes.findIndex(({ id }) => id === "a");
        version += 5;
        return index < 0 ? post(body) : { ok: false, status: 409, code: "version_conflict", conflicts: [{ index, version }] };
      };
      const send = (time: number, by = moving) => sendOutbox(outbox, by, undefined, "session", time);
      put(world, "a", 1);
      expect(await send(0)).toBe("drained");
      expect(asked).toEqual([["a"], ["a"], ["a"]]);
      expect(outbox.due("session")).toBe(OUTBOX_RETRY_MS[0]);

      // Neither another record nor the backend's other answers wait for it, and it isn't asked before its time.
      put(world, "b", 1);
      expect(await send(1)).toBe("drained");
      expect(asked.splice(0)).toEqual([["a"], ["a"], ["a"], ["b"]]);
      expect(held(world)).toEqual({ b: 1 });

      let now = 0;
      for (const wait of [...OUTBOX_RETRY_MS, OUTBOX_RETRY_MS.at(-1) ?? 0]) {
        now += wait;
        expect(await send(now - 1)).toBe("drained");
        expect(asked).toEqual([]);
        expect(await send(now)).toBe("drained");
        expect(asked.splice(0)).toEqual([["a"]]);
      }
      expect(outbox.pending()).toBe(1);

      now = outbox.due("session") ?? 0;
      // The backend holds none of it, so the version made last conflicts once more, and the one after that is taken.
      expect(await send(now, post)).toBe("drained");
      expect(await send(outbox.due("session") ?? 0, post)).toBe("drained");
      expect(outbox.size()).toBe(0);
      expect(outbox.due("session")).toBeUndefined();
      expect(held(world)).toEqual({ a: 1, b: 1 });
    });
  });

  it("has no time to go again while it is parked for want of room, and has one once room is offered", async () => {
    await inWorld(async (world) => {
      const { outbox, copies } = world.store;
      const saved = (version: number) => ({ ...at("a", version), kind: "app-kv" });
      const seal = (version: number) => world.keys.seal(saved(version), new Uint8Array([1]));
      copies.remakes?.("core", "app-kv", (_id, after) => ({ ctx: saved(after + 1), envelope: seal(after + 1) }));
      copies.put(saved(1), seal(1));
      let newest = 10;
      const moving: PostChangeset = async () => {
        newest += 5;
        return { ok: false, status: 409, code: "version_conflict", conflicts: [{ index: 0, version: newest }] };
      };
      const full: PostChangeset = async () => ({ ok: false, status: 413, code: "quota_exceeded" });
      expect(await sendOutbox(outbox, moving, undefined, "session", 0)).toBe("drained");
      const due = outbox.due("session") ?? 0;
      expect(due).toBe(OUTBOX_RETRY_MS[0]);

      expect(await sendOutbox(outbox, full, undefined, "session", due)).toBe("drained");
      expect(outbox.parked()).toBe(1);
      expect(outbox.due("session")).toBeUndefined();

      expect(outbox.unpark(0)).toBe(1);
      expect(outbox.due("session")).toBe(due);
      expect(await sendOutbox(outbox, await reaching(world), undefined, "session", due)).toBe("drained");
    });
  });

  it("ends as its desk keeps it, each record's changes sent in the order they were made, whatever is lost, refused or changed meanwhile", async () => {
    await inWorld(async (world) => {
      let behind = 0;
      for (let run = 1; run <= 400; run += 1) {
        behind += await anyOrder(world, run);
      }
      // The runs did reach a delete refused again and again with a put of its record behind it.
      expect(behind).toBeGreaterThan(20);
    });
    // Five seconds on a free machine.
  }, 60_000);
});
