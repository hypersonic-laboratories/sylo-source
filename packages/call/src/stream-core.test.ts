// The call's stream with the real crypto core behind it, in Node: a recording sealed as the call's object seals it opens on a device byte for
// byte, and the per-message work, sealing included, stays flat and in proportion.

import { type BundleChain, type DevDevice, type RecordingPart, type Result, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, test } from "vitest";
import { checkOpenedPart, PART_KEM, partBytes } from "./contract.ts";
import { MULAW_SILENCE } from "./mulaw.ts";
import { CallStream, type SealedPiece, type SegmentSealer } from "./stream.ts";

const T0 = 1_790_000_000_000;
const CALL = "call-aaaaaaaaaaaaaaaa";
/** 20 ms of one track at 8 kHz. */
const FRAME = 160;
/**
 * The per-message work of the call's object, with real crypto behind it. Wall-clock ceilings on it (a p99, a mean) measured the runner's load, not the code (a shared CI
 * runner once measured 2.16 ms against a 2 ms bound), so what is held is relative, to numbers measured in the same run: a message costs no more at the end of the stream
 * than at its start (a copy of the whole buffer each message would grow with the stream), and a message that seals a segment costs no more than `SEALING_TIMES` a plain one
 * (a sealer that no longer batches seals each message; measured here, a sealing message is about 70 plain ones). The same ratio is bounded from below as well, `SEALING_AT_LEAST`:
 * sealing is fixed real crypto work timed in the same loop, so it is a yardstick that load moves with the plain messages, and a plain message that has become many times slower (a uniform
 * per-message cost, which the drift check cannot see) closes the gap between them.
 */
const DRIFT = 4;
const SEALING_TIMES = 1000;
const SEALING_AT_LEAST = 10;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

interface Person {
  readonly device: DevDevice;
  readonly chain: BundleChain;
  readonly pk: Uint8Array;
}

let person: Person;
let phoneCall: SyloCrypto;

beforeAll(async () => {
  const module = await loadModule();
  const crypto = SyloCrypto.instantiate(module, { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = ok(device.genesis({ at: T0, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const { chain } = ok(crypto.openChain({ heads: [genesis], pinned: null }));
  const epoch = ok(chain.currentEpoch("conversation", T0 + 1000));
  expect(epoch.kem).toBe(PART_KEM);
  person = { device, chain, pk: epoch.pk };
  phoneCall = SyloCrypto.instantiate(module, { environment: "local" });
});

function sealerOf(part: RecordingPart): SegmentSealer {
  return { seal: (audio) => ok(part.seal(audio)) };
}

/** A track's audio for frame `n`, different per track and frame. */
function frameAudio(track: "inbound" | "outbound", n: number): Uint8Array {
  return new Uint8Array(FRAME).map((_, index) => (track === "inbound" ? n * 13 + index : 200 - ((n * 5 + index) % 190)) & 0xff);
}

function media(track: "inbound" | "outbound", timestamp: number, audio: Uint8Array): string {
  return JSON.stringify({
    event: "media",
    stream_id: "stream-1",
    media: { track, chunk: "1", timestamp: String(timestamp), payload: Buffer.from(audio).toString("base64") },
  });
}

describe("a recording sealed by the call's stream", () => {
  test("opens on the person's device byte for byte, and matches the record that names it", () => {
    const begun = ok(phoneCall.beginRecordingPart({ kem: PART_KEM, pk: person.pk, call: CALL }));
    const stream = new CallStream({ sealer: sealerOf(begun.recordingPart) });
    const sealed: SealedPiece[] = [];
    const expected: number[] = [];
    for (let n = 0; n < 700; n++) {
      const inbound = frameAudio("inbound", n);
      const outbound = frameAudio("outbound", n);
      sealed.push(...stream.receive(media("inbound", n * 20, inbound), T0 + n * 20).sealed);
      sealed.push(...stream.receive(media("outbound", n * 20, outbound), T0 + n * 20).sealed);
      for (let index = 0; index < FRAME; index++) {
        expected.push(inbound[index] ?? MULAW_SILENCE, outbound[index] ?? MULAW_SILENCE);
      }
    }
    sealed.push(...stream.close());
    begun.recordingPart.drop();

    const bytes = partBytes(
      begun.header,
      sealed.map((piece) => piece.segment),
    );
    const opened = ok(person.device.openRecordingPart({ chain: person.chain, scope: "conversation", call: CALL, part: bytes }));
    expect(opened.audio).toEqual(Uint8Array.from(expected));
    expect(opened.segments).toBe(sealed.length);
    expect(checkOpenedPart({ id: encodeBase64url(begun.part), lengthMs: 14_000 }, opened)).toBeUndefined();
    expect(checkOpenedPart({ id: encodeBase64url(begun.part), lengthMs: 13_980 }, opened)).toBe("length");
  });

  test("costs no more per message at the end of the stream than at its start, and sealing a segment costs between 10 and 1000 plain messages, listen-in packets included", () => {
    const begun = ok(phoneCall.beginRecordingPart({ kem: PART_KEM, pk: person.pk, call: CALL }));
    const stream = new CallStream({ sealer: sealerOf(begun.recordingPart) });
    stream.listen(true);
    const messages: string[] = [];
    for (let n = 0; n < 3000; n++) {
      messages.push(media("inbound", n * 20, frameAudio("inbound", n)), media("outbound", n * 20, frameAudio("outbound", n)));
    }
    // A warm-up, so the timings are of compiled code: the first few hundred messages run before the engine optimises the handler.
    const warm = new CallStream({ sealer: sealerOf(ok(phoneCall.beginRecordingPart({ kem: PART_KEM, pk: person.pk, call: CALL })).recordingPart) });
    warm.listen(true);
    for (const [index, message] of messages.slice(0, 1000).entries()) {
      warm.receive(message, T0 + index * 10);
    }

    const took: number[] = [];
    const sealing: number[] = [];
    messages.forEach((message, index) => {
      const start = performance.now();
      const sealed = stream.receive(message, T0 + index * 10).sealed.length;
      (sealed > 0 ? sealing : took).push(performance.now() - start);
    });
    begun.recordingPart.drop();
    const median = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.POSITIVE_INFINITY;
    const window = Math.floor(took.length / 5);
    const first = median(took.slice(0, window));
    const last = median(took.slice(-window));
    const plain = median(took);
    expect(sealing).toHaveLength(12);
    expect(last / first, `the first fifth of the stream took ${first} ms a message, the last ${last} ms`).toBeLessThanOrEqual(DRIFT);
    const times = median(sealing) / plain;
    expect(times, `a plain message took ${plain} ms, a sealing one ${median(sealing)} ms`).toBeLessThanOrEqual(SEALING_TIMES);
    expect(
      times,
      `a plain message took ${plain} ms, a sealing one ${median(sealing)} ms: a plain one has grown towards the cost of sealing`,
    ).toBeGreaterThanOrEqual(SEALING_AT_LEAST);
  });
});
