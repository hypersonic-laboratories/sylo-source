// What the keys keep of the records they opened, with the real crypto core in workerd: a sync read again on a reconnect opens in the core only
// what changed since, nothing is answered from memory once the keys went, and an envelope sealed again at the same address is opened again.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { CostMeter } from "./cost-meter.ts";
import { type RecordContext, SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function takeSession(keys: SyloKeys): Promise<void> {
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
}

/** Fresh keys holding the person's session on a fresh object's storage, each open and seal counted. */
async function withKeys(run: (keys: SyloKeys, meter: CostMeter, storage: DurableObjectStorage) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    await takeSession(keys);
    const meter = new CostMeter();
    keys.costs = meter;
    await run(keys, meter, state.storage);
  });
}

const opensSince = (meter: CostMeter, mark: ReturnType<CostMeter["mark"]>): number => meter.mark().opens - mark.opens;

describe("the records the keys opened", () => {
  it("are opened in the core once: a reconnect's read of 500 side threads and 200 messages opens nothing again", { timeout: 60_000 }, async () => {
    await withKeys(async (keys, meter, storage) => {
      const store = new SealedStore(storage, keys);
      for (let index = 0; index < 500; index += 1) {
        await store.sideThreads.set({ thread: `thread-${index}`, at: 1_000 + index, title: `Thread ${index}` });
      }
      for (let index = 0; index < 200; index += 1) {
        await store.transcript.commit({ from: "sylo", text: `Message ${index}`, messageId: `m-${index}` }, 10_000 + index);
      }
      // Sealing opens nothing back; the first read after the keys came opens every record, as each wake's first sync does.
      const read = async (): Promise<number> => {
        const mark = meter.mark();
        const threads = await store.sideThreads.latest(500);
        const messages = await store.transcript.latest(0, 200);
        expect(threads).toHaveLength(500);
        expect(messages).toHaveLength(200);
        expect(threads.at(-1)?.title).toBe("Thread 499");
        return opensSince(meter, mark);
      };
      keys.dropKeys();
      await takeSession(keys);
      const first = await read();
      const second = await read();
      // Before the keys kept what they opened, the second read opened all 700 again.
      expect(first).toBe(700);
      expect(second).toBe(0);

      // A thread changed since is the one record opened again.
      await store.sideThreads.set({ thread: "thread-7", at: 5_000, title: "Renamed" });
      const mark = meter.mark();
      const threads = await store.sideThreads.latest(500);
      expect(opensSince(meter, mark)).toBe(1);
      expect(threads.at(-1)).toMatchObject({ thread: "thread-7", title: "Renamed" });
    });
  });

  it("are never answered from once the keys went, and opened again under the keys that came back", { timeout: 30_000 }, async () => {
    await withKeys(async (keys, meter, storage) => {
      const store = new SealedStore(storage, keys);
      await store.sideThreads.set({ thread: "thread-1", at: 1_000, title: "Kept" });
      await store.sideThreads.latest(10);
      keys.dropKeys();
      await expect(store.sideThreads.latest(10)).rejects.toBeInstanceOf(SealedStoreLocked);
      await takeSession(keys);
      const mark = meter.mark();
      expect((await store.sideThreads.latest(10))[0]?.title).toBe("Kept");
      expect(opensSince(meter, mark)).toBe(1);
    });
  });

  it("stand for the exact envelope: another sealed at the same address is opened, and a caller's change to what it got changes nothing kept", async () => {
    await withKeys(async (keys, meter) => {
      const ctx: RecordContext = { use: "record", scope: "conversation", kind: "thread", id: "same-address", version: 1 };
      const sealedOne = keys.seal(ctx, new TextEncoder().encode("one"));
      const sealedTwo = keys.seal(ctx, new TextEncoder().encode("two"));
      const mark = meter.mark();
      const got = keys.open(ctx, sealedOne);
      expect(new TextDecoder().decode(got)).toBe("one");
      got.fill(0);
      expect(new TextDecoder().decode(keys.open(ctx, sealedOne))).toBe("one");
      expect(new TextDecoder().decode(keys.open(ctx, sealedTwo))).toBe("two");
      expect(new TextDecoder().decode(keys.open(ctx, sealedOne))).toBe("one");
      // The first open of each, and the first again once the second took its address; the repeat of the first was answered from memory.
      expect(opensSince(meter, mark)).toBe(3);
    });
  });
});

describe("the records the keys opened, when the pin moves", () => {
  it("are opened again under the chain as it is now", { timeout: 30_000 }, async () => {
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_instance, state) => {
      const moving = new TestPerson();
      const keys = new SyloKeys(cryptoModule, "local", moving.account, state.storage);
      const frame = moving.session(keys.activationKey);
      const taken = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => moving.heads);
      expect(taken.ok).toBe(true);
      const meter = new CostMeter();
      keys.costs = meter;
      const ctx: RecordContext = { use: "record", scope: "conversation", kind: "thread", id: "pinned", version: 1 };
      const sealed = keys.seal(ctx, new TextEncoder().encode("pinned"));
      keys.open(ctx, sealed);
      const mark = meter.mark();
      keys.open(ctx, sealed);
      expect(opensSince(meter, mark)).toBe(0);
      // A new head the pin follows, with the keys and their intents untouched.
      moving.addEpoch("conversation", 2);
      expect(await keys.loadChain(async (from) => moving.heads.slice(from), true)).toBe(true);
      expect(new TextDecoder().decode(keys.open(ctx, sealed))).toBe("pinned");
      expect(opensSince(meter, mark)).toBe(1);
    });
  });
});

describe("the records the keys opened, once an intent lapses", () => {
  it("are not answered from memory by an intent that expired: the live one holds only a newer epoch of the scope", { timeout: 30_000 }, async () => {
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_instance, state) => {
      const epochs = new TestPerson();
      let clock = Date.now();
      const keys = new SyloKeys(cryptoModule, "local", epochs.account, state.storage, () => clock);
      const take = async (frame: ReturnType<TestPerson["session"]>): Promise<void> => {
        const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => epochs.heads);
        if (!opened.ok) {
          throw new Error(`the session was refused: ${opened.code}`);
        }
      };
      // Intent A holds epoch 1 for ten minutes; the record is sealed under it.
      await take(epochs.session(keys.activationKey, { exp: clock + 10 * 60_000 }));
      const ctx: RecordContext = { use: "record", scope: "conversation", kind: "thread", id: "old-epoch", version: 1 };
      const sealed = keys.seal(ctx, new TextEncoder().encode("epoch one"));
      // Intent B, live for the hour, names only epoch 2 of the conversation.
      epochs.addEpoch("conversation", 2);
      await keys.loadChain(async (from) => epochs.heads.slice(from), true);
      await take(epochs.session(keys.activationKey, { scopes: [{ scope: "conversation", epoch: 2 }, epochs.current("core")] }));
      expect(new TextDecoder().decode(keys.open(ctx, sealed))).toBe("epoch one");
      // A has lapsed but nothing has forgotten it yet (that is the alarm's): what only A opened is not served from memory.
      clock += 20 * 60_000;
      expect(() => keys.open(ctx, sealed)).toThrow();
    });
  });
});
