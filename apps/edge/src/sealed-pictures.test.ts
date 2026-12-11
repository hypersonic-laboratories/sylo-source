// The pictures of the person's Mepedia pages, in the sealed store in workerd with a real crypto core (client protocol, rules 618 to 632): nothing of
// one is in the clear but the page's key, a time and a size; nothing of one goes to the backend; a picture sealed for one page opens for no other; at
// most 200 are kept; and nothing is read or kept without a key.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_PICTURES } from "@sylo/protocol/client/pictures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendClient } from "./backend.ts";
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

/** Everything the storage holds in the clear, every table's every value and every key-value entry, as text a name or a word could be found in. */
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

const CANARY = "zanzibar-portrait";
const AT = Date.UTC(2026, 9, 19, 9);
const KEY = "AAAAAAAAAAAAAAAAAAAAAA";
const jpeg = (word: string) => Uint8Array.from([0xff, 0xd8, ...new TextEncoder().encode(word), 0xff, 0xd9]);

describe("a picture fetched for a page, sealed", () => {
  const Credit = { page: "https://en.wikipedia.org/wiki/Zanzibar_portrait", licence: "CC BY-SA 4.0", author: "Zanzibar Photographer" };

  it("keeps its credit sealed with it, none of it in the clear, and reads it back with the picture", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      expect(await world.store.pictures.add({ key: KEY, bytes: jpeg(CANARY), at: AT, credit: Credit })).toEqual({ outcome: "kept", v: AT });
      const text = dump(world.storage);
      expect(text).not.toContain(CANARY);
      expect(text).not.toContain("Zanzibar");
      expect(text).not.toContain("wikipedia");
      expect(await world.store.pictures.get(KEY)).toEqual({ key: KEY, bytes: jpeg(CANARY), at: AT, credit: Credit });
    });
  });

  it("adds only to a page with no picture: the one a page holds is not replaced, and a picture put later takes the credit away", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      await world.store.pictures.put({ key: KEY, bytes: jpeg("picked"), at: AT });
      expect(await world.store.pictures.add({ key: KEY, bytes: jpeg(CANARY), at: AT + 1, credit: Credit })).toEqual({ outcome: "present" });
      expect(await world.store.pictures.get(KEY)).toEqual({ key: KEY, bytes: jpeg("picked"), at: AT });

      const other = "BBBBBBBBBBBBBBBBBBBBBB";
      await world.store.pictures.add({ key: other, bytes: jpeg(CANARY), at: AT, credit: Credit });
      await world.store.pictures.put({ key: other, bytes: jpeg("picked"), at: AT + 2 });
      expect((await world.store.pictures.get(other))?.credit).toBeUndefined();
    });
  });

  it("refuses a credit that is not an English Wikipedia article's, or that holds markup", async () => {
    await inWorld(new TestBackend(person), async (world) => {
      for (const credit of [
        { ...Credit, page: "https://evil.example/wiki/X" },
        { ...Credit, licence: "<b>CC</b>" },
        { ...Credit, author: "a|b" },
        { ...Credit, licence: "" },
      ]) {
        expect(await world.store.pictures.add({ key: KEY, bytes: jpeg(CANARY), at: AT, credit })).toEqual({ outcome: "invalid" });
      }
      expect(await world.store.pictures.refs()).toEqual([]);
    });
  });
});

