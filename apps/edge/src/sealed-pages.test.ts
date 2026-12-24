// The person's pages in the sealed store, in workerd, with a real crypto core and a backend that checks every changeset as the real one
// does: what a page's change seals and sends, what forgetting a note does to the pages that cite it, what the outbox does when the backend
// refuses, and what a lost storage reads back. After each, the backend holds the pages the store holds and no others, and no word of a
// forgotten note is anywhere.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { pagePayload } from "@sylo/loop/page-gate";
import { MAX_PAGE_PINS, type NoteSubject, type Page, PageRefused } from "@sylo/loop/store";
import { ARTICLE_MAX_BYTES } from "@sylo/mepedia/limits";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
import { History, type RestoreOutcome } from "./history.ts";
import { type OutboxOutcome, sendOutbox } from "./outbox.ts";
import { PAGE_ROOM, pageContext, SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { coreSigner } from "./service-key.ts";
import { syloStub } from "./sylo.ts";
import { type BackendAnswer, SyloBackend } from "./sylo-backend.ts";
import { type LiveIntent, SealedOpenFailed, SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "./test-backend.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const person = new TestPerson();
const ana: NoteSubject = { name: "Ana Lima", kind: "person" };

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
  readonly script: BackendAnswer<unknown>[];
  readonly posted: { readonly changes: readonly string[]; readonly code: string; readonly body: Uint8Array }[];
  send(): Promise<OutboxOutcome>;
  drain(): Promise<OutboxOutcome[]>;
}

/** A record's short name: `p` for a page, `n<id>` for a note, the kind for any other. */
function localOf(record: string, kind: string): string {
  if (kind === "page") {
    return "p";
  }
  return kind === "note" ? record.replace(/^.*-(n\d+)$/, "$1") : kind;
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
      const parsed = JSON.parse(new TextDecoder().decode(body)) as { changes: { op: string; kind: string; id: string; version: number }[] };
      posted.push({
        changes: parsed.changes.map(({ op, kind, id, version }) => `${op} ${localOf(id, kind)} v${version}`),
        code: answer.ok ? "ok" : answer.code,
        body,
      });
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

/** A world with a message, notes 1 and 2 about Ana, 3 about nobody, all at the backend. */
async function inSeededWorld(backend: TestBackend, use: (world: World) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => {
    await world.store.transcript.admit({ from: "person", text: "Hello", clientMessageId: "c-1" }, 500);
    await world.store.notes.add("Ana designs lamps", 1000, { outside: false, about: [ana] });
    await world.store.notes.add("Ana moved to Porto", 1100, { outside: false, about: [ana] });
    await world.store.notes.add("I like walks", 1200, { outside: false });
    expect(await world.drain()).toEqual(["drained"]);
    world.posted.length = 0;
    await use(world);
  });
}

function sent(world: World, from = 0): string[][] {
  return world.posted.slice(from).map(({ changes }) => [...changes]);
}

function keyOf(body: Uint8Array | undefined): string {
  return (JSON.parse(new TextDecoder().decode(body)) as { id: string }).id;
}

function payloadOf(kind: "page" | "note", record: string, version: number, envelope: Uint8Array): Record<string, unknown> {
  return JSON.parse(person.open("core", { use: "record", scope: "core", kind, id: record, version }, envelope)) as Record<string, unknown>;
}

/** What the backend holds of the person's pages: each record's newest version, as a device reads it. */
function pagesAtBackend(backend: TestBackend): string[] {
  return backend
    .recordsOf(person)
    .filter((record) => record.kind === "page")
    .map((record) => {
      if (record.deleted === true) {
        return `v${record.version} deleted`;
      }
      const payload = payloadOf("page", record.id, record.version, record.envelope);
      return typeof payload.article === "string" ? `v${record.version} ${payload.article}` : `v${record.version} remains`;
    })
    .sort();
}

/** Everything of a page or a note the backend holds that a device could open, as text a word could be found in. */
function wordsAtBackend(backend: TestBackend): string {
  return backend
    .recordsOf(person)
    .filter((record) => (record.kind === "page" || record.kind === "note") && record.deleted !== true)
    .map((record) => JSON.stringify(payloadOf(record.kind as "page" | "note", record.id, record.version, record.envelope)))
    .join("\n");
}

/**
 * The shape of every canary word these tests write (`cp-lamp-71e2`). A search for the bare "cp-" would also find it in sealed bytes, which are random and
 * read as text: three bytes in a few thousand, now and then. A canary's whole shape is not found there by chance.
 */
const CANARY = /cp-[a-z]+-[0-9a-f]{2}/u;

/** Everything of a page or a note posted from `from` on that a device could open. */
function wordsPosted(world: World, from = 0): string {
  return world.posted
    .slice(from)
    .flatMap(({ body }) => {
      const { changes } = JSON.parse(new TextDecoder().decode(body)) as { changes: { kind: string; id: string; version: number; envelope?: string }[] };
      return changes
        .filter((change) => (change.kind === "page" || change.kind === "note") && change.envelope !== undefined)
        .map((change) => JSON.stringify(payloadOf(change.kind as "page" | "note", change.id, change.version, bytes(change.envelope ?? ""))));
    })
    .join("\n");
}

/**
 * Everything of a page or a note this storage holds, opened (rows, the outbox's puts, the changeset kept for its answer), and everything
 * every table and key-value entry holds in the clear.
 */
function wordsInStorage(storage: DurableObjectStorage): string {
  const found: string[] = [];
  for (const row of storage.sql.exec("SELECT record, version, sealed FROM pages")) {
    found.push(JSON.stringify(payloadOf("page", String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT record, version, sealed FROM notes")) {
    found.push(JSON.stringify(payloadOf("note", String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT kind, record, version, envelope FROM outbox WHERE op = 'put' AND kind IN ('page', 'note')")) {
    found.push(JSON.stringify(payloadOf(row.kind as "page" | "note", String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer))));
  }
  for (const row of storage.sql.exec("SELECT body FROM outbox_batches")) {
    const body = JSON.parse(new TextDecoder().decode(row.body as ArrayBuffer)) as {
      changes?: { kind: string; id: string; version: number; envelope?: string }[];
    };
    for (const change of body.changes ?? []) {
      if ((change.kind === "page" || change.kind === "note") && change.envelope !== undefined) {
        found.push(JSON.stringify(payloadOf(change.kind as "page" | "note", change.id, change.version, bytes(change.envelope))));
      }
    }
  }
  return `${found.join("\n")}\n${dump(storage)}`;
}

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

function outboxRows(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT op, kind, record, version, apart, batch FROM outbox ORDER BY id")
    .toArray()
    .map(
      (row) =>
        `${row.op} ${localOf(String(row.record), String(row.kind))} v${row.version}${row.apart === 1 ? " apart" : ""}${row.batch === null ? "" : " sent"}`,
    );
}

async function written(write: Promise<unknown>): Promise<Page> {
  const answer = (await write) as { readonly outcome: string; readonly page?: Page };
  expect(answer.outcome).toBe("done");
  return answer.page as Page;
}

/** The store's pages and the backend's are the same articles at the same versions: nothing more is held there, and nothing less. */
async function expectSame(world: World, backend: TestBackend): Promise<void> {
  const kept = await world.store.pages.list({ limit: 100 });
  const held = pagesAtBackend(backend).filter((record) => !(record.endsWith(" deleted") || record.endsWith(" remains")));
  expect(held.map((record) => record.replace(/^v\d+ /, "")).sort()).toEqual(kept.map((page) => page.article).sort());
}

async function readBack(backend: TestBackend, use: (world: World, outcome: RestoreOutcome) => Promise<void>): Promise<void> {
  await inWorld(backend, async (world) => use(world, await new History(world.store, world.keys, world.reach).restore(world.session)));
}

/** A storage lost now reads back exactly the pages the store keeps, and the next change of each follows the backend's without a conflict. */
async function expectReadsBack(backend: TestBackend, store: SealedStore): Promise<void> {
  expect(store.outbox.size()).toBe(0);
  const kept = await store.pages.list({ limit: 100 });
  await readBack(backend, async (back, outcome) => {
    expect(outcome).toMatchObject({ ok: true, pages: kept.length });
    expect(await back.store.pages.list({ limit: 100 })).toEqual(kept);
    for (const page of kept) {
      await written(
        back.store.pages.write(
          { id: page.id },
          `${page.article}\n\nAfter the storage was lost.`,
          page.version,
          { outside: false, by: "you" },
          9_000_000_000_000,
        ),
      );
    }
    expect(await back.drain()).toEqual(["drained"]);
    expect(back.posted.map(({ code }) => code)).toEqual(back.posted.map(() => "ok"));
  });
}

describe("the sealed pages: what a change seals and sends", () => {
  it("seals a page as a core record under a random id: address, title, article and pins sealed; its id, time and versions in the clear", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async ({ storage, store }) => {
      const article = "Ana designs lamps cp-lamp-71e2.[^n1]";
      const page = await written(store.pages.write({ subject: ana }, article, 0, { outside: false, by: "you" }, 2000));
      const storeId = String(storage.kv.get("storeId"));
      const [put] = store.outbox.next(100, 4_194_304);
      expect(put).toMatchObject({ op: "put", scope: "core", kind: "page", record: `${storeId}-p${page.id}`, version: 1 });
      expect(payloadOf("page", `${storeId}-p${page.id}`, 1, put?.envelope ?? new Uint8Array())).toEqual({
        v: 1,
        store: storeId,
        id: page.id,
        address: "person/ana-lima",
        title: "Ana Lima",
        article,
        by: "you",
        at: 2000,
        pins: ["lead"],
        conflicts: 0,
        rev: 1,
      });
      expect(storage.sql.exec("SELECT id, at, record, version, rev FROM pages").toArray()).toEqual([
        { id: page.id, at: 2000, record: `${storeId}-p${page.id}`, version: 1, rev: 1 },
      ]);
      const clear = dump(storage);
      for (const canary of ["cp-lamp-71e2", "ana-lima", "Ana Lima", "lead"]) {
        expect(clear).not.toContain(canary);
      }
    });
  });

  it("seals a change as the record's next version; one made before the last was sent takes its place, and the replaced words never leave", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const page = await written(store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      await store.pages.write({ id: page.id }, "Ana designs cp-gone-3a1f lamps.[^n1]", 1, { outside: false, by: "sylo" }, 3000);
      await store.pages.write({ id: page.id }, "Ana designs chairs.[^n1]", 2, { outside: false, by: "sylo" }, 4000);
      expect(outboxRows(storage)).toEqual(["put p v2"]);
      expect(wordsInStorage(storage)).not.toContain("cp-gone-3a1f");
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put p v1"], ["put p v2"]]);
      expect(wordsPosted(world)).not.toContain("cp-gone-3a1f");
      expect(pagesAtBackend(backend)).toEqual(["v2 Ana designs chairs.[^n1]"]);
      expect(wordsAtBackend(backend)).toContain('"rev":3');
      await expectReadsBack(backend, store);
    });
  });

  it("deletes a removed page's record, with its words gone from the storage at once; one never sent sends nothing", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const kept = await written(store.pages.write({ subject: ana }, "Ana cp-del-90b2.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      expect(await store.pages.remove(kept.id, 1, { outside: false, by: "sylo" }, 3000)).toEqual({ outcome: "done", id: kept.id, version: 2 });
      expect(outboxRows(storage)).toEqual(["delete p v2"]);
      expect(wordsInStorage(storage)).not.toContain("cp-del-90b2");
      await world.drain();
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted"]);
      const never = await written(store.pages.write({ subject: ana }, "Ana again.[^n1]", 0, { outside: false, by: "sylo" }, 4000));
      await store.pages.remove(never.id, 1, { outside: false, by: "sylo" }, 5000);
      expect(outboxRows(storage)).toEqual([]);
      world.posted.length = 0;
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted).toEqual([]);
      await expectSame(world, backend);
    });
  });

  it("counts each page's put with the room the largest page needs, so a changeset carries ten at most", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store } = world;
      for (let index = 1; index <= 11; index++) {
        await store.notes.add(`Friend ${index} sings`, 1000 + index, { outside: false, about: [{ name: `Friend ${index}`, kind: "person" }] });
      }
      await world.drain();
      for (let index = 1; index <= 11; index++) {
        await written(
          store.pages.write(
            { subject: { name: `Friend ${index}`, kind: "person" } },
            `Friend ${index} sings.[^n${index}]`,
            0,
            { outside: false, by: "sylo" },
            2000 + index,
          ),
        );
      }
      expect(store.outbox.next(100, 4_194_304)).toHaveLength(10);
      world.posted.length = 0;
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted.map(({ changes }) => changes.length)).toEqual([10, 1]);
    });
  });

  it("seals the largest page a store keeps into less than the room a changeset leaves a page's put", async () => {
    await inWorld(new TestBackend(person), async ({ keys, storage }) => {
      const wide = "\u{1F600}";
      const article = `${'"'.repeat(ARTICLE_MAX_BYTES - 8)} [^n1]`;
      const pins = Array.from({ length: MAX_PAGE_PINS }, (_, index) => `section:${String(index).padStart(3, "0")}${wide.repeat(148)}`);
      const page: Page = {
        id: "A".repeat(22),
        address: `person/${"a".repeat(80)}`,
        title: wide.repeat(48),
        article,
        version: 2 ** 40,
        by: "import",
        at: 2 ** 50,
        pins,
        conflicts: 2 ** 50,
      };
      const storeId = String(storage.kv.get("storeId"));
      const ctx = pageContext(`${storeId}-p${page.id}`, 2 ** 40);
      const sealed = keys.seal(ctx, new TextEncoder().encode(JSON.stringify(pagePayload(storeId, page))));
      expect(sealed.length).toBeGreaterThan(380_000);
      expect(sealed.length).toBeLessThan(PAGE_ROOM);
    });
  });
});

