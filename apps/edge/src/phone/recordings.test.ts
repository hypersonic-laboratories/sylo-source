// A call's recording on the person's Sylo's side, in workerd, with real keys and the tests' backend: parts taken from the call's object only
// when their segments make what the object said, a part whose length doesn't match refused and never kept, the rest stored as conversation
// blobs that open back to the part and then on the person's device byte for byte, a part waiting for an intent stored when one comes with the
// same bytes on every try, and the parts let go when the call is deleted.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { checkOpenedPart, PART_KEM, type PartRecord, type PhoneCallApi, type SealedSegment } from "@sylo/call/contract";
import { SEGMENT_BYTES } from "@sylo/call/recording";
import { type Result, SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { BackendClient } from "../backend.ts";
import { coreSigner } from "../service-key.ts";
import { syloStub } from "../sylo.ts";
import { SyloBackend } from "../sylo-backend.ts";
import { type LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { TEST_BACKEND_URL, TEST_SERVICE_KEY_NAME, TestBackend, TestPerson } from "../test-backend.ts";
import { CallRecordings, partBlobContext, type RecordingBackend, type RecordingsHost } from "./recordings.ts";

const CALL = "AAAAAAAAAAAAAAAAAAAAAA";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** A part sealed as the call's object seals one: its record, its segments, and the audio it holds. */
interface SealedPart {
  readonly record: PartRecord;
  readonly segments: readonly SealedSegment[];
  readonly audio: Uint8Array;
}

/** Seals `sizes` bytes of audio per segment into one part, to the person's `conversation` key, at `offsetMs`. */
function sealPart(pk: Uint8Array, sequence: number, offsetMs: number, sizes: readonly number[]): SealedPart {
  const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
  const begun = ok(core.beginRecordingPart({ kem: PART_KEM, pk, call: CALL }));
  const id = encodeBase64url(begun.part);
  const audio: Uint8Array[] = [];
  const segments = sizes.map((size, index) => {
    const stretch = new Uint8Array(size).map((_, at) => (sequence * 31 + index * 7 + at) & 0xff);
    audio.push(stretch);
    return { part: id, index, sealed: encodeBase64url(ok(begun.recordingPart.seal(stretch)).segment), audioBytes: size };
  });
  begun.recordingPart.drop();
  const lengthMs = sizes.reduce((sum, size) => sum + size / 16, 0);
  const joined = new Uint8Array(audio.reduce((sum, piece) => sum + piece.length, 0));
  audio.reduce((at, piece) => {
    joined.set(piece, at);
    return at + piece.length;
  }, 0);
  return {
    record: { id, sequence, offsetMs, lengthMs, segments: segments.length, header: encodeBase64url(begun.header), open: false },
    segments,
    audio: joined,
  };
}

/** A call's object holding these parts, as the person's Sylo reaches it; it keeps what it was asked. */
function objectWith(parts: readonly SealedPart[]): Pick<PhoneCallApi, "end" | "parts" | "segments" | "purge"> & { readonly asked: string[] } {
  const asked: string[] = [];
  let purged = false;
  return {
    asked,
    end: () => {
      asked.push("end");
      return Promise.resolve();
    },
    parts: () => Promise.resolve(purged ? [] : parts.map((part) => part.record)),
    segments: (id, from, limit) => {
      asked.push(`segments ${from}`);
      const held = parts.find((sealed) => sealed.record.id === id)?.segments ?? [];
      return Promise.resolve(purged ? [] : held.slice(from, from + Math.min(limit, 2)));
    },
    purge: () => {
      asked.push("purge");
      purged = true;
      return Promise.resolve();
    },
  };
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly keys: SyloKeys;
  readonly pk: Uint8Array;
  readonly logged: string[];
  /** Every envelope put, by blob, in order. */
  readonly puts: { readonly blob: string; readonly envelope: Uint8Array }[];
  /** Answers the next puts get instead of the backend's. */
  readonly refusals: string[];
  intent: LiveIntent | undefined;
  recordings(object: Pick<PhoneCallApi, "end" | "parts" | "segments" | "purge"> | undefined): CallRecordings;
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  const person = new TestPerson(["connectors", "conversation", "core"]);
  const backend = new TestBackend(person);
  const name = `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`;
  await runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const session = person.session(keys.activationKey);
    const opened = await keys.openSession(bytes(session.intent), bytes(session.sealedKeys), async () => person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const signer = coreSigner(cryptoModule, { environment: "local", name: TEST_SERVICE_KEY_NAME, seed: new Uint8Array(32).fill(7) });
    const client = new BackendClient({
      url: TEST_BACKEND_URL,
      account: encodeBase64url(person.account),
      signer,
      fetch: (input, init) => backend.handle(new Request(input, init)),
    });
    const reach = new SyloBackend(client, keys);
    expect(await reach.register(opened.intent)).toMatchObject({ ok: true });
    const puts: World["puts"] = [];
    const refusals: string[] = [];
    const logged: string[] = [];
    const backendOf: RecordingBackend = {
      putBlob: (intent, id, envelope) => {
        puts.push({ blob: id, envelope: envelope.slice() });
        const refused = refusals.shift();
        return refused === undefined ? reach.putBlob(intent, id, envelope) : Promise.resolve({ ok: false, status: 503, code: refused });
      },
    };
    const world: World = {
      person,
      backend,
      keys,
      pk: ok(person.chain.currentEpoch("conversation", Date.now())).pk,
      logged,
      puts,
      refusals,
      intent: opened.intent,
      recordings: (object) => {
        const host: RecordingsHost = {
          sql: state.storage.sql,
          phoneCall: () => object,
          keys,
          backend: backendOf,
          intent: () => Promise.resolve(world.intent),
          log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
        };
        return new CallRecordings(host);
      },
    };
    await use(world);
  });
}

/** The part a stored blob holds, opened with the conversation's key and then on the person's device. */
function openStored(world: World, blob: string): { readonly part: Uint8Array; readonly audio: Uint8Array; readonly segments: number } {
  const kept = world.backend.blobs.get(`${encodeBase64url(world.person.account)}/${blob}`);
  if (kept === undefined) {
    throw new Error("no such blob");
  }
  expect(kept.scope).toBe("conversation");
  const part = world.keys.open(partBlobContext(blob), kept.envelope);
  return ok(world.person.device.openRecordingPart({ chain: world.person.chain, scope: "conversation", call: CALL, part }));
}

// Each test seals and stores megabytes through the real core and the tests' backend: generous limits, for a machine running much else.
describe("a call's recording, taken and stored", { timeout: 30_000 }, () => {
  it("keeps the parts that check, refuses one whose length doesn't match, and stores the rest as blobs that open byte for byte", async () => {
    await inWorld(async (world) => {
      const good = sealPart(world.pk, 0, 400, [SEGMENT_BYTES, SEGMENT_BYTES, 16_000]);
      const short = sealPart(world.pk, 1, 13_000, [8000]);
      const lying = sealPart(world.pk, 2, 15_000, [SEGMENT_BYTES, 4000]);
      const object = objectWith([good, short, { ...lying, record: { ...lying.record, lengthMs: lying.record.lengthMs + 1000, segments: 2 } }]);
      const collected = await world.recordings(object).collect(CALL);

      expect(collected.refused).toBe(1);
      expect(collected.parts).toEqual([
        { id: good.record.id, blob: expect.any(String), scope: "conversation", offsetMs: 400, lengthMs: 11_000, stored: true },
        { id: short.record.id, blob: expect.any(String), scope: "conversation", offsetMs: 13_000, lengthMs: 500, stored: true },
      ]);
      expect(object.asked.at(0)).toBe("end");
      expect(object.asked.at(-1)).toBe("purge");
      expect(world.logged.some((line) => line.includes('"op":"refused"') && line.includes('"why":"length"'))).toBe(true);
      for (const [index, sealed] of [good, short].entries()) {
        const kept = collected.parts[index];
        if (kept === undefined) {
          throw new Error("a part is missing");
        }
        const opened = openStored(world, kept.blob);
        expect(opened.audio).toEqual(sealed.audio);
        expect(checkOpenedPart(kept, opened)).toBeUndefined();
      }
      expect(world.backend.blobs.size).toBe(2);
    });
  });

  it("refuses every part when they don't make a recording at all: out of order or overlapping", async () => {
    await inWorld(async (world) => {
      const first = sealPart(world.pk, 0, 0, [SEGMENT_BYTES]);
      const second = sealPart(world.pk, 1, 2000, [8000]);
      const object = objectWith([first, second]);
      const collected = await world.recordings(object).collect(CALL);
      expect(collected).toEqual({ parts: [], refused: 2 });
      expect(world.backend.blobs.size).toBe(0);
      expect(object.asked.at(-1)).toBe("purge");
    });
  });

  it("waits for an intent, then stores with the same bytes on every try, and takes a call only once", async () => {
    await inWorld(async (world) => {
      const part = sealPart(world.pk, 0, 0, [SEGMENT_BYTES, 1600]);
      world.intent = undefined;
      const object = objectWith([part]);
      const recordings = world.recordings(object);
      const waiting = await recordings.collect(CALL);
      expect(waiting.parts).toEqual([expect.objectContaining({ id: part.record.id, stored: false })]);
      expect(world.puts).toEqual([]);

      world.intent = world.keys.session();
      world.refusals.push("unreachable");
      await recordings.flush();
      expect(recordings.parts(CALL)[0]?.stored).toBe(false);
      await recordings.flush();
      expect(recordings.parts(CALL)[0]?.stored).toBe(true);
      expect(world.puts).toHaveLength(2);
      expect(world.puts[0]?.envelope).toEqual(world.puts[1]?.envelope);

      // After a restart the call's object is purged; taking the call again answers what is kept.
      const again = await world.recordings(object).collect(CALL);
      expect(again).toEqual({ parts: recordings.parts(CALL), refused: 0 });
      expect(world.puts).toHaveLength(2);
    });
  });

  it("keeps a part longer than one stored row in chunks", async () => {
    await inWorld(async (world) => {
      const long = sealPart(world.pk, 0, 0, new Array(16).fill(SEGMENT_BYTES));
      world.intent = undefined;
      const recordings = world.recordings(objectWith([long]));
      await recordings.collect(CALL);
      world.intent = world.keys.session();
      await recordings.flush();
      const [kept] = recordings.parts(CALL);
      expect(kept?.lengthMs).toBe(80_000);
      expect(openStored(world, kept?.blob ?? "").audio).toEqual(long.audio);
    });
  });

  it("gives up on a part the backend won't take, and lets a deleted call's parts go", async () => {
    await inWorld(async (world) => {
      const first = sealPart(world.pk, 0, 0, [8000]);
      const second = sealPart(world.pk, 1, 1000, [8000]);
      world.refusals.push("quota_exceeded");
      const recordings = world.recordings(objectWith([first, second]));
      const collected = await recordings.collect(CALL);
      expect(collected.parts).toEqual([expect.objectContaining({ id: second.record.id, stored: true })]);
      expect(world.logged.some((line) => line.includes('"outcome":"given_up"') && line.includes("quota_exceeded"))).toBe(true);
      const blob = collected.parts[0]?.blob;
      expect(recordings.forget(CALL)).toEqual([blob]);
      expect(recordings.parts(CALL)).toEqual([]);
    });
  });
});
