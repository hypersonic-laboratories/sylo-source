// The outbox never drops a change for storage (backend API spec, rule 39.6; Drive spec D5-1). A changeset refused `quota_exceeded` loses nothing: what fills the
// Drive is parked, out of the send queue, so it holds nothing behind it, and what is living (a chat message, a memory note) goes again at once.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type PostChangeset, sendOutbox } from "./outbox.ts";
import { SealedStore } from "./sealed-store.ts";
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