describe("the sealed pages: finding a subject's page", () => {
  it("opens, after the first, only the page a write by subject goes to and those changed since, and still finds a free address", async () => {
    await inWorld(new TestBackend(person), async ({ store, keys }) => {
      for (let index = 1; index <= 8; index++) {
        await store.notes.add(`Friend ${index} sings`, 1000 + index, { outside: false, about: [{ name: `Friend ${index}`, kind: "person" }] });
        await written(
          store.pages.write(
            { subject: { name: `Friend ${index}`, kind: "person" } },
            `Friend ${index} sings.[^n${index}]`,
            0,
            { outside: false, by: "sylo" },
            2000,
          ),
        );
      }
      const open = keys.open.bind(keys);
      let opened = 0;
      vi.spyOn(keys, "open").mockImplementation((ctx, envelope) => {
        opened += "kind" in ctx && ctx.kind === "page" ? 1 : 0;
        return open(ctx, envelope);
      });
      // A write to Friend 3's page by subject opens that page alone, where it opened all eight.
      await written(store.pages.write({ subject: { name: "Friend 3", kind: "person" } }, "Friend 3 sings well.[^n3]", 1, { outside: false, by: "sylo" }, 3000));
      expect(opened).toBeLessThanOrEqual(2);
      // Friend 3's page changed: it is read again; a new page by subject opens nothing else, at a free address.
      opened = 0;
      await store.notes.add("Friend 9 sings", 3100, { outside: false, about: [{ name: "Friend 9", kind: "person" }] });
      const made = await written(
        store.pages.write({ subject: { name: "Friend 9", kind: "person" } }, "Friend 9 sings.[^n9]", 0, { outside: false, by: "sylo" }, 3200),
      );
      expect(opened).toBeLessThanOrEqual(1);
      expect(made.address).toBe("person/friend-9");
      opened = 0;
      expect(await store.pages.get({ address: "person/friend-9" })).toMatchObject({ id: made.id });
      expect(opened).toBeLessThanOrEqual(2);
      // A page removed is no longer found by its subject.
      await store.pages.remove(made.id, made.version, { outside: false, by: "you" }, 3300);
      expect(await store.pages.get({ address: "person/friend-9" })).toBeUndefined();
    });
  });
});

