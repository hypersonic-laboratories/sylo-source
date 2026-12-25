// The one-time pass over the voice clips kept beside messages a password was cut out of, in workerd with a real crypto core: which clips go, that it
// carries on where it stopped, and that a store without its keys keeps its place.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { KEPT_OUT } from "@sylo/loop/typed-secret";
import type { VoiceClip } from "@sylo/loop/voice-store";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";
import { online, person as someone, stubOf, world } from "./test-two-people.ts";

const person = new TestPerson();
const CUT = `my bank password is ${KEPT_OUT}, keep it`;
const T0 = Date.UTC(2026, 11, 1);

const clipOf = (id: string): VoiceClip => ({ id, format: "webm", ms: 3000, bytes: new Uint8Array([1, 2, 3]), at: T0 });
const bytes = (text: string): Uint8Array => decodeBase64url(text) as Uint8Array;

interface World {
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  readonly store: SealedStore;
  /** A person's message kept with `text`, spoken with a clip of the message's own id unless `spoken` is false; its seq. */
  says(id: string, text: string, spoken?: boolean): Promise<number>;
  clips(): string[];
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    expect((await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).ok).toBe(true);
    const store = new SealedStore(state.storage, keys);
    await use({
      storage: state.storage,
      keys,
      store,
      says: async (id, text, spoken = true) => {
        if (spoken) {
          expect(await store.voice.put(clipOf(id))).toBe(true);
        }
        const said = { from: "person" as const, text, clientMessageId: id, ...(spoken ? { voice: { ms: 3000, clip: id } } : {}) };
        return (await store.transcript.admit(said, T0)).message.seq;
      },
      clips: () =>
        state.storage.sql
          .exec("SELECT id FROM voice_clips ORDER BY id")
          .toArray()
          .map((row) => String(row.id)),
    });
  });
}

describe("the voice clips kept beside messages a password was cut out of", () => {
  it("go once, with the messages and every other clip left as they were", async () => {
    await inWorld(async ({ storage, store, says, clips }) => {
      await says("a-cut", CUT);
      await says("b-plain", "I changed my password yesterday");
      await says("c-typed", CUT, false);
      const before = storage.sql.exec("SELECT seq, sealed FROM transcript ORDER BY seq").toArray();
      expect(store.dropSpokenSecrets()).toEqual({ done: true, dropped: 1, skipped: 0 });
      expect(clips()).toEqual(["b-plain"]);
      expect(await store.voice.get("a-cut")).toBeUndefined();
      expect(storage.sql.exec("SELECT seq, sealed FROM transcript ORDER BY seq").toArray()).toEqual(before);
      // It ran for this store, and never reads the messages again.
      await says("d-later", CUT);
      expect(store.dropSpokenSecrets()).toEqual({ done: true, dropped: 0, skipped: 0 });
      expect(clips()).toEqual(["b-plain", "d-later"]);
    });
  });

  it("go a batch at a time, a new object carrying on where the last stopped", async () => {
    await inWorld(async ({ storage, keys, store, says, clips }) => {
      await says("a-first", CUT);
      for (let at = 0; at < 199; at++) {
        await says(`t-${at}`, "hello", false);
      }
      await says("b-last", CUT);
      expect(store.dropSpokenSecrets()).toEqual({ done: false, dropped: 1, skipped: 0 });
      expect(clips()).toEqual(["b-last"]);
      expect(new SealedStore(storage, keys).dropSpokenSecrets()).toEqual({ done: true, dropped: 1, skipped: 0 });
      expect(clips()).toEqual([]);
    });
  });

  it("wait for the keys: a locked store drops nothing and isn't marked done", async () => {
    await inWorld(async ({ storage, keys, store, says, clips }) => {
      await says("a-cut", CUT);
      const locked = new Proxy(keys, {
        get: (target, key) => {
          const value: unknown = key === "unlocked" ? false : Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      expect(() => new SealedStore(storage, locked).dropSpokenSecrets()).toThrow(SealedStoreLocked);
      expect(clips()).toEqual(["a-cut"]);
      expect(store.dropSpokenSecrets()).toEqual({ done: true, dropped: 1, skipped: 0 });
    });
  });

  it("go past a message that doesn't open, which is counted and left", async () => {
    await inWorld(async ({ storage, store, says, clips }) => {
      const broken = await says("a-broken", "hello");
      await says("b-cut", CUT);
      storage.sql.exec("UPDATE transcript SET sealed = ? WHERE seq = ?", new Uint8Array(64).buffer, broken);
      expect(store.dropSpokenSecrets()).toEqual({ done: true, dropped: 1, skipped: 1 });
      expect(clips()).toEqual(["a-broken"]);
    });
  });

  // Breaks if nothing asks for the pass once a device's session brought the keys.
  it("are gone through as soon as a device connects with the keys", async () => {
    const made = await world(1);
    const who = someone(made, 0);
    const { device } = await online(who);
    const marked = () => runInDurableObject(stubOf(who.name), (_instance, state) => state.storage.kv.get("voice.secrets"));
    await expect.poll(marked, { timeout: 10_000 }).toBe(1);
    device.close();
  });
});