describe("the pictures of the pages, sealed", () => {
  it("keeps no byte of one in the clear, and sends nothing to the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.pictures.put({ key: "you", bytes: jpeg(CANARY), at: AT });
      await world.store.pictures.put({ key: "sylo", bytes: jpeg("other"), at: AT + 1 });
      expect(dump(world.storage)).not.toContain(CANARY);
      // what is in the clear: the page's key, a time and a size
      expect(world.storage.sql.exec("SELECT key, at, bytes FROM page_pictures ORDER BY key").toArray()).toEqual([
        { key: "sylo", at: AT + 1, bytes: jpeg("other").length },
        { key: "you", at: AT, bytes: jpeg(CANARY).length },
      ]);
      expect(
        world.storage.sql
          .exec("SELECT kind FROM outbox")
          .toArray()
          .map((row) => row.kind),
      ).not.toContain("page-picture");
      expect(await world.drain()).toEqual(["drained"]);
      expect(backend.recordsOf(person).filter((kept) => kept.kind === "page-picture")).toEqual([]);
      // and it all comes back, a replaced picture as its latest
      await world.store.pictures.put({ key: "you", bytes: jpeg("newer"), at: AT + 2 });
      const held = [
        ...(await Promise.all((await world.store.pictures.refs()).map(({ key }) => world.store.pictures.get(key)))).flatMap((picture) =>
          picture === undefined ? [] : [picture],
        ),
      ];
      expect(held.map((picture) => [picture.key, new TextDecoder().decode(picture.bytes.subarray(2, -2))]).sort()).toEqual([
        ["sylo", "other"],
        ["you", "newer"],
      ]);
      expect(await world.store.pictures.remove("you")).toBe(true);
      expect(await world.store.pictures.remove("you")).toBe(false);
      expect((await world.store.pictures.refs()).map((ref) => ref.key)).toEqual(["sylo"]);
    });
  });

  it("gives each picture a version that only grows, lists versions without a key, and keeps a record to each", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      expect(await world.store.pictures.put({ key: "you", bytes: jpeg("one"), at: AT })).toEqual({ outcome: "kept", v: AT });
      // a clock that stood still, or went back, still moves the version on
      expect(await world.store.pictures.put({ key: "you", bytes: jpeg("two"), at: AT })).toEqual({ outcome: "kept", v: AT + 1 });
      expect(await world.store.pictures.put({ key: "you", bytes: jpeg("three"), at: AT - 5000 })).toEqual({ outcome: "kept", v: AT + 2 });
      expect(await world.store.pictures.put({ key: "sylo", bytes: jpeg("s"), at: AT })).toEqual({ outcome: "kept", v: AT });
      expect(await world.store.pictures.refs()).toEqual([
        { key: "sylo", v: AT },
        { key: "you", v: AT + 2 },
      ]);
      const got = await world.store.pictures.get("you");
      expect(got?.at).toBe(AT + 2);
      expect(new TextDecoder().decode(got?.bytes.subarray(2, -2))).toBe("three");
      // the sealed record of a picture is kept across its versions, and is not another picture's
      const record = (key: string) => String(world.storage.sql.exec("SELECT record FROM page_pictures WHERE key = ?", key).one().record);
      expect(record("you")).not.toBe(record("sylo"));
      // listing opens nothing, so it needs no key
      world.keys.dropKeys();
      expect((await world.store.pictures.refs()).map((ref) => ref.key)).toEqual(["sylo", "you"]);
      await expect(world.store.pictures.get("you")).rejects.toBeInstanceOf(SealedStoreLocked);
    });
  });

  it("opens a picture for the page it was sealed for and for no other", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.pictures.put({ key: "you", bytes: jpeg("mine"), at: AT });
      await world.store.pictures.put({ key: "sylo", bytes: jpeg("theirs"), at: AT });
      const first = world.storage.sql.exec("SELECT sealed FROM page_pictures WHERE key = 'you'").one().sealed;
      world.storage.sql.exec("UPDATE page_pictures SET sealed = ? WHERE key = 'sylo'", first);
      // a picture moved onto another page is not read as that page's: it is left out, never shown as the Sylo's
      expect(await world.store.pictures.get("sylo")).toBeUndefined();
      expect((await world.store.pictures.get("you"))?.key).toBe("you");
    });
  });

  it("keeps at most as many as a person can use, and refuses what is not a picture", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      const outcome = async (put: Parameters<typeof world.store.pictures.put>[0]) => (await world.store.pictures.put(put)).outcome;
      expect(await outcome({ key: "not a key", bytes: jpeg("x"), at: AT })).toBe("invalid");
      expect(await outcome({ key: "you", bytes: new Uint8Array(0), at: AT })).toBe("invalid");
      expect(await outcome({ key: "you", bytes: new Uint8Array(32_769), at: AT })).toBe("invalid");
      for (let each = 0; each < MAX_PICTURES; each++) {
        const key = `${String(each).padStart(22, "A")}`;
        expect(await outcome({ key, bytes: jpeg("x"), at: AT })).toBe("kept");
      }
      expect(await outcome({ key: KEY, bytes: jpeg("x"), at: AT })).toBe("full");
      // a page that has one can still change it
      expect(await outcome({ key: "0".padStart(22, "A"), bytes: jpeg("y"), at: AT + 1 })).toBe("kept");
    });
  });

  it("keeps and reads nothing without a key", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.pictures.put({ key: "you", bytes: jpeg("mine"), at: AT });
      world.keys.dropKeys();
      await expect(world.store.pictures.put({ key: "sylo", bytes: jpeg("x"), at: AT })).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.pictures.get("you")).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.storage.sql.exec("SELECT count(*) AS held FROM page_pictures").one().held).toBe(1);
    });
  });
});