describe("the sealed pages: forgetting a note", () => {
  it("cuts what cites a removed note from the page in the same step: the backend gets the note's delete and the cut page, and the words are nowhere", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const page = await written(
        store.pages.write(
          { subject: ana },
          "[fact based_in]: <Porto [^n2]>\n\nAna designs lamps.[^n1] She moved to Porto cp-porto-5d3e.[^n2]",
          0,
          { outside: false, by: "sylo" },
          2000,
        ),
      );
      await world.drain();
      world.posted.length = 0;
      await store.notes.remove({ ids: [2] }, 3000);
      expect(outboxRows(storage)).toEqual(["delete n2 v2", "put p v2"]);
      expect(await store.pages.get({ id: page.id })).toMatchObject({ article: "Ana designs lamps.[^n1]", version: 2 });
      expect(wordsInStorage(storage)).not.toContain("cp-porto-5d3e");
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["delete n2 v2", "put p v2"]]);
      expect(wordsPosted(world)).not.toContain("cp-porto-5d3e");
      expect(wordsAtBackend(backend)).not.toContain("cp-porto-5d3e");
      expect(pagesAtBackend(backend)).toEqual(["v2 Ana designs lamps.[^n1]"]);
      await expectReadsBack(backend, store);
    });
  });

  it("deletes a page left with nothing at the backend, for a note removed for good too", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      await written(store.pages.write({ subject: ana }, "Ana moved to Porto cp-porto-8c11.[^n2]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      await store.notes.remove({ through: 2 }, 3000);
      expect(await store.pages.count()).toBe(0);
      expect(wordsInStorage(storage)).not.toContain("cp-porto-8c11");
      await world.drain();
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted"]);
      expect(wordsAtBackend(backend)).not.toContain("cp-porto-8c11");
      await expectReadsBack(backend, store);
    });
  });

  it("cuts what a note's old words gave a page when its words are corrected, queued before the note: the old words are nowhere", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const page = await written(
        store.pages.write({ subject: ana }, "Ana designs lamps.[^n1] She moved to Porto cp-porto-71aa.[^n2]", 0, { outside: false, by: "sylo" }, 2000),
      );
      await world.drain();
      world.posted.length = 0;
      expect(await store.notes.edit(2, 1, { text: "Ana moved to Braga" }, 3000, "you")).toMatchObject({ outcome: "done" });
      expect(outboxRows(storage)).toEqual(["put p v2", "put n2 v2"]);
      expect(await store.pages.get({ id: page.id })).toMatchObject({ article: "Ana designs lamps.[^n1]", version: 2, at: 3000 });
      expect(wordsInStorage(storage)).not.toContain("cp-porto-71aa");
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["put p v2", "put n2 v2"]]);
      expect(wordsPosted(world)).not.toContain("cp-porto-71aa");
      expect(wordsAtBackend(backend)).not.toContain("cp-porto-71aa");
      await expectReadsBack(backend, store);
    });
  });

  it("opens, after the first forgetting, only the pages that cite a note forgotten or that changed since, and never misses one", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const { store, keys } = world;
      for (let index = 1; index <= 8; index++) {
        await store.notes.add(`Friend ${index} sings`, 1000 + index, { outside: false, about: [{ name: `Friend ${index}`, kind: "person" }] });
        await store.notes.add(`Friend ${index} runs`, 1100 + index, { outside: false, about: [{ name: `Friend ${index}`, kind: "person" }] });
      }
      const pages: Page[] = [];
      for (let index = 1; index <= 8; index++) {
        const [sings, runs] = [index * 2 - 1, index * 2];
        pages.push(
          await written(
            store.pages.write(
              { subject: { name: `Friend ${index}`, kind: "person" } },
              `Friend ${index} sings.[^n${sings}]\n\nThey run.[^n${runs}]`,
              0,
              { outside: false, by: "sylo" },
              2000,
            ),
          ),
        );
      }
      const open = keys.open.bind(keys);
      let opened = 0;
      vi.spyOn(keys, "open").mockImplementation((ctx, envelope) => {
        opened += "kind" in ctx && ctx.kind === "page" ? 1 : 0;
        return open(ctx, envelope);
      });
      await store.notes.remove({ ids: [1] }, 3000);
      expect(opened).toBeLessThanOrEqual(9);
      opened = 0;
      await store.notes.remove({ ids: [3] }, 3100);
      // The page citing note 3, and the page note 1's removal changed: each opened once to be read, once more to be cut.
      expect(opened).toBeLessThanOrEqual(3);
      expect(await store.pages.get({ id: pages[1]?.id ?? "" })).toMatchObject({ article: "They run.[^n4]" });
      // A page changed since, citing a note it didn't before, is read again and cut.
      const third = pages[2] as Page;
      await store.notes.add("Friend 3 swims", 3150, { outside: false, about: [{ name: "Friend 3", kind: "person" }] });
      await written(store.pages.write({ id: third.id }, `Friend 3 sings.[^n5]\n\nThey run.[^n6]\n\nThey swim.[^n17]`, 1, { outside: false, by: "you" }, 3200));
      opened = 0;
      await store.notes.remove({ ids: [17] }, 3300);
      expect(opened).toBeLessThanOrEqual(3);
      expect(await store.pages.get({ id: third.id })).toMatchObject({ article: "Friend 3 sings.[^n5]\n\nThey run.[^n6]" });
      opened = 0;
      await store.notes.remove({ ids: [16] }, 3400);
      expect(opened).toBeLessThanOrEqual(2);
      expect(await store.pages.get({ id: pages[7]?.id ?? "" })).toMatchObject({ article: "Friend 8 sings.[^n15]" });
    });
  });

  it("reads a page again whose envelope was sealed anew under the same versions, as a change rolled back and made again is, loose citations and all", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage, keys } = world;
      const page = await written(store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      // The first forgetting reads every page and remembers what each cites.
      await store.notes.remove({ ids: [3] }, 2500);
      const row = storage.sql.exec("SELECT record, version, rev FROM pages WHERE id = ?", page.id).one();
      const ctx = pageContext(String(row.record), Number(row.version));
      const again: Page = { ...page, version: Number(row.rev), article: "Ana designs lamps.[^n1]\n\nShe moved cp-loose-5e.[^N2]" };
      const sealed = keys.seal(ctx, new TextEncoder().encode(JSON.stringify(pagePayload(String(storage.kv.get("storeId")), again))));
      storage.sql.exec("UPDATE pages SET sealed = ? WHERE id = ?", sealed, page.id);
      await store.notes.remove({ ids: [2] }, 3000);
      expect(await store.pages.get({ id: page.id })).toMatchObject({ article: "Ana designs lamps.[^n1]" });
      expect(wordsInStorage(storage)).not.toContain("cp-loose-5e");
    });
  });

  it("forgets a note all the same when a page can't be opened, or doesn't read as a page: that page goes whole, and no word of it is left", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const logged: string[] = [];
      vi.spyOn(console, "log").mockImplementation((line: unknown) => {
        logged.push(String(line));
      });
      const broken = await written(store.pages.write({ subject: ana }, "Ana moved to Porto cp-porto-2e77.[^n2]", 0, { outside: false, by: "sylo" }, 2000));
      await store.notes.add("Tom sings", 2100, { outside: false, about: [{ name: "Tom", kind: "person" }] });
      const unread = await written(
        store.pages.write({ subject: { name: "Tom", kind: "person" } }, "Tom sings cp-tom-61d0.[^n4]", 0, { outside: false, by: "you" }, 2200),
      );
      await world.drain();
      world.posted.length = 0;
      storage.sql.exec("UPDATE pages SET sealed = X'00' WHERE id = ?", broken.id);
      // Its envelope opens, but what it holds names another revision than the row's: no store would keep it.
      storage.sql.exec("UPDATE pages SET rev = 7 WHERE id = ?", unread.id);
      // Removing a note none of them cites takes both all the same: either may hold any note's words.
      expect(await store.notes.remove({ ids: [3] }, 3000)).toHaveLength(1);
      expect(await store.pages.count()).toBe(0);
      expect(outboxRows(storage).sort()).toEqual(["delete n3 v2", "delete p v2", "delete p v2"]);
      expect(dump(storage)).not.toMatch(CANARY);
      expect(await world.drain()).toEqual(["drained"]);
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted", "v2 deleted"]);
      expect(wordsAtBackend(backend)).not.toMatch(CANARY);
      expect(logged.join("\n")).not.toMatch(CANARY);
    });
  });

  it("refuses a note's removal or correction, changing nothing, while a page needs a key the session didn't release", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage, keys } = world;
      await written(store.pages.write({ subject: ana }, "Ana moved to Porto.[^n2]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      const open = keys.open.bind(keys);
      let refusal: Error = new SealedStoreLocked();
      vi.spyOn(keys, "open").mockImplementation((ctx, envelope) => {
        if ("kind" in ctx && ctx.kind === "page") {
          throw refusal;
        }
        return open(ctx, envelope);
      });
      await expect(store.notes.remove({ ids: [3] }, 3000)).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(store.notes.edit(2, 1, { text: "Ana moved to Braga" }, 3000, "you")).rejects.toBeInstanceOf(SealedStoreLocked);
      // Sealed under an epoch whose key this session didn't release: a later one may.
      refusal = new SealedOpenFailed("wrong_recipient");
      await expect(store.notes.remove({ ids: [3] }, 3000)).rejects.toBeInstanceOf(SealedOpenFailed);
      expect((await store.notes.list({ limit: 10 })).map((note) => [note.id, note.version])).toEqual([
        [3, 1],
        [2, 1],
        [1, 1],
      ]);
      expect(store.outbox.size()).toBe(0);
      expect(storage.sql.exec("SELECT rev FROM pages").toArray()).toEqual([{ rev: 1 }]);
    });
  });

  it("asks for keys before a page is written, removed or cut, and nothing moves without them", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, keys, storage } = world;
      const page = await written(store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      keys.dropKeys();
      for (const attempt of [
        () => store.pages.write({ id: page.id }, "Ana draws.[^n1]", 1, { outside: false, by: "sylo" }, 3000),
        () => store.pages.write({ subject: ana }, "Ana draws.[^n1]", 1, { outside: false, by: "sylo" }, 3000),
        () => store.pages.remove(page.id, 1, { outside: false, by: "you" }, 3000),
        () => store.notes.remove({ through: 3 }, 3000),
      ]) {
        await expect(attempt()).rejects.toBeInstanceOf(SealedStoreLocked);
      }
      expect(store.outbox.size()).toBe(0);
      expect(storage.sql.exec("SELECT rev FROM pages").toArray()).toEqual([{ rev: 1 }]);
    });
  });
});

