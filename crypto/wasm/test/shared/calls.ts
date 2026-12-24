// Phone calls through the package's API, in whichever runtime imports this: a device signing a call's approval, a voice consent and a
// Transcendence envelope, the person's Sylo checking each and what the envelope covers, and a call's recording sealed part by part in one
// instance, as the call's own object seals it, and opened on the device for playback.

import { describe, expect, test } from "vitest";
import {
  type BundleChain,
  type CompiledModule,
  type DevDevice,
  type Result,
  SyloCrypto,
  SyloCryptoError,
  type TapeMap,
  type TapeValue,
} from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = T0 + HOUR;
const CALL = "call-Qx81";
const RUN = "run_call_9";
const encoder = new TextEncoder();
const PASSAGE = "The quick brown hedgehog curls up when the night is cold.";

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

interface Account {
  readonly crypto: SyloCrypto;
  readonly device: DevDevice;
  readonly chain: BundleChain;
  readonly account: Uint8Array;
  readonly head: Uint8Array;
}

async function newAccount(load: () => Promise<CompiledModule>): Promise<Account> {
  const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = ok(device.genesis({ at: T0, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const opened = ok(crypto.openChain({ heads: [genesis], pinned: null }));
  return { crypto, device, chain: opened.chain, account: opened.account, head: opened.head };
}

function callMembers(account: Uint8Array, changes: Readonly<Record<string, TapeValue>> = {}): TapeMap {
  return {
    kind: "call",
    account,
    run: RUN,
    idem: new Uint8Array(16).fill(7),
    connection: CALL,
    to: "+12025550142",
    name: "Luigi's Trattoria",
    topic: "A table for two",
    purpose: "Book a table for two at 8pm on Friday.",
    for: "Ana",
    line: "fixed",
    voice: "aster",
    voicemail: "standard",
    minutes: 10,
    hold: 5,
    record: true,
    ...changes,
  };
}

function callAction(crypto: SyloCrypto, account: Uint8Array, changes: Readonly<Record<string, TapeValue>> = {}): Uint8Array {
  return ok(crypto.encodeObject("action", callMembers(account, changes))).bytes;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function defineCallTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`phone calls in ${runtime}`, () => {
    test("a call's approval allows one use, by a presence key", async () => {
      const { crypto, device, chain, account: id, head } = await newAccount(load);
      const action = callAction(crypto, id);
      const approve = (count: number, role: "background" | "passcode"): Uint8Array => {
        const members = { account: id, bundle: head, action: ok(crypto.decodeObject("action", action)).id, count, nbf: NOW - 60_000, exp: NOW + HOUR };
        return ok(device.sign("approval", members, role)).signed;
      };
      const input = { action, call: CALL, run: RUN, now: NOW, used: 0, since: T0 };
      expect(ok(chain.verifyCallApproval({ ...input, approval: approve(1, "passcode") }))).toMatchObject({ role: "passcode", count: 1 });
      expect(chain.verifyCallApproval({ ...input, approval: approve(2, "passcode") })).toEqual({ ok: false, code: "wrong_action" });
      expect(chain.verifyCallApproval({ ...input, approval: approve(1, "background") })).toEqual({ ok: false, code: "wrong_key_role" });
      expect(chain.verifyCallApproval({ ...input, approval: approve(1, "passcode"), call: "call-other" })).toEqual({ ok: false, code: "wrong_action" });
    });

    test("a call speaks in any of the twelve voices or the person's, and a voice the core doesn't know is refused", async () => {
      const { crypto, device, chain, account: id, head } = await newAccount(load);
      for (const voice of ["aster", "hazel", "linden", "rowan", "robin", "finch", "sage", "cedar", "moss", "wren", "alder", "heron", "own"]) {
        expect(crypto.encodeObject("action", { ...callMembers(id), voice }).ok, voice).toBe(true);
      }
      // What a core before version 1.26 did with the eight it adds, it still does with any voice it doesn't know.
      for (const voice of ["Hazel", "maeve", "ember"]) {
        expect(crypto.encodeObject("action", { ...callMembers(id), voice }), voice).toEqual({ ok: false, code: "invalid_object" });
      }
      const action = callAction(crypto, id, { voice: "hazel" });
      const members = { account: id, bundle: head, action: ok(crypto.decodeObject("action", action)).id, count: 1, nbf: NOW - 60_000, exp: NOW + HOUR };
      const approval = ok(device.sign("approval", members, "passcode")).signed;
      const input = { approval, action, call: CALL, run: RUN, now: NOW, used: 0, since: T0 };
      expect(ok(chain.verifyCallApproval(input))).toMatchObject({ role: "passcode", count: 1 });
      const linden = callAction(crypto, id, { voice: "linden" });
      expect(chain.verifyCallApproval({ ...input, action: linden })).toEqual({ ok: false, code: "wrong_action" });
    });

    test("a voice consent names one recording and one passage, and the device's background key signs it", async () => {
      const { crypto, device, chain, account: id, head } = await newAccount(load);
      const take = encoder.encode("thirty seconds of the person reading the passage");
      const { members } = ok(crypto.consentMembers({ account: id, bundle: head, take, ms: 30_000, passage: PASSAGE, at: NOW }));
      const consent = ok(device.sign("voice-consent", members, "passcode")).signed;
      expect(ok(chain.verifyVoiceConsent({ consent, take, passage: PASSAGE, now: NOW }))).toMatchObject({ role: "passcode", at: NOW, ms: 30_000 });
      expect(chain.verifyVoiceConsent({ consent, take: encoder.encode("another"), passage: PASSAGE, now: NOW })).toEqual({ ok: false, code: "wrong_take" });
      expect(chain.verifyVoiceConsent({ consent, take, passage: "Another passage.", now: NOW })).toEqual({ ok: false, code: "wrong_take" });
      const background = ok(device.sign("voice-consent", members, "background")).signed;
      expect(ok(chain.verifyVoiceConsent({ consent: background, take, passage: PASSAGE, now: NOW }))).toMatchObject({
        role: "background",
        at: NOW,
        ms: 30_000,
      });
      expect(device.sign("voice-consent", { ...members, ms: 60_001 }, "passcode")).toEqual({ ok: false, code: "invalid_object" });
    });

    test("an envelope takes the defaults the person didn't choose, holds each cap, and covers a call within them", async () => {
      const { crypto, device, chain, account: id, head } = await newAccount(load);
      const envelope = (call: Readonly<Record<string, number | boolean>>, exp = NOW + 30 * DAY): Result<{ readonly signed: Uint8Array }> =>
        device.sign("transcendence", ok(crypto.envelopeMembers({ account: id, bundle: head, nbf: NOW, exp, call })).members, "passcode");
      const signed = ok(envelope({ minutes: 12 })).signed;
      expect(ok(chain.verifyEnvelope({ envelope: signed, now: NOW })).call).toEqual({ perDay: 3, minutes: 12, own: false, share: false });
      for (const call of [{ perDay: 0 }, { perDay: 11 }, { minutes: 0 }, { minutes: 16 }]) {
        expect(envelope(call)).toEqual({ ok: false, code: "invalid_object" });
      }
      expect(envelope({}, NOW + 90 * DAY).ok).toBe(true);
      expect(envelope({}, NOW + 90 * DAY + 1)).toEqual({ ok: false, code: "invalid_object" });
      expect(chain.verifyEnvelope({ envelope: signed, now: NOW + 30 * DAY })).toEqual({ ok: false, code: "expired" });

      const covers = (changes: Readonly<Record<string, TapeValue>>, used: number) =>
        chain.coversCall({ envelope: signed, action: callAction(crypto, id, changes), now: NOW, used });
      expect(covers({ minutes: 12 }, 2)).toMatchObject({ ok: true, covers: true, why: null });
      expect(covers({ minutes: 13 }, 0)).toMatchObject({ ok: true, covers: false, why: "minutes" });
      expect(covers({}, 3)).toMatchObject({ ok: true, covers: false, why: "per_day" });
      expect(covers({ voice: "own" }, 0)).toMatchObject({ ok: true, covers: false, why: "own" });
      expect(covers({ callback: "+447700900123" }, 0)).toMatchObject({ ok: true, covers: false, why: "share" });
      // A number the person allowed is never placed under an envelope, and that is named before any cap (rule 263).
      expect(covers({ line: "allowed" }, 0)).toMatchObject({ ok: true, covers: false, why: "line" });
      expect(covers({ line: "allowed", voice: "own" }, 3)).toMatchObject({ ok: true, covers: false, why: "line" });

      const background = device.sign(
        "transcendence",
        ok(crypto.envelopeMembers({ account: id, bundle: head, nbf: NOW, exp: NOW + DAY })).members,
        "background",
      );
      expect(chain.verifyEnvelope({ envelope: ok(background).signed, now: NOW })).toEqual({ ok: false, code: "wrong_key_role" });
    });

    test("a platform device's background key signs a consent but is never asked to sign an envelope", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
      const publicKey = async (): Promise<Uint8Array> => {
        const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
        return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
      };
      const phone = ok(
        crypto.createDevice({
          keys: [
            { role: "background", pk: await publicKey() },
            { role: "biometric", pk: await publicKey() },
          ],
        }),
      ).device;
      const id = new Uint8Array(32).fill(1);
      const members = ok(crypto.envelopeMembers({ account: id, bundle: id, nbf: NOW, exp: NOW + DAY })).members;
      expect(phone.prepare("transcendence", members, "background")).toEqual({ ok: false, code: "wrong_key_role" });
      expect(phone.prepare("transcendence", members, "biometric").ok).toBe(true);
      const consent = ok(crypto.consentMembers({ account: id, bundle: id, take: new Uint8Array(4), ms: 20_000, passage: PASSAGE, at: NOW })).members;
      expect(phone.prepare("voice-consent", consent, "background").ok).toBe(true);
    });

    test("a recording sealed segment by segment in the call's instance opens on the device, and segments out of place are refused", async () => {
      const { device, chain } = await newAccount(load);
      const phoneCall = SyloCrypto.instantiate(await load(), { environment: "local" });
      const epoch = ok(chain.currentEpoch("conversation", NOW));
      const { recordingPart, header, part } = ok(phoneCall.beginRecordingPart({ kem: epoch.kem, pk: epoch.pk, call: CALL }));
      const audio = [new Uint8Array(80_000).fill(1), new Uint8Array(80_000).fill(2), new Uint8Array(1_234).fill(3)];
      const segments = audio.map((stretch, index) => {
        const sealed = ok(recordingPart.seal(stretch));
        expect(sealed.index).toBe(index);
        return sealed.segment;
      });
      expect(recordingPart.seal(new Uint8Array(131_073))).toEqual({ ok: false, code: "invalid_object" });
      recordingPart.drop();
      expect(() => recordingPart.seal(new Uint8Array(1))).toThrow(SyloCryptoError);

      const open = (order: readonly number[], call = CALL) =>
        device.openRecordingPart({ chain, scope: "conversation", call, part: concat([header, ...order.map((n) => segments[n] ?? new Uint8Array())]) });
      const opened = ok(open([0, 1, 2]));
      expect(opened.audio).toEqual(concat(audio));
      expect(opened.part).toEqual(part);
      expect(opened.segments).toBe(3);
      expect(open([0, 2, 1])).toEqual({ ok: false, code: "out_of_order" });
      expect(open([1])).toEqual({ ok: false, code: "out_of_order" });
      expect(open([0], "call-other")).toEqual({ ok: false, code: "wrong_context" });
      expect(device.openRecordingPart({ chain, scope: "core", call: CALL, part: concat([header, ...segments]) })).toEqual({
        ok: false,
        code: "wrong_recipient",
      });

      const next = ok(phoneCall.beginRecordingPart({ kem: epoch.kem, pk: epoch.pk, call: CALL }));
      expect(next.part).not.toEqual(part);
      const foreign = ok(next.recordingPart.seal(audio[1] ?? new Uint8Array(1))).segment;
      const mixed = concat([header, segments[0] ?? new Uint8Array(), foreign]);
      expect(device.openRecordingPart({ chain, scope: "conversation", call: CALL, part: mixed })).toEqual({ ok: false, code: "wrong_part" });
      expect(phoneCall.beginRecordingPart({ kem: epoch.kem, pk: epoch.pk, call: "call 7" })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("your Sylo cuts a part under a live intent into parts the device opens to the same audio, and none without one", async () => {
      const { crypto, device, chain, account: id, head } = await newAccount(load);
      const epoch = ok(chain.currentEpoch("conversation", NOW));
      const { recordingPart, header, part } = ok(crypto.beginRecordingPart({ kem: epoch.kem, pk: epoch.pk, call: CALL }));
      const audio = [new Uint8Array(80_000).fill(1), new Uint8Array(80_000).fill(2), new Uint8Array(1_234).fill(3)];
      const whole = concat([header, ...audio.map((stretch) => ok(recordingPart.seal(stretch)).segment)]);

      const activation = crypto.createActivation();
      const cut = (at: number, first: number) =>
        activation.cutRecordingPart({ chain, call: CALL, part, head: whole.subarray(0, 4096), data: whole.subarray(at), first, most: 2, now: NOW });
      expect(cut(0, 0)).toEqual({ ok: false, code: "wrong_recipient" });
      const scopes = ["conversation", "core"].map((scope) => ({ scope, epoch: 1 }));
      const members = { kind: "session", account: id, bundle: head, scopes, nbf: NOW, exp: NOW + HOUR, reads: 10, aud: activation.id };
      const intent = ok(device.sign("intent", members, "background")).signed;
      const { sealed } = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent }));
      ok(activation.openIntentKeys({ chain, intent, now: NOW, sealed }));

      const one = ok(cut(0, 0));
      const two = ok(cut(one.used, one.segments));
      expect([one.segments, two.segments, one.used + two.used]).toEqual([2, 1, whole.length]);
      const opened = [one, two].map((made) => ok(device.openRecordingPart({ chain, scope: "conversation", call: CALL, part: made.bytes })));
      expect(opened.map((each) => each.part)).toEqual([one.part, two.part]);
      expect(concat(opened.map((each) => each.audio))).toEqual(concat(audio));
      expect(cut(one.used, one.segments + 1)).toEqual({ ok: false, code: "out_of_order" });
    });
  });
}
