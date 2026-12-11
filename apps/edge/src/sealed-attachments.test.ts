// The pictures and files a person attaches, in the sealed store in workerd with a real crypto core (client protocol, rules 554 and 555): nothing of
// one is in the clear but its id, its time, its message and its size; nothing of one goes to the backend; a part sealed for one attachment opens for
// no other; and nothing is read or kept without a key.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { NewAttachment } from "@sylo/loop/attachment-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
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

const CANARY = "zanzibar-quarterly";
const WORDS = `The ${CANARY} numbers: revenue grew twelve percent.`;
const AT = Date.UTC(2026, 9, 19, 9);

function picture(id: string): NewAttachment {
  return {
    ref: { id, kind: "image", name: `${CANARY}.jpg`, mime: "image/webp", size: 11, w: 800, h: 600 },
    main: new TextEncoder().encode(`${CANARY}-main`),
    thumb: new TextEncoder().encode(`${CANARY}-thumb`),
    at: AT,
  };
}

function file(id: string): NewAttachment {
  return {
    ref: { id, kind: "file", name: `${CANARY}.pdf`, mime: "application/pdf", size: 300, pages: 2 },
    main: new TextEncoder().encode(`%PDF ${CANARY}`),
    text: WORDS,
    at: AT,
  };
}

describe("the attachments, sealed", () => {
  it("keeps no name, word or byte of one in the clear, and sends nothing to the backend", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.attachments.put(picture("pic-1"));
      await world.store.attachments.put(file("file-1"));
      const refs = await world.store.attachments.claim(["pic-1", "file-1"], "m-1");
      await world.store.transcript.admit({ from: "person", text: "", clientMessageId: "m-1", attachments: refs ?? [] }, AT + 1);
      const clear = dump(world.storage);
      for (const word of [CANARY, "revenue", "image/webp", "application/pdf", "photo", "%PDF"]) {
        expect(clear).not.toContain(word);
      }
      // what is in the clear: ids, a time, the message that named it and a size
      expect(world.storage.sql.exec("SELECT id, at, by, bytes FROM attachments ORDER BY id").toArray()).toEqual([
        { id: "file-1", at: AT, by: "m-1", bytes: new TextEncoder().encode(`%PDF ${CANARY}`).length + new TextEncoder().encode(WORDS).length },
        { id: "pic-1", at: AT, by: "m-1", bytes: new TextEncoder().encode(`${CANARY}-main`).length + new TextEncoder().encode(`${CANARY}-thumb`).length },
      ]);
      // core scope stays on this object: no change of an attachment waits for the backend
      expect(
        world.storage.sql
          .exec("SELECT kind FROM outbox")
          .toArray()
          .map((row) => row.kind),
      ).not.toContain("attachment");
      expect(await world.drain()).toEqual(["drained"]);
      expect(backend.recordsOf(person).filter((kept) => kept.kind === "attachment")).toEqual([]);
      // and it all comes back
      expect(await world.store.attachments.part("file-1", "text")).toBe(WORDS);
      expect(await world.store.attachments.part("pic-1", "thumb")).toEqual(new TextEncoder().encode(`${CANARY}-thumb`));
    });
  });

  it("opens a part for the attachment it was sealed for and for no other", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.attachments.put(picture("pic-1"));
      await world.store.attachments.put(picture("pic-2"));
      const { sql } = world.storage;
      const first = sql.exec("SELECT sealed FROM attachment_chunks WHERE id = 'pic-1' AND part = 'main'").one().sealed;
      sql.exec("UPDATE attachment_chunks SET sealed = ? WHERE id = 'pic-2' AND part = 'main'", first);
      await expect(world.store.attachments.part("pic-2", "main")).rejects.toThrow();
      expect(await world.store.attachments.part("pic-1", "main")).toEqual(new TextEncoder().encode(`${CANARY}-main`));
      // a reference sealed for one id is not read as another's
      const ref = sql.exec("SELECT sealed FROM attachments WHERE id = 'pic-1'").one().sealed;
      sql.exec("UPDATE attachments SET sealed = ? WHERE id = 'pic-2'", ref);
      await expect(world.store.attachments.refs(["pic-2"])).rejects.toThrow();
    });
  });

  it("keeps and reads nothing without a key", async () => {
    const backend = new TestBackend(person);
    await inWorld(backend, async (world) => {
      await world.store.attachments.put(picture("pic-1"));
      world.keys.dropKeys();
      await expect(world.store.attachments.put(picture("pic-2"))).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.attachments.part("pic-1", "main")).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.attachments.refs(["pic-1"])).rejects.toBeInstanceOf(SealedStoreLocked);
      await expect(world.store.attachments.claim(["pic-1"], "m-1")).rejects.toBeInstanceOf(SealedStoreLocked);
      expect(world.storage.sql.exec("SELECT count(*) AS held FROM attachments").one().held).toBe(1);
    });
  });
});