describe("the sealed pages: a changeset already made that carries a page", () => {
  /** A page whose first changeset the backend couldn't be reached for, so it waits with its body; `applied`: the backend took it all the same. */
  async function withHeldPage(backend: TestBackend, applied: boolean, use: (world: World, page: Page) => Promise<void>): Promise<void> {
    await inSeededWorld(backend, async (world) => {
      const page = await written(world.store.pages.write({ subject: ana }, "Ana designs cp-made-4f0a lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.store.transcript.admit({ from: "person", text: "In the same changeset", clientMessageId: "c-made" }, 2100);
      world.script.push({ ok: false, status: 0, code: "unreachable" });
      expect(await world.send()).toBe("held");
      if (applied) {
        expect(await world.reach.changeset(world.session, world.posted[0]?.body ?? new Uint8Array())).toMatchObject({ ok: true });
      }
      await use(world, page);
      expect(backend.recordsOf(person).filter((record) => record.kind === "message")).toHaveLength(2);
      await expectSame(world, backend);
      await expectReadsBack(backend, world.store);
    });
  }

  it("puts the page as it is now in its put's place: the words before leave the storage at once and are never posted again", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, false, async (world, page) => {
      const { store, storage } = world;
      await store.pages.write({ id: page.id }, "Ana designs chairs.[^n1]", 1, { outside: false, by: "sylo" }, 3000);
      expect(outboxRows(storage)).toEqual(["put p v1 sent", "put message v1 sent"]);
      expect(wordsInStorage(storage)).not.toContain("cp-made-4f0a");
      expect(await world.drain()).toEqual(["drained"]);
      expect(keyOf(world.posted[1]?.body)).toBe(keyOf(world.posted[0]?.body));
      expect(wordsPosted(world, 1)).not.toContain("cp-made-4f0a");
      expect(pagesAtBackend(backend)).toEqual(["v1 Ana designs chairs.[^n1]"]);
    });
  });

  it("puts what is left of a removed page there, no word, and its delete follows", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, false, async (world, page) => {
      const { store, storage } = world;
      await store.pages.remove(page.id, 1, { outside: false, by: "sylo" }, 3000);
      expect(outboxRows(storage)).toEqual(["put p v1 sent", "put message v1 sent", "delete p v2"]);
      expect(wordsInStorage(storage)).not.toContain("cp-made-4f0a");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain("cp-made-4f0a");
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted"]);
    });
  });

  it("cuts a forgotten note's words in that place too", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, false, async (world) => {
      const { store, storage } = world;
      await store.notes.remove({ ids: [1] }, 3000);
      expect(wordsInStorage(storage)).not.toContain("cp-made-4f0a");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain("cp-made-4f0a");
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted"]);
    });
  });

  it("cuts a corrected note's old words in that place too", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, false, async (world) => {
      const { store, storage } = world;
      await store.notes.edit(1, 1, { text: "Ana designs chairs" }, 3000, "you");
      expect(wordsInStorage(storage)).not.toContain("cp-made-4f0a");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsPosted(world, 1)).not.toContain("cp-made-4f0a");
      expect(pagesAtBackend(backend)).toEqual(["v2 deleted"]);
    });
  });

  it("takes a refused body made again to have written the put before, so the page goes apart under its put's version, not one before", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, true, async (world, page) => {
      const { store } = world;
      await store.pages.write({ id: page.id }, "Ana designs chairs.[^n1]", 1, { outside: false, by: "sylo" }, 3000);
      world.script.push({ ok: false, status: 400, code: "invalid_request" });
      expect(await world.drain()).toEqual(["drained"]);
      // The body before was applied (v1 holds the words before), so the page is written after it at once, with no conflict between.
      expect(world.posted.map(({ code }) => code)).toEqual(["unreachable", "invalid_request", "ok"]);
      expect(sent(world, 2)).toEqual([["put p v2"]]);
      expect(pagesAtBackend(backend)).toEqual(["v2 Ana designs chairs.[^n1]"]);
      expect(wordsAtBackend(backend)).not.toContain("cp-made-4f0a");
    });
  });

  it("writes the page again after the body before when the backend had taken it (id_reused), and the words before go", async () => {
    const backend = new TestBackend(person);
    await withHeldPage(backend, true, async (world, page) => {
      const { store } = world;
      await store.pages.write({ id: page.id }, "Ana designs chairs.[^n1]", 1, { outside: false, by: "sylo" }, 3000);
      expect(await world.drain()).toEqual(["drained"]);
      expect(world.posted.map(({ code }) => code)).toEqual(["unreachable", "id_reused", "ok"]);
      expect(sent(world, 2)).toEqual([["put p v2"]]);
      expect(pagesAtBackend(backend)).toEqual(["v2 Ana designs chairs.[^n1]"]);
      expect(wordsAtBackend(backend)).not.toContain("cp-made-4f0a");
    });
  });
});

