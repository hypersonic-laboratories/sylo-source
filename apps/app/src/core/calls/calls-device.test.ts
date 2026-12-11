// This device's part in phone calls against the real crypto core: the voice consent and the Transcendence envelope it signs verify as the
// person's Sylo checks them, and a kept call's recording parts, sealed as the line's sealer seals them and stored as the person's Sylo stores
// them (each in an authenticated `conversation` blob envelope), open here and are checked against the call record before any audio is kept.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { CallPart } from "@sylo/protocol/client/call";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { DEFAULT_CALL_CAPS, ENVELOPE_MS } from "./device.ts";
import { openRecording, PART_BYTES_PER_MS, partBlobContext, type RecordingSource } from "./recording.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const PASSAGE = "Hi, it's me. I'm calling about the appointment next Thursday.";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

async function opened() {
  const store = memoryStore();
  const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
  const checker = await crypto();
  const chain = checker.openChain({ heads: [device.genesis], pinned: null });
  if (!chain.ok) {
    throw new Error(chain.code);
  }
  return { device, checker, chain: chain.chain, store };
}

/**
 * A blob envelope as the person's Sylo seals one, authenticated to `conversation` under the blob's context: sealed here by the same account's
 * keys (the device's own file, in another instance of the core), since a test has no Sylo of its own.
 */
async function sealBlob(
  store: DeviceStore,
  checker: SyloCrypto,
  chain: ReturnType<SyloCrypto["openChain"]>,
  blob: string,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const kept = JSON.parse((await store.get("sylo.device")) ?? "{}") as { file: string };
  const imported = checker.importDevDevice(decodeBase64url(kept.file) ?? new Uint8Array());
  if (!imported.ok || !chain.ok) {
    throw new Error("no device to seal with");
  }
  const sealed = imported.device.seal({ chain: chain.chain, scope: "conversation", ctx: partBlobContext(blob), plaintext: bytes, now: NOW });
  if (!sealed.ok) {
    throw new Error(sealed.code);
  }
  return sealed.envelope;
}

/** A part sealed to the account's `conversation` scope as the line's sealer seals it: the header, then each segment's bytes. */
function sealPart(checker: SyloCrypto, scope: { kem: number; pk: Uint8Array }, call: string, audio: Uint8Array): { id: string; bytes: Uint8Array } {
  const begun = checker.beginRecordingPart({ kem: scope.kem, pk: scope.pk, call });
  if (!begun.ok) {
    throw new Error(begun.code);
  }
  const pieces = [begun.header];
  for (let at = 0; at < audio.length; at += 80_000) {
    const sealed = begun.recordingPart.seal(audio.subarray(at, at + 80_000));
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    pieces.push(sealed.segment);
  }
  const bytes = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.length;
  }
  return { id: encodeBase64url(begun.part), bytes };
}

