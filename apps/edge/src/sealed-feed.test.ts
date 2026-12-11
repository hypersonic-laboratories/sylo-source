// The person's feed in the sealed store, in workerd: sealed under `core` in this object's storage and nowhere else, readable only with a
// released key, and returned only for the post its row names.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SEALED_TABLES, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { feedMedia, feedPost } from "./store-contract.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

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

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function dump(storage: DurableObjectStorage): string {
  const values: string[] = [];
  for (const table of SEALED_TABLES) {
    for (const row of storage.sql.exec(`SELECT * FROM ${table}`)) {
      for (const value of Object.values(row)) {
        values.push(value instanceof ArrayBuffer ? new TextDecoder().decode(value) : (JSON.stringify(value) ?? ""));
      }
    }
  }
  return values.join("\n");
}

describe("the feed, sealed", () => {
  it("keeps no word of a post or of the brief in the clear, and sends nothing to the backend", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      await store.feed.put(
        feedPost(1, {
          title: "Canary headline ZQXK7W2M9P",
          body: "Canary body ZQYK7W2M9P with a [link](https://example.com/zqz).",
          why: { text: "Canary reason ZQWK7W2M9P.", basis: [{ kind: "brief" }] },
        }),
      );
      await store.feed.updateState(
        (feed) => ({ ...feed, brief: { text: "Canary brief ZQVK7W2M9P", edited: true, updatedAt: "2026-10-01T07:00:00.000Z" } }),
        "2026-10-01T07:00:00.000Z",
      );
      const stored = dump(state.storage);
      // Canaries are ten characters: a three-letter one can turn up by chance in a random record id or the ciphertext.
      for (const canary of ["ZQXK7W2M9P", "ZQYK7W2M9P", "ZQWK7W2M9P", "ZQVK7W2M9P", "example.com/zqz"]) {
        expect(stored).not.toContain(canary);
      }
      expect(store.outbox.size()).toBe(queued);
      expect((await store.feed.get(feedPost(1).id))?.title).toBe("Canary headline ZQXK7W2M9P");
      expect((await store.feed.state())?.brief.text).toBe("Canary brief ZQVK7W2M9P");
    });
  });

  it("seals each change under its record's next version", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.feed.put(feedPost(1));
      await store.feed.update(feedPost(1).id, (post) => ({ ...post, discussedAt: "2026-10-01T12:00:00.000Z" }));
      expect(state.storage.sql.exec("SELECT version FROM feed_posts").one().version).toBe(2);
      await store.feed.updateState((feed) => ({ ...feed, refreshesToday: 1 }), "2026-10-01T07:00:00.000Z");
      await store.feed.updateState((feed) => ({ ...feed, refreshesToday: 2 }), "2026-10-01T07:00:00.000Z");
      expect(state.storage.sql.exec("SELECT version FROM feed_state").one().version).toBe(2);
    });
  });

  it("writes and reads nothing without a key, and changes nothing", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.feed.put(feedPost(1))).rejects.toThrow(SealedStoreLocked);
      await expect(store.feed.updateState((feed) => feed, "2026-10-01T07:00:00.000Z")).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM feed_posts").one().kept).toBe(0);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM feed_state").one().kept).toBe(0);
    });
  });

  it("passes over a row whose sealed post is another's, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (event) => void logged.push(event));
      await store.feed.put(feedPost(1));
      await store.feed.put(feedPost(2));
      // Post 1's sealed words moved onto post 2's row: they open under their own record, and name another post.
      const moved = state.storage.sql.exec("SELECT record, version, sealed FROM feed_posts WHERE id = ?", feedPost(1).id).one();
      state.storage.sql.exec("DELETE FROM feed_posts WHERE id = ?", feedPost(1).id);
      state.storage.sql.exec(
        "UPDATE feed_posts SET record = ?, version = ?, sealed = ? WHERE id = ?",
        moved.record,
        moved.version,
        moved.sealed,
        feedPost(2).id,
      );
      expect(await store.feed.list({ limit: 10 })).toEqual([]);
      expect(await store.feed.get(feedPost(2).id)).toBeUndefined();
      expect(logged).toContain("feed.unread");
    });
  });
  it("keeps a post's pictures sealed: none of their bytes in the clear, nothing sent to the backend, and read back whole", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      const queued = store.outbox.size();
      const picture = feedMedia(1, 1);
      const canary = new TextEncoder().encode("ZQPIXELS canary stretch of a picture ZQPIXELS");
      picture.bytes.set(canary, 100);
      await store.feed.put(feedPost(1));
      await store.feed.putMedia(picture);
      const stored = dump(state.storage);
      expect(stored).not.toContain("ZQPIXELS");
      expect(stored).not.toContain("WEBP");
      expect(stored).not.toContain("image/webp");
      expect(store.outbox.size()).toBe(queued);
      expect(await store.feed.getMedia(picture.id)).toEqual(picture);
      expect(state.storage.sql.exec("SELECT id, post, at FROM feed_media").one()).toEqual({ id: picture.id, post: picture.post, at: Date.parse(picture.at) });
    });
  });

  it("seals a picture again under the next version of its record", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.feed.putMedia(feedMedia(1, 1));
      await store.feed.putMedia(feedMedia(1, 1, {}, 3100));
      expect(state.storage.sql.exec("SELECT version FROM feed_media").one().version).toBe(2);
      expect((await store.feed.getMedia(feedMedia(1, 1).id))?.bytes.length).toBe(3100);
    });
  });

  it("keeps and reads no picture without a key", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const sealed = new SealedStore(state.storage, await open(state.storage));
      await sealed.feed.putMedia(feedMedia(1, 1));
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      await keys.loadChain(async () => person.heads);
      const store = new SealedStore(state.storage, keys);
      await expect(store.feed.putMedia(feedMedia(1, 2))).rejects.toThrow(SealedStoreLocked);
      await expect(store.feed.getMedia(feedMedia(1, 1).id)).rejects.toThrow(SealedStoreLocked);
      expect(state.storage.sql.exec("SELECT count(*) AS kept FROM feed_media").one().kept).toBe(1);
    });
  });

  it("passes over a picture whose sealed bytes are another's, or whose clear post is changed, and tells the log without a word of it", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const logged: string[] = [];
      const store = new SealedStore(state.storage, await open(state.storage), (event) => void logged.push(event));
      await store.feed.putMedia(feedMedia(1, 1));
      await store.feed.putMedia(feedMedia(2, 1));
      const moved = state.storage.sql.exec("SELECT record, version, sealed FROM feed_media WHERE id = ?", feedMedia(1, 1).id).one();
      state.storage.sql.exec("DELETE FROM feed_media WHERE id = ?", feedMedia(1, 1).id);
      state.storage.sql.exec(
        "UPDATE feed_media SET record = ?, version = ?, sealed = ? WHERE id = ?",
        moved.record,
        moved.version,
        moved.sealed,
        feedMedia(2, 1).id,
      );
      expect(await store.feed.getMedia(feedMedia(2, 1).id)).toBeUndefined();
      // The clear post column moved onto another post: the sealed header still names the post it was kept for.
      await store.feed.putMedia(feedMedia(3, 1));
      state.storage.sql.exec("UPDATE feed_media SET post = ? WHERE id = ?", feedPost(4).id, feedMedia(3, 1).id);
      expect(await store.feed.listMedia(feedPost(4).id)).toEqual([]);
      expect(logged.filter((event) => event === "feed.unread")).toHaveLength(2);
    });
  });

  it("gives a feed made before the person could move posts a unique place for each, from its time and in the order it had", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await open(state.storage);
      const { sql } = state.storage;
      sql.exec("DROP TABLE IF EXISTS feed_posts");
      sql.exec(
        "CREATE TABLE feed_posts (id TEXT PRIMARY KEY, at INTEGER NOT NULL, gone INTEGER, record TEXT NOT NULL UNIQUE, version INTEGER NOT NULL, sealed BLOB NOT NULL)",
      );
      sql.exec(
        "INSERT INTO feed_posts (id, at, gone, record, version, sealed) VALUES ('a', 5000, NULL, 'r-a', 1, x'00'), ('b', 5000, NULL, 'r-b', 1, x'00'), ('c', 5000, 1, 'r-c', 1, x'00'), ('d', 4000, NULL, 'r-d', 1, x'00')",
      );
      new SealedStore(state.storage, keys);
      const places = () =>
        Object.fromEntries(
          sql
            .exec("SELECT id, place FROM feed_posts")
            .toArray()
            .map((row) => [row.id, row.place]),
        );
      const first = places();
      expect(new Set(Object.values(first)).size).toBe(4);
      expect(first.d).toBe(4000);
      // Posts that shared a time keep the order the list gave them, newest id first, each below the last.
      expect(first.c as number).toBeGreaterThan(first.b as number);
      expect(first.b as number).toBeGreaterThan(first.a as number);
      expect(first.c).toBe(5000);
      // A second start changes nothing.
      new SealedStore(state.storage, keys);
      expect(places()).toEqual(first);
      // A post written with none after a rollback to code that knew no places is given one at the next start, and the others keep theirs.
      sql.exec("INSERT INTO feed_posts (id, at, gone, record, version, sealed) VALUES ('e', 5000, NULL, 'r-e', 1, x'00')");
      new SealedStore(state.storage, keys);
      const after = places();
      expect(Object.values(after).every((place) => typeof place === "number")).toBe(true);
      expect(new Set(Object.values(after)).size).toBe(5);
      expect(after.d).toBe(4000);
    });
  });
});