describe("the sealed pages: the outbox never drops a page's change", () => {
  /** A page the backend holds; then `change`, and the outbox sent as the script says. */
  async function afterRefusal(
    backend: TestBackend,
    change: (world: World, page: Page) => Promise<void>,
    refusal: (world: World) => void,
    check: (world: World, outcomes: OutboxOutcome[]) => Promise<void>,
  ): Promise<void> {
    await inSeededWorld(backend, async (world) => {
      const page = await written(world.store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      world.posted.length = 0;
      await change(world, page);
      refusal(world);
      const outcomes = await world.drain();
      await check(world, outcomes);
      await expectSame(world, backend);
      await expectReadsBack(backend, world.store);
    });
  }

  const correct = async (world: World, page: Page) =>
    void (await world.store.pages.write({ id: page.id }, "Ana draws.[^n1]", 1, { outside: false, by: "sylo" }, 3000));
  const remove = async (world: World, page: Page) => void (await world.store.pages.remove(page.id, 1, { outside: false, by: "sylo" }, 3000));
  const forget = async (world: World) => void (await world.store.notes.remove({ ids: [1] }, 3000));
  const changes = [
    { name: "a change", change: correct, first: ["put p v2"], held: ["v2 Ana draws.[^n1]"] },
    { name: "a removal", change: remove, first: ["delete p v2"], held: ["v2 deleted"] },
    { name: "a cut by a forgotten note", change: forget, first: ["delete n1 v2", "delete p v2"], held: ["v2 deleted"] },
  ] as const;

  it.for(changes)("keeps $name while the backend can't log it, and sends the same bytes once it can", async ({ change, first, held }) => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      change,
      (world) => world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 503, code: "log_unavailable" }),
      async (world, outcomes) => {
        expect(outcomes).toEqual(["held", "held", "drained"]);
        expect(sent(world)).toEqual([[...first], [...first], [...first]]);
        expect(world.posted[2]?.body).toEqual(world.posted[0]?.body);
        expect(pagesAtBackend(backend)).toEqual([...held]);
      },
    );
  });

  it.for(changes)("seals $name again under the current epoch when the backend refuses its epoch, and sends it apart", async ({ change, held }) => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      async (world, page) => {
        await change(world, page);
        await world.store.transcript.admit({ from: "person", text: "Sealed to the old epoch too", clientMessageId: "c-2" }, 3500);
      },
      (world) => world.script.push({ ok: false, status: 400, code: "wrong_epoch" }),
      async (world, outcomes) => {
        // The message waits for the turn to be known here, and goes at the next try.
        expect(outcomes).toEqual(["held", "drained"]);
        expect(world.posted.map(({ code }) => code)).toEqual(world.posted.map((_, index) => (index === 0 ? "wrong_epoch" : "ok")));
        expect(sent(world)[0]?.at(-1)).toBe("put message v1");
        expect(sent(world)[1]).toContain("put message v1");
        expect(pagesAtBackend(backend)).toEqual([...held]);
      },
    );
  });

  it.for(changes)("keeps $name through a refusal for good, sent apart, and waits when it is refused again", async ({ change, held }) => {
    const backend = new TestBackend(person);
    const refusal = { ok: false, status: 507, code: "quota_exceeded" } as const;
    await afterRefusal(
      backend,
      change,
      (world) => world.script.push(refusal, refusal, refusal),
      async (world, outcomes) => {
        expect(outcomes.at(-1)).toBe("drained");
        expect(outcomes).toContain("held");
        // Refused three times and never given up: the change is posted again each time, and taken the fourth.
        expect(world.posted.map(({ code }) => code).filter((code) => code === "quota_exceeded")).toHaveLength(3);
        expect(world.posted.at(-1)?.code).toBe("ok");
        expect(pagesAtBackend(backend)).toEqual([...held]);
      },
    );
  });

  it("seals the page as it is now after the version the backend holds when it moved on without this store", async () => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      correct,
      () => {
        const found = [...backend.records].find(([, kept]) => kept.kind === "page");
        if (found !== undefined) {
          backend.records.set(found[0], { ...found[1], version: 5 });
        }
      },
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["put p v2"], ["put p v6"]]);
        expect(pagesAtBackend(backend)).toEqual(["v6 Ana draws.[^n1]"]);
      },
    );
  });

  it("ends a removal's delete when the backend holds a deletion its version follows, and sends nothing again", async () => {
    const backend = new TestBackend(person);
    await afterRefusal(
      backend,
      remove,
      () => {
        const found = [...backend.records].find(([, kept]) => kept.kind === "page");
        if (found !== undefined) {
          backend.records.set(found[0], { ...found[1], version: 1, deleted: true, envelope: new Uint8Array() });
        }
      },
      async (world, outcomes) => {
        expect(outcomes).toEqual(["drained"]);
        expect(sent(world)).toEqual([["delete p v2"]]);
        expect(world.store.outbox.size()).toBe(0);
      },
    );
  });
});