describe("this device's part in phone calls", () => {
  it("signs a voice consent over the take with the background key, which the person's Sylo verifies", async () => {
    const { device, chain } = await opened();
    const take = new Uint8Array(4000).fill(3);
    const signed = await device.calls(async () => ({ ok: false, code: "unused" })).signVoiceConsent({ bytes: take, ms: 31_000, passage: PASSAGE });
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    const consent = decodeBase64url(signed.signed) ?? new Uint8Array();
    const verified = chain.verifyVoiceConsent({ consent, take, passage: PASSAGE, now: NOW });
    expect(verified.ok && [verified.ms, verified.role]).toEqual([31_000, "background"]);
    // another take, or another passage, is not the one agreed to
    expect(chain.verifyVoiceConsent({ consent, take: new Uint8Array(4000), passage: PASSAGE, now: NOW })).toMatchObject({ ok: false, code: "wrong_take" });
  });

  it("refuses to sign a consent for a take outside 10 to 60 seconds", async () => {
    const { device } = await opened();
    const calls = device.calls(async () => ({ ok: false, code: "unused" }));
    expect(await calls.signVoiceConsent({ bytes: new Uint8Array(10), ms: 9_000, passage: PASSAGE })).toEqual({ ok: false, reason: "refused" });
  });

  it("signs the envelope with its caps for 90 days, which verifies with the same caps", async () => {
    const { device, chain } = await opened();
    const calls = device.calls(async () => ({ ok: false, code: "unused" }));
    const signed = await calls.signEnvelope(DEFAULT_CALL_CAPS);
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    const verified = chain.verifyEnvelope({ envelope: decodeBase64url(signed.signed) ?? new Uint8Array(), now: NOW });
    expect(verified.ok && [verified.call, verified.exp - verified.nbf]).toEqual([DEFAULT_CALL_CAPS, ENVELOPE_MS]);
    const wider = await calls.signEnvelope({ perDay: 10, minutes: 15, own: true, share: true });
    const read = wider.ok ? chain.verifyEnvelope({ envelope: decodeBase64url(wider.signed) ?? new Uint8Array(), now: NOW }) : undefined;
    expect(read?.ok && read.call).toEqual({ perDay: 10, minutes: 15, own: true, share: true });
    expect(await calls.signEnvelope({ perDay: 11, minutes: 10, own: false, share: false })).toEqual({ ok: false, reason: "refused" });
  });

  it("opens a call's parts from their blob envelopes, laid out by the record, and checks each against it", async () => {
    const { device, checker, chain, store } = await opened();
    const scope = chain.last().scopes.find((each) => each.scope === "conversation");
    if (scope === undefined) {
      throw new Error("no conversation scope");
    }
    const keys = checker.openChain({ heads: [device.genesis], pinned: null });
    const first = sealPart(checker, scope, "call-1", new Uint8Array(6000 * PART_BYTES_PER_MS).fill(0x10));
    const second = sealPart(checker, scope, "call-1", new Uint8Array(2000 * PART_BYTES_PER_MS).fill(0x20));
    const other = sealPart(checker, scope, "call-2", new Uint8Array(1000 * PART_BYTES_PER_MS).fill(0x30));
    const blobs = new Map([
      ["b1", await sealBlob(store, checker, keys, "b1", first.bytes)],
      ["b2", await sealBlob(store, checker, keys, "b2", second.bytes)],
      ["b3", await sealBlob(store, checker, keys, "b3", other.bytes)],
      // a part's bytes as they are, not in a blob envelope: the store would never hold that
      ["raw", first.bytes],
      // the right envelope under another blob's id
      ["moved", await sealBlob(store, checker, keys, "b1", first.bytes)],
    ]);
    const source: RecordingSource = device.calls(async (blob) => {
      const bytes = blobs.get(blob);
      return bytes === undefined ? { ok: false, code: "blob_not_found" } : { ok: true, bytes };
    }).recording;
    const part = (id: string, blob: string, offsetMs: number, lengthMs: number): CallPart => ({ id, blob, scope: "conversation", offsetMs, lengthMs });

    const good = await openRecording(source, "call-1", [part(first.id, "b1", 0, 6000), part(second.id, "b2", 8000, 2000)]);
    expect(good.ok && good.recording.missing).toBe(0);
    expect(good.ok && good.recording.parts.map((each) => [each.audio.length, each.audio[0]])).toEqual([
      [6000 * PART_BYTES_PER_MS, 0x10],
      [2000 * PART_BYTES_PER_MS, 0x20],
    ]);

    // each alone, as a record names a part once
    const problemOf = async (one: CallPart) => {
      const read = await openRecording(source, "call-1", [one]);
      return read.ok ? read.recording.parts[0]?.problem : read.refusal;
    };
    expect(await problemOf(part(first.id, "b9", 0, 6000))).toBe("unread");
    expect(await problemOf(part(first.id, "raw", 0, 6000))).toBe("unsealed");
    expect(await problemOf(part(first.id, "moved", 0, 6000))).toBe("unsealed");
    expect(await problemOf(part("not-the-part", "b1", 0, 6000))).toBe("wrong_part");
    expect(await problemOf(part(other.id, "b3", 0, 1000))).toBe("unopened");
    // a record that says the part runs longer, or shorter, than it does: neither is played
    expect(await problemOf(part(second.id, "b2", 0, 9000))).toBe("length");
    expect(await problemOf(part(first.id, "b1", 0, 5000))).toBe("length");
    // one part that doesn't open leaves the rest to play, its place as silence
    const mixed = await openRecording(source, "call-1", [part(first.id, "b1", 0, 6000), part(second.id, "b9", 8000, 2000)]);
    expect(mixed.ok && [mixed.recording.missing, mixed.recording.parts[0]?.audio.length]).toEqual([1, 6000 * PART_BYTES_PER_MS]);
  });

  it("opens nothing for a record whose parts overlap, repeat or are none", async () => {
    const { device } = await opened();
    const source = device.calls(async () => ({ ok: false, code: "unused" })).recording;
    const part = (id: string, offsetMs: number): CallPart => ({ id, blob: "b", scope: "conversation", offsetMs, lengthMs: 2000 });
    expect(await openRecording(source, "call-1", [])).toEqual({ ok: false, refusal: "none" });
    expect(await openRecording(source, "call-1", [part("a", 0), part("b", 1000)])).toEqual({ ok: false, refusal: "invalid" });
    expect(await openRecording(source, "call-1", [part("a", 0), part("a", 5000)])).toEqual({ ok: false, refusal: "invalid" });
  });
});
