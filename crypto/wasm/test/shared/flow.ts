// The whole flow through the package's API, in whichever runtime imports this: a dev device makes an account, your Sylo's object takes a
// session's keys, both sides read what the other sealed, and the backend checks every request that carries them.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type DevDevice, type Result, SyloCrypto, SyloCryptoError, type TapeMap } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function account(crypto: SyloCrypto, at = T0): { device: DevDevice; head: Uint8Array; chain: BundleChain; id: Uint8Array } {
  const device = crypto.createDevDevice();
  const epochs = ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1, from: at }));
  const { head } = ok(device.genesis({ at, epochs }));
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  return { device, head, chain: opened.chain, id: opened.account };
}

export function defineFlowTests(runtime: string, release: () => Promise<CompiledModule>): void {
  describe(`a dev account, your Sylo and the backend, in ${runtime}`, () => {
    test("a session's keys reach your Sylo's activation, and both sides read what the other sealed", async () => {
      const module = await release();
      const deviceSide = SyloCrypto.instantiate(module, { environment: "staging" });
      const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, head, chain: deviceChain, id } = account(deviceSide);
      const chain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
      const activation = sylo.createActivation();
      const scopes = [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ];
      const members = { kind: "session", account: id, bundle: deviceChain.last().head, scopes, nbf: T0, exp: T0 + HOUR, reads: 100, aud: activation.id };
      const intent = ok(device.sign("intent", members, "background")).signed;
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      const opened = ok(activation.openIntentKeys({ chain, intent, now: T0 + 1, sealed }));
      expect(opened).toMatchObject({ kind: "session", role: "background", released: scopes });
      expect(activation.scopes()).toEqual(scopes);

      const ctx = { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 };
      const record = ok(activation.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("likes tea"), now: T0 + 2 })).envelope;
      expect(decoder.decode(ok(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + 2 })).plaintext)).toBe("likes tea");
      expect(ok(device.open({ chain: deviceChain, scope: "core", ctx, envelope: record, authenticated: true })).authenticated).toBe(true);
      const written = ok(
        device.seal({ chain: deviceChain, scope: "conversation", ctx: { ...ctx, scope: "conversation" }, plaintext: encoder.encode("hi"), now: T0 + 3 }),
      ).envelope;
      expect(
        decoder.decode(ok(activation.open({ chain, scope: "conversation", ctx: { ...ctx, scope: "conversation" }, envelope: written, now: T0 + 3 })).plaintext),
      ).toBe("hi");

      expect(activation.open({ chain, scope: "conversation", ctx, envelope: record, now: T0 + 2 })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(activation.open({ chain, scope: "core", ctx: { ...ctx, version: 2 }, envelope: record, now: T0 + 2 })).toEqual({
        ok: false,
        code: "wrong_context",
      });
      const files = { use: "record", scope: "files", kind: "doc", id: "d1", version: 1 };
      expect(activation.seal({ chain, scope: "files", ctx: files, plaintext: encoder.encode("x"), now: T0 + 2 })).toEqual({
        ok: false,
        code: "scope_not_granted",
      });
      const waiting = ok(chain.sealToCurrent({ scope: "files", ctx: files, plaintext: encoder.encode("x"), now: T0 + 2 })).envelope;
      expect(device.open({ chain: deviceChain, scope: "files", ctx: files, envelope: waiting, authenticated: true })).toEqual({
        ok: false,
        code: "not_authenticated",
      });

      activation.dropIntent(ok(sylo.decodeObject("intent", intent)).id);
      expect(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + 2 })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(() => activation.open({ chain: deviceChain, scope: "core", ctx, envelope: record, now: T0 + 2 })).toThrow(SyloCryptoError);
    });

    test("the backend checks a device's request proof, a session intent, and your Sylo's activation request", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const digest = crypto.requestDigest({ method: "POST", target: "/v1/changesets", body: encoder.encode("{}") });
      const proof = ok(device.sign("request-proof", { account: id, bundle: chain.last().head, request: digest, at: T0 }, "background")).signed;
      expect(chain.verifyRequestProof({ proof, request: digest, presence: false })).toMatchObject({ ok: true, device: device.info().id, at: T0 });
      expect(chain.verifyRequestProof({ proof, request: digest, presence: true })).toEqual({ ok: false, code: "wrong_key_role" });

      const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
      const activation = sylo.createActivation();
      const members = {
        kind: "session",
        account: id,
        bundle: chain.last().head,
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: T0,
        exp: T0 + HOUR,
        reads: 10,
        aud: activation.id,
      };
      const intent = ok(device.sign("intent", members, "background")).signed;
      const reader = ok(chain.verifyIntent({ intent, now: T0 + 1, as: "reader", cancelled: [] }));
      const nonce = new Uint8Array(16).fill(3);
      const request = activation.signRequest({ account: id, intent: reader.id, request: digest, at: T0, nonce });
      expect(chain.verifyActivationRequest({ intent, activation: activation.keyObject, proof: request, request: digest })).toEqual({
        ok: true,
        activation: activation.id,
        at: T0,
        nonce,
      });
      const stranger = sylo.createActivation();
      const forged = stranger.signRequest({ account: id, intent: reader.id, request: digest, at: T0, nonce });
      expect(chain.verifyActivationRequest({ intent, activation: stranger.keyObject, proof: forged, request: digest })).toEqual({
        ok: false,
        code: "wrong_audience",
      });

      const entry = ok(
        chain.sealLogEntry({
          entry: { event: "read", intent: reader.id, items: [{ scope: "core", kind: "memory", id: "m1", version: 1 }] },
          at: T0,
          now: T0 + 1,
        }),
      );
      const log = { use: "unlock-log", account: id };
      expect(device.open({ chain, scope: "core", ctx: log, envelope: entry.envelope, authenticated: false })).toMatchObject({ ok: true, authenticated: false });
      expect(chain.sealLogEntry({ entry: { event: "release", receipt: new Uint8Array(1) }, at: T0, now: T0 - 1 })).toEqual({
        ok: false,
        code: "log_unavailable",
      });
    });

    test("a production instance refuses a dev device's chain, through either call, and the other environments take it", async () => {
      const module = await release();
      const { head } = account(SyloCrypto.instantiate(module, { environment: "staging" }));
      const production = SyloCrypto.instantiate(module, { environment: "production" });
      expect(production.verifyBundle({ heads: [head], pinned: null })).toEqual({ ok: false, code: "dev_device" });
      expect(production.openChain({ heads: [head], pinned: null })).toEqual({ ok: false, code: "dev_device" });
      for (const environment of ["local", "preview", "staging"] as const) {
        expect(SyloCrypto.instantiate(module, { environment }).openChain({ heads: [head], pinned: null })).toMatchObject({ ok: true, seq: 0 });
      }
    });

    test("a dev device won't sign a head that hides its mark, so production never takes its chain", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, chain } = account(crypto);
      const entry = device.deviceEntry();
      const { dev: _, ...undeclared } = entry;
      const next = (devices: readonly (typeof entry)[]) => ({
        seq: 1,
        account: chain.last().account,
        prev: chain.last().head,
        at: T0 + 1,
        devices,
        scopes: [device.epochEntry({ scope: "core", epoch: 1, from: T0 })],
      });
      // The attack: the device's entry without `dev`, signed as a head, made a chain production took.
      expect(() => device.signHead(next([undeclared]))).toThrow(SyloCryptoError);
      expect(() => device.signHead(next([]))).toThrow(SyloCryptoError);
      const marked = ok(device.signHead(next([entry]))).head;
      ok(chain.extend(marked));
      const production = SyloCrypto.instantiate(module, { environment: "production" });
      expect(production.openChain({ heads: [account(crypto).head], pinned: null })).toEqual({ ok: false, code: "dev_device" });
    });

    test("your Sylo stops using a session's keys at its exp, forgets them, and drops what a cancel names", async () => {
      const crypto = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const activation = crypto.createActivation();
      const scopes = [{ scope: "core", epoch: 1 }];
      const session = { kind: "session", account: id, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, aud: activation.id };
      const intent = ok(device.sign("intent", session, "background")).signed;
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      ok(activation.openIntentKeys({ chain, intent, now: T0 + 1, sealed }));
      const ctx = { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 };
      const record = ok(activation.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("x"), now: T0 + 2 })).envelope;
      expect(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + HOUR - 1 }).ok).toBe(true);
      expect(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + HOUR })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(activation.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("x"), now: T0 + HOUR })).toEqual({ ok: false, code: "scope_not_granted" });
      activation.forget({ chain, now: T0 + HOUR });
      expect(activation.scopes()).toEqual([]);
      activation.dropRoutine("AAECAwQFBgcICQoLDA0ODw");
      activation.dropTask("t_1");
    });

    test("the use key of each use of an approval comes from the core", async () => {
      const crypto = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const idem = new Uint8Array(16).fill(3);
      expect(crypto.useKey(idem, 1)).toHaveLength(32);
      expect(crypto.useKey(idem, 1)).toEqual(crypto.useKey(idem, 1));
      expect(crypto.useKey(idem, 2)).not.toEqual(crypto.useKey(idem, 1));
      for (const n of [0, 101]) {
        expect(() => crypto.useKey(idem, n)).toThrow(new SyloCryptoError("idem is 16 bytes and n from 1 to 100"));
      }
    });

    test("a dev device's file holds it, and nothing else reads as one", async () => {
      const crypto = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const file = device.export();
      const back = ok(crypto.importDevDevice(file)).device;
      expect(back.info()).toEqual(device.info());
      const cancel = ok(back.sign("cancel", { account: id, bundle: chain.last().head, routine: "AAECAwQFBgcICQoLDA0ODw", at: T0 }, "background")).signed;
      expect(chain.verifyCancel(cancel)).toMatchObject({ ok: true, names: "routine", role: "background" });
      expect(() => crypto.importDevDevice(file.subarray(1))).not.toThrow();
      expect(crypto.importDevDevice(file.subarray(1))).toEqual({ ok: false, code: "invalid_object" });
    });

    test("a routine's deposit, released by the key-release Worker, reaches your Sylo and binds its requests", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, head, chain, id } = account(crypto);
      const workerSide = SyloCrypto.instantiate(module, { environment: "staging" });
      const worker = workerSide.importKeyRelease(new Uint8Array(32).fill(7));
      const workerChain = ok(workerSide.openChain({ heads: [head], pinned: null })).chain;
      const routine = {
        kind: "routine",
        account: id,
        bundle: chain.last().head,
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: T0,
        exp: T0 + 86_400_000,
        reads: 10,
        routine: "AAECAwQFBgcICQoLDA0ODw",
        schedule: { every: "weekday" },
        releases: 5,
      };
      const background = ok(device.sign("intent", routine, "background")).signed;
      expect(chain.verifyIntent({ intent: background, now: T0 + 1, as: "background", cancelled: [] })).toEqual({ ok: false, code: "wrong_key_role" });
      const intent = ok(device.sign("intent", routine, "passcode")).signed;
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
      expect(ok(worker.openDeposit({ chain: workerChain, intent, now: T0 + 1, deposit, cancelled: [] }))).toMatchObject({
        scopes: [{ scope: "core", epoch: 1 }],
      });
      const opened = ok(worker.redeem({ chain: workerChain, intent, now: T0 + 1, deposit, cancelled: [] }));
      expect(opened).toMatchObject({ kind: "routine", role: "passcode", releasable: [{ scope: "core", epoch: 1 }] });
      expect(worker.openDeposit({ chain: workerChain, intent, now: T0 + 1, deposit, cancelled: [{ routine: routine.routine }] })).toEqual({
        ok: false,
        code: "cancelled",
      });

      const syloSide = SyloCrypto.instantiate(module, { environment: "staging" });
      const syloChain = ok(syloSide.openChain({ heads: [head], pinned: null })).chain;
      const activation = syloSide.createActivation();
      const released = ok(
        worker.release({
          chain: workerChain,
          intent,
          now: T0 + 2,
          deposit,
          cancelled: [],
          activationKey: activation.keyObject,
          seq: 1,
          scopes: opened.releasable,
          due: T0 + 1,
        }),
      );
      expect(
        ok(activation.openRelease({ chain: syloChain, keyreleasePk: worker.signPk, receipt: released.receipt, intent, release: released.release })).released,
      ).toEqual([{ scope: "core", epoch: 1 }]);
      expect(syloChain.verifyReceipt({ keyreleasePk: worker.signPk, receipt: released.receipt })).toMatchObject({ ok: true, seq: 1 });
      const ctx = { use: "record", scope: "core", kind: "brief", id: "b1", version: 1 };
      const record = ok(activation.seal({ chain: syloChain, scope: "core", ctx, plaintext: encoder.encode("weather"), now: T0 + 3 })).envelope;
      expect(decoder.decode(ok(device.open({ chain, scope: "core", ctx, envelope: record, authenticated: true })).plaintext)).toBe("weather");

      const digest = crypto.requestDigest({ method: "GET", target: "/v1/records/core/brief/b1", body: new Uint8Array() });
      const reader = ok(chain.verifyIntent({ intent, now: T0 + 1, as: "reader", cancelled: [] }));
      const nonce = new Uint8Array(16).fill(5);
      const request = activation.signRequest({ account: id, intent: reader.id, request: digest, at: T0, nonce });
      const bound = { receipt: released.receipt, keyreleasePk: worker.signPk };
      expect(chain.verifyActivationRequest({ intent, activation: activation.keyObject, proof: request, request: digest, receipt: bound })).toMatchObject({
        ok: true,
      });
      expect(chain.verifyActivationRequest({ intent, activation: activation.keyObject, proof: request, request: digest })).toEqual({
        ok: false,
        code: "wrong_audience",
      });
      // Each release redeems again: a cancel since the last one stops the next, whatever an earlier redemption gave.
      const next = {
        chain: workerChain,
        intent,
        now: T0 + 3,
        deposit,
        cancelled: [],
        activationKey: activation.keyObject,
        seq: 2,
        scopes: opened.releasable,
        due: T0 + 2,
      };
      expect(worker.release({ ...next, cancelled: [{ routine: routine.routine }] })).toEqual({ ok: false, code: "cancelled" });
      expect(worker.release({ ...next, prev: ok(syloChain.verifyReceipt({ keyreleasePk: worker.signPk, receipt: released.receipt })).id })).toMatchObject({
        ok: true,
      });
    });

    test("a look routine, by either name, is signed by the background key and redeemed by the key-release Worker, and any other routine still needs a presence key", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, head, chain, id } = account(crypto);
      const workerSide = SyloCrypto.instantiate(module, { environment: "staging" });
      const worker = workerSide.importKeyRelease(new Uint8Array(32).fill(7));
      const workerChain = ok(workerSide.openChain({ heads: [head], pinned: null })).chain;
      const routine = {
        kind: "routine",
        account: id,
        bundle: chain.last().head,
        scopes: [{ scope: "core", epoch: 1 }],
        nbf: T0,
        exp: T0 + 86_400_000,
        reads: 10,
        routine: "AAECAwQFBgcICQoLDA0ODw",
        schedule: { every: "weekday" },
        releases: 5,
      };
      const look = { ...routine, ext: { "!look": true } };
      const intent = ok(device.sign("intent", look, "background")).signed;
      expect(ok(chain.verifyIntent({ intent, now: T0 + 1, as: "background", cancelled: [] }))).toMatchObject({ kind: "routine", role: "background" });
      expect(ok(device.sign("intent", look, "passcode")).signed).toBeInstanceOf(Uint8Array);
      // The earlier name of the same marker is accepted as before.
      for (const ext of [{ "!check-in": true }, { "!look": true, "!check-in": true }]) {
        const named = ok(device.sign("intent", { ...routine, ext }, "background")).signed;
        expect(ok(chain.verifyIntent({ intent: named, now: T0 + 1, as: "background", cancelled: [] }))).toMatchObject({ kind: "routine", role: "background" });
      }
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent })).deposit;
      const opened = ok(worker.redeem({ chain: workerChain, intent, now: T0 + 1, deposit, cancelled: [] }));
      expect(opened).toMatchObject({ kind: "routine", role: "background", releasable: [{ scope: "core", epoch: 1 }] });
      // The same routine without the extension is a presence key's alone, and the extension on anything wider is no routine at all.
      const plain = ok(device.sign("intent", routine, "background")).signed;
      expect(chain.verifyIntent({ intent: plain, now: T0 + 1, as: "background", cancelled: [] })).toEqual({ ok: false, code: "wrong_key_role" });
      for (const wider of [
        { ...look, scopes: [{ scope: "files", epoch: 1 }] },
        { ...look, ext: { "!look": true, allow: new Uint8Array(32).fill(7) } },
        { ...look, ext: { "!look": false } },
        { ...look, ext: { "!look": true, "!check-in": false } },
        { ...look, ext: { "!check-in": true, allow: new Uint8Array(32).fill(7) } },
        { ...look, ext: { "!check-in": false } },
      ]) {
        expect(device.sign("intent", wider, "background")).toEqual({ ok: false, code: "invalid_object" });
      }
    });

    test("a renewal's release opens only with the intent it renews, and a cancel of that routine drops its keys", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const scopes = [{ scope: "core", epoch: 1 }];
      const base = { account: id, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + 86_400_000 };
      const routineId = "AAECAwQFBgcICQoLDA0ODw";
      const routine = ok(
        device.sign("intent", { ...base, kind: "routine", reads: 10, routine: routineId, schedule: { every: "weekday" }, releases: 5 }, "passcode"),
      ).signed;
      const parentId = ok(crypto.decodeObject("intent", routine)).id;
      const renewal = ok(device.sign("intent", { ...base, kind: "renewal", parent: parentId }, "background")).signed;
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent: renewal })).deposit;
      const activation = crypto.createActivation();
      const redemption = { chain, intent: renewal, parent: routine, now: T0 + 1, deposit, cancelled: [] };
      const { receipt, release: sealed } = ok(worker.release({ ...redemption, activationKey: activation.keyObject, seq: 1, scopes, due: T0 }));
      const opening = { chain, keyreleasePk: worker.signPk, receipt, intent: renewal, release: sealed };
      expect(activation.openRelease(opening)).toEqual({ ok: false, code: "wrong_parent" });
      expect(activation.openRelease({ ...opening, parent: renewal })).toEqual({ ok: false, code: "wrong_parent" });
      expect(ok(activation.openRelease({ ...opening, parent: routine })).released).toEqual(scopes);
      const ctx = { use: "record", scope: "core", kind: "brief", id: "b1", version: 1 };
      const record = ok(activation.seal({ chain, scope: "core", ctx, plaintext: encoder.encode("x"), now: T0 + 2 })).envelope;
      activation.dropTask(routineId);
      expect(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + 3 }).ok).toBe(true);
      activation.dropRoutine(routineId);
      expect(activation.scopes()).toEqual([]);
      expect(activation.open({ chain, scope: "core", ctx, envelope: record, now: T0 + 3 })).toEqual({ ok: false, code: "wrong_recipient" });
    });

    test("recovery words open the ARK wrap on a new device, and a device's log entry carries a pin that counts", async () => {
      const crypto = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const { words, wrap } = device.recovery(chain);
      expect(words.split(" ")).toHaveLength(24);
      const recovered = ok(crypto.recoverDevDevice({ chain, words, wrap })).device;
      expect(recovered.info().identity).toEqual(device.info().identity);
      expect(recovered.info().id).not.toEqual(device.info().id);
      const swapped = words.split(" ");
      [swapped[0], swapped[1]] = [swapped[1] ?? "", swapped[0] ?? ""];
      expect(crypto.recoverDevDevice({ chain, words: swapped.join(" "), wrap }).ok).toBe(false);
      expect(crypto.recoverDevDevice({ chain, words: words.split(" ").slice(1).join(" "), wrap })).toEqual({ ok: false, code: "wrong_word_count" });

      const entry = ok(
        device.logEntry({ chain, intent: encoder.encode("an intent"), at: T0, now: T0 + 1, pin: { seq: 3, hash: new Uint8Array(32).fill(9) } }),
      ).envelope;
      const opened = ok(device.open({ chain, scope: "core", ctx: { use: "unlock-log", account: id }, envelope: entry, authenticated: true }));
      const body = ok(crypto.decodeObject("unlock-log-entry", opened.plaintext)).object;
      const pin = body.pin as { readonly seq: number; readonly hash: Uint8Array; readonly by: Uint8Array; readonly sig: Uint8Array };
      expect(chain.logPinSigned(pin)).toEqual({ signed: true, current: true, device: device.info().id });
      expect(chain.logPinSigned({ ...pin, seq: 4 })).toEqual({ signed: false, current: false, device: null });
    });

    test("an epoch added later: your Sylo re-wraps what it reads into it, and forgets the old one once a head drops it", async () => {
      const module = await release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const activation = crypto.createActivation();
      const later = T0 + HOUR;
      const scopes = (epochs: readonly number[]) => epochs.map((epoch) => ({ scope: "core", epoch }));
      const old = ok(
        device.seal({ chain, scope: "core", ctx: { use: "record", scope: "core", kind: "k", id: "a", version: 1 }, plaintext: encoder.encode("old"), now: T0 }),
      ).envelope;
      // the backend's log entry, sealed to the same epoch, which is never re-wrapped (backend API spec, rule 67)
      const logged = ok(chain.sealLogEntry({ entry: { event: "release", receipt: encoder.encode("a receipt") }, at: T0, now: T0 })).envelope;

      const last = chain.last();
      const epochEntry = (scope: string, epoch: number, from: number) => device.epochEntry({ scope, epoch, from });
      const body = (seq: number, prev: Uint8Array, entries: readonly ReturnType<typeof epochEntry>[]) => ({
        seq,
        account: id,
        prev,
        at: later,
        devices: [device.deviceEntry()],
        scopes: entries,
      });
      const withSecond = [
        epochEntry("connectors", 1, T0),
        epochEntry("conversation", 1, T0),
        epochEntry("core", 1, T0),
        epochEntry("core", 2, later),
        epochEntry("files", 1, T0),
      ];
      const second = ok(device.signHead(body(1, last.head, withSecond))).head;
      ok(chain.extend(second));

      const members = {
        kind: "session",
        account: id,
        bundle: chain.last().head,
        scopes: scopes([1, 2]),
        nbf: later,
        exp: later + HOUR,
        reads: 10,
        aud: activation.id,
      };
      const intent = ok(device.sign("intent", members, "background")).signed;
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      ok(activation.openIntentKeys({ chain, intent, now: later + 1, sealed }));
      const ctx = { use: "record", scope: "core", kind: "k", id: "a", version: 1 };
      const moved = ok(activation.rewrap({ chain, scope: "core", ctx, envelope: old, now: later + 1 })).envelope;
      if (moved === null) {
        throw new Error("nothing moved");
      }
      expect(ok(activation.rewrap({ chain, scope: "core", ctx, envelope: moved, now: later + 1 })).envelope).toBeNull();
      expect(decoder.decode(ok(device.open({ chain, scope: "core", ctx, envelope: moved, authenticated: true })).plaintext)).toBe("old");

      const withoutFirst = withSecond.filter((entry) => !(entry.scope === "core" && entry.epoch === 1));
      ok(chain.extend(ok(device.signHead(body(2, chain.last().head, withoutFirst))).head));
      activation.forget({ chain, now: later + 1 });
      expect(activation.scopes()).toEqual(scopes([2]));
      expect(activation.open({ chain, scope: "core", ctx, envelope: old, now: later + 1 })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(decoder.decode(ok(activation.open({ chain, scope: "core", ctx, envelope: moved, now: later + 1 })).plaintext)).toBe("old");
      // a device still opens the log entry under the dropped epoch, and nothing else under it
      const logCtx = { use: "unlock-log", account: id };
      expect(ok(device.open({ chain, scope: "core", ctx: logCtx, envelope: logged, authenticated: false })).authenticated).toBe(false);
      expect(device.open({ chain, scope: "core", ctx, envelope: old, authenticated: true })).toEqual({ ok: false, code: "wrong_recipient" });
    });

    test("a fork says the entry and its two hashes, and a removed device's key says when a head stopped listing it", async () => {
      const crypto = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const first = {
        seq: 1,
        at: T0,
        writer: "app",
        prev: null,
        envelope: ok(device.logEntry({ chain, intent: encoder.encode("an intent"), at: T0, now: T0 })).envelope,
      };
      const hash = crypto.logHash({ account: id, ...first });
      const pin = { seq: 1, hash };
      const other = new Uint8Array(32).fill(5);
      expect(crypto.checkLog({ account: id, pin, kept: [], head: { seq: 1, hash: other }, entries: [] })).toEqual({
        ok: false,
        code: "log_fork",
        fork: { seq: 1, held: hash, served: other, pin: null },
      });
      expect(crypto.checkLog({ account: id, pin, kept: [], entries: [] })).toEqual({ ok: false, code: "log_stale", fork: null });
      expect(crypto.checkLog({ account: id, kept: [], head: pin, entries: [first] })).toEqual({ ok: true, pin });
      expect(crypto.verifyLog({ account: id, pin, kept: [], head: { seq: 1, hash: other }, entries: [] })).toEqual({ ok: false, code: "log_fork" });

      const removed = crypto.createDevDevice();
      const later = T0 + HOUR;
      const scopes = chain.last().scopes.map((entry) => device.epochEntry({ scope: entry.scope, epoch: entry.epoch, from: entry.from }));
      const order = (a: Uint8Array, b: Uint8Array) => a.findIndex((byte, at) => byte !== b[at]);
      const before = (a: Uint8Array, b: Uint8Array) => order(a, b) >= 0 && (a[order(a, b)] ?? 0) < (b[order(a, b)] ?? 0);
      const [mine, theirs] = [device.deviceEntry(), removed.deviceEntry()];
      const both = before(mine.id as Uint8Array, theirs.id as Uint8Array) ? [mine, theirs] : [theirs, mine];
      const head = (seq: number, at: number, devices: readonly TapeMap[]) => ({ seq, account: id, prev: chain.last().head, at, devices, scopes });
      ok(chain.extend(ok(device.signHead(head(1, later, both))).head));
      const kid = chain.last().devices.find((listed) => order(listed.id, removed.info().id) < 0)?.keys[0]?.kid;
      if (kid === undefined) {
        throw new Error("no key of the second device");
      }
      expect(chain.keyHistory(kid)).toEqual({ device: removed.info().id, current: true, deviceListed: true, unlisted: null });
      ok(chain.extend(ok(device.signHead(head(2, later + 1, [device.deviceEntry()]))).head));
      expect(chain.keyHistory(kid)).toEqual({ device: removed.info().id, current: false, deviceListed: false, unlisted: { seq: 2, at: later + 1 } });
      expect(chain.keyHistory(new Uint8Array(32))).toBeNull();
    });
  });
}