describe("the sealed pages: a lost storage", () => {
  it("reads back each page at the version the backend holds; its next change follows without a conflict", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store } = world;
      const page = await written(store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "you" }, 2000));
      await store.pages.write({ id: page.id }, "Ana designs chairs.[^n1]", 1, { outside: false, by: "you" }, 3000);
      await written(store.pages.write({ subject: "you" }, "You like walks.[^n3]", 0, { outside: false, by: "sylo" }, 4000));
      await world.drain();
      await expectReadsBack(backend, store);
    });
  });

  it("deletes at the backend what is left of a removed page, and a second page for a subject, and reads back one page a subject", async () => {
    const backend = new TestBackend(person);
    let storeId = "";
    await inSeededWorld(backend, async (world) => {
      const { store, storage, keys } = world;
      storeId = String(storage.kv.get("storeId"));
      const page = await written(store.pages.write({ subject: ana }, "Ana designs lamps.[^n1]", 0, { outside: false, by: "sylo" }, 2000));
      await world.drain();
      // Records a device wrote: what is left of a removed page whose delete never came, and an older second page for Ana.
      const left = "B".repeat(22);
      const twin = "C".repeat(22);
      const leftCtx = pageContext(`${storeId}-p${left}`, 1);
      const twinCtx = pageContext(`${storeId}-p${twin}`, 1);
      const seal = (ctx: ReturnType<typeof pageContext>, value: unknown) => encodeBase64url(keys.seal(ctx, new TextEncoder().encode(JSON.stringify(value))));
      const twinPage: Page = { ...page, id: twin, article: "Ana cp-twin-0c4b.[^n1]", at: 1500 };
      const changes = [
        { op: "put", scope: "core", kind: "page", id: leftCtx.id, version: 1, envelope: seal(leftCtx, { v: 1, store: storeId, id: left, gone: 1800, rev: 2 }) },
        { op: "put", scope: "core", kind: "page", id: twinCtx.id, version: 1, envelope: seal(twinCtx, pagePayload(storeId, twinPage)) },
      ];
      const body = new TextEncoder().encode(JSON.stringify({ id: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))), changes }));
      expect(await world.reach.changeset(world.session, body)).toMatchObject({ ok: true });
    });
    await readBack(backend, async (world, outcome) => {
      expect(outcome).toMatchObject({ ok: true, pages: 1 });
      expect((await world.store.pages.list({ limit: 10 })).map((page) => page.article)).toEqual(["Ana designs lamps.[^n1]"]);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world)).toEqual([["delete p v2", "delete p v2"]]);
      expect(wordsAtBackend(backend)).not.toContain("cp-twin-0c4b");
    });
  });

  it("cuts from a page read back what leans on a note forgotten, corrected or taken off its subject when the page's change was lost", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      await store.notes.add("Ana sings", 1300, { outside: false, about: [ana] });
      await written(
        store.pages.write(
          { subject: ana },
          "Ana designs lamps.[^n1]\n\nShe moved to Porto cp-porto-6a.[^n2]\n\nShe sings cp-sings-6b.[^n4]",
          0,
          { outside: false, by: "sylo" },
          2000,
        ),
      );
      await written(store.pages.write({ subject: "you" }, "You like walks cp-walks-6c.[^n3]", 0, { outside: false, by: "sylo" }, 2100));
      await world.drain();
      // Each note's change reaches the backend, and the pages' changes, in changesets of their own, are lost with the storage.
      await store.notes.remove({ ids: [2] }, 3000);
      await store.notes.edit(4, 1, { about: [] }, 3100, "you");
      await store.notes.edit(3, 1, { text: "I like runs" }, 3200, "you");
      storage.sql.exec("DELETE FROM outbox WHERE kind = 'page'");
      expect(await world.drain()).toEqual(["drained"]);
      expect(wordsAtBackend(backend)).toContain("cp-porto-6a");
    });
    await readBack(backend, async (world) => {
      expect((await world.store.pages.list({ limit: 10 })).map((page) => [page.article, page.version])).toEqual([["Ana designs lamps.[^n1]", 2]]);
      expect(wordsInStorage(world.storage)).not.toMatch(CANARY);
      expect(await world.drain()).toEqual(["drained"]);
      expect(sent(world).map((changes) => changes.sort())).toEqual([["delete p v2", "put p v2"]]);
      expect(wordsAtBackend(backend)).not.toMatch(CANARY);
      await expectReadsBack(backend, world.store);
    });
  });

  it("refuses a read-back into a storage that already keeps a page, reading nothing", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.pages.write({ subject: "you" }, "You are here.", 0, { outside: false, by: "you" }, 1000);
      expect(await new History(world.store, world.keys, world.reach).restore(world.session)).toEqual({ ok: false, code: "not_empty" });
    });
  });
});

describe("the sealed pages: what the store tells of each change", () => {
  it("tells its watcher of each page kept, changed or removed, by a write, a removal, the forget cascade and a correction's cut: ids and versions", async () => {
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store } = world;
      const told: unknown[] = [];
      store.watchPages((id, gone) => told.push(gone === undefined ? [id] : [id, gone]));
      const page = await written(
        store.pages.write({ subject: ana }, "Ana designs lamps.[^n1] She moved to Porto.[^n2]", 0, { outside: false, by: "sylo" }, 2000),
      );
      const mine = await written(store.pages.write({ subject: "you" }, "I like walks.[^n3]", 0, { outside: false, by: "you" }, 2100));
      expect(told).toEqual([[page.id], [mine.id]]);
      // a write that changes nothing, a refusal and one that finds the page changed tell nothing
      await written(store.pages.write({ id: page.id }, page.article, 1, { outside: false, by: "you" }, 2200));
      await expect(store.pages.write({ id: page.id }, "Ana [^n99].", 1, { outside: false, by: "you" }, 2300)).rejects.toThrow(PageRefused);
      expect(await store.pages.write({ id: page.id }, "Ana.", 7, { outside: false, by: "you" }, 2400)).toMatchObject({ outcome: "changed" });
      expect(told).toHaveLength(2);
      await written(store.pages.write({ id: page.id }, "Ana designs lamps.[^n1] She moved to Porto.[^n2] Ana.", 1, { outside: false, by: "you" }, 2500));
      expect(told.at(-1)).toEqual([page.id]);
      // a correction's cut, then a removal's
      await store.notes.edit(2, 1, { text: "Ana moved to Braga" }, 3000, "you");
      expect(told.at(-1)).toEqual([page.id]);
      expect(await store.pages.get({ id: page.id })).toMatchObject({ version: 3 });
      // a removal's cut that leaves nothing of the page takes it, at the version after its last
      await store.notes.remove({ ids: [1] }, 3100);
      expect(told.at(-1)).toEqual([page.id, 4]);
      expect(await store.pages.get({ id: page.id })).toBeUndefined();
      // and the person's removal of a page
      expect(await store.pages.remove(mine.id, 1, { outside: false, by: "you" }, 3300)).toEqual({ outcome: "done", id: mine.id, version: 2 });
      expect(told.at(-1)).toEqual([mine.id, 2]);
      expect(told).toHaveLength(6);
      expect(JSON.stringify(told)).not.toMatch(/Ana|lamps|walks|person\//);
    });
  });
});

describe("the sealed pages: nothing of a page in a log line or an error", () => {
  it("puts no word of an article, a title or an address in a log line or an error's words, whatever is done and however the backend answers", async () => {
    const canaries = ["cp-log-1d9e", "cp-log-77a2", "ana-lima", "Ana Lima", "cp-log-k3"];
    const [words, corrected, , , section] = canaries;
    const logged = vi.spyOn(console, "log");
    const errors: string[] = [];
    const backend = new TestBackend(person);
    await inSeededWorld(backend, async (world) => {
      const { store, storage } = world;
      const page = await written(
        store.pages.write({ subject: ana }, `Ana ${words}.[^n1]\n\n## ${section}\n\nShe draws.[^n1]`, 0, { outside: false, by: "you" }, 2000),
      );
      world.script.push({ ok: false, status: 503, code: "log_unavailable" }, { ok: false, status: 400, code: "wrong_epoch" });
      await world.drain();
      await store.pages.write({ id: page.id }, `Ana ${corrected}.[^n1]`, 1, { outside: false, by: "sylo" }, 3000);
      const found = [...backend.records].find(([, kept]) => kept.kind === "page");
      if (found !== undefined) {
        backend.records.set(found[0], { ...found[1], version: 7 });
      }
      await world.drain();
      world.script.push({ ok: false, status: 507, code: "quota_exceeded" });
      await store.notes.remove({ ids: [2] }, 3500);
      await world.drain();
      const version = (await store.pages.get({ id: page.id }))?.version ?? 0;
      // In the person's own turn, so no pin holds what is refused here before the gate's other rules see it.
      const inTurn = { by: "sylo", outside: false, ownersTurn: true } as const;
      for (const failing of [
        () => store.pages.write({ id: page.id }, `Ana ${words} [^ n1]`, version, inTurn, 4000),
        () => store.pages.write({ id: page.id }, `Ana ${words}.`, version, inTurn, 4000),
        () => store.pages.write({ id: page.id }, `[fact ${words}!]: <x [^n1]>`, version, inTurn, 4000),
        () => store.pages.write({ id: page.id }, `Ana ${words}.[^n9]`, version, inTurn, 4000),
        () => store.pages.write({ subject: { name: `Zoe ${words}`, kind: "person" } }, `Zoe ${words}.[^n1]`, 0, { outside: false, by: "sylo" }, 4000),
        () => store.pages.write({ subject: { name: `${words}\n`, kind: "person" } }, "x", 0, { outside: false, by: "sylo" }, 4000),
        () =>
          store.pages
            .remove(page.id, store.outbox.size() + 99, { outside: false, by: "sylo" }, 4000)
            .then(() => store.pages.remove(page.id, version, { outside: false, by: "sylo" }, 4000)),
      ]) {
        const error = await failing().catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(PageRefused);
        errors.push(String(error), (error as Error).stack ?? "", JSON.stringify(error));
      }
      storage.sql.exec("UPDATE pages SET sealed = X'00'");
      const unread = await store.notes.remove({ ids: [1] }, 5000).catch((reason: unknown) => reason);
      errors.push(String(unread), (unread as Error).stack ?? "");
    });
    const lines = logged.mock.calls.map((call) => call.map(String).join(" "));
    expect(lines.some((text) => text.includes("outbox.conflicted"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.dropped"))).toBe(true);
    expect(lines.some((text) => text.includes("outbox.held"))).toBe(true);
    for (const canary of canaries) {
      expect(lines.join("\n")).not.toContain(canary);
      expect(errors.join("\n")).not.toContain(canary);
    }
  });
});
