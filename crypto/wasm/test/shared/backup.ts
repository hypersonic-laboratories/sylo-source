// The box's backups through the package's API, in whichever runtime imports this: the box's instance seals a backup with the workspace
// scope's public key alone, your Sylo's activation wraps its key again to the box's restore key only under a live workspace sub-intent, and
// the box's instance opens the backup as it streams in, refusing one cut short, out of order or not the one wrapped for it.

import { describe, expect, test } from "vitest";
import { type Activation, type BundleChain, type CompiledModule, type DevDevice, isDropped, type Result, SyloCrypto, SyloCryptoError } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const NOW = T0 + 1;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

interface Account {
  readonly sylo: SyloCrypto;
  readonly device: DevDevice;
  readonly chain: BundleChain;
  readonly account: Uint8Array;
  readonly head: Uint8Array;
}

async function newAccount(load: () => Promise<CompiledModule>): Promise<Account> {
  const sylo = SyloCrypto.instantiate(await load(), { environment: "local" });
  const device = sylo.createDevDevice();
  const epochs = ["core", "files", "workspace"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const genesis = ok(device.genesis({ at: T0, epochs })).head;
  const opened = ok(sylo.openChain({ heads: [genesis], pinned: null }));
  return { sylo, device, chain: opened.chain, account: opened.account, head: opened.head };
}

/** Your Sylo's activation, holding what a device's sub-intent naming `scope` released, for an hour from T0. */
function activationWith(person: Account, scope: string): Activation {
  const activation = person.sylo.createActivation();
  const members = {
    kind: "sub",
    account: person.account,
    bundle: person.head,
    scopes: [{ scope, epoch: 1 }],
    nbf: T0,
    exp: T0 + HOUR,
    reads: 10,
    aud: activation.id,
    parent: new Uint8Array(32),
  };
  const intent = ok(person.device.sign("intent", members, "background")).signed;
  const sealed = ok(person.device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
  expect(ok(activation.openIntentKeys({ chain: person.chain, intent, now: NOW, sealed })).released).toEqual([{ scope, epoch: 1 }]);
  return activation;
}

export function defineBackupTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`the box's backups (${runtime})`, () => {
    test("a backup sealed in the box with no secret opens there once your Sylo wraps its key again to the box's restore key", async () => {
      const person = await newAccount(load);
      const box = SyloCrypto.instantiate(await load(), { environment: "local" });
      const epoch = ok(person.chain.currentEpoch("workspace", NOW));
      const { backupSealer, backup, header } = ok(box.beginBackup({ kem: epoch.kem, pk: epoch.pk }));
      expect(backupSealer.backup).toEqual(backup);
      const stretches = [new Uint8Array(70_000).fill(1), new Uint8Array(3).fill(2)];
      const segments = stretches.map((stretch, index) => {
        const sealed = ok(backupSealer.seal(stretch));
        expect(sealed.index).toBe(index);
        return sealed.segment;
      });
      expect(backupSealer.seal(new Uint8Array(0))).toEqual({ ok: false, code: "invalid_object" });
      expect(backupSealer.seal(new Uint8Array(1_048_577))).toEqual({ ok: false, code: "invalid_object" });
      expect(backupSealer.finish(new Uint8Array(1_048_577))).toEqual({ ok: false, code: "invalid_object" });
      expect(isDropped(backupSealer)).toBe(false);
      const last = ok(backupSealer.finish(new Uint8Array(0)));
      expect(isDropped(backupSealer)).toBe(true);
      expect(last.index).toBe(2);
      expect(() => backupSealer.seal(new Uint8Array(1))).toThrow(SyloCryptoError);
      backupSealer.drop();
      const whole = concat([header, ...segments, last.segment]);

      const activation = activationWith(person, "workspace");
      const restoreKey = box.createRestoreKey();
      expect(restoreKey.kem).toBe(32);
      expect(restoreKey.pk).toHaveLength(32);
      const to = { kem: restoreKey.kem, pk: restoreKey.pk };
      const wrapped = ok(activation.rewrapBackup({ chain: person.chain, header, backup, to, now: NOW })).header;

      const { backupOpener, backup: opening } = ok(restoreKey.openBackup({ header: wrapped }));
      expect(opening).toEqual(backup);
      const parts: Uint8Array[] = [];
      for (let at = 0; at < whole.length; at += 4_093) {
        const pushed = ok(backupOpener.push(whole.subarray(at, at + 4_093)));
        parts.push(pushed.data);
        expect(pushed.ended).toBe(at + 4_093 >= whole.length);
      }
      expect(concat(parts)).toEqual(concat(stretches));
      expect(ok(backupOpener.finish())).toEqual({ ok: true, backup, segments: 3 });
      backupOpener.drop();
      restoreKey.drop();
      expect(() => restoreKey.openBackup({ header: wrapped })).toThrow(SyloCryptoError);
    });

    test("your Sylo wraps a backup's key only under a live workspace intent, and only for the backup it means", async () => {
      const person = await newAccount(load);
      const epoch = ok(person.chain.currentEpoch("workspace", NOW));
      const { backup, header } = ok(person.sylo.beginBackup({ kem: epoch.kem, pk: epoch.pk }));
      const restoreKey = person.sylo.createRestoreKey();
      const to = { kem: restoreKey.kem, pk: restoreKey.pk };
      const workspace = activationWith(person, "workspace");
      const files = activationWith(person, "files");
      const rewrap = (activation: Activation, input: { readonly backup?: Uint8Array; readonly now?: number; readonly pk?: Uint8Array } = {}) =>
        activation.rewrapBackup({
          chain: person.chain,
          header,
          backup: input.backup ?? backup,
          to: { kem: to.kem, pk: input.pk ?? to.pk },
          now: input.now ?? NOW,
        });
      expect(rewrap(workspace).ok).toBe(true);
      expect(rewrap(files)).toEqual({ ok: false, code: "wrong_recipient" });
      expect(person.sylo.createActivation().rewrapBackup({ chain: person.chain, header, backup, to, now: NOW })).toEqual({
        ok: false,
        code: "wrong_recipient",
      });
      expect(rewrap(workspace, { now: T0 + HOUR })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(rewrap(workspace, { backup: new Uint8Array(16).fill(9) })).toEqual({ ok: false, code: "wrong_backup" });
      expect(rewrap(workspace, { pk: new Uint8Array(32) })).toEqual({ ok: false, code: "invalid_key" });
      const filesEpoch = ok(person.chain.currentEpoch("files", NOW));
      const toFiles = ok(person.sylo.beginBackup({ kem: filesEpoch.kem, pk: filesEpoch.pk }));
      expect(workspace.rewrapBackup({ chain: person.chain, header: toFiles.header, backup: toFiles.backup, to, now: NOW })).toEqual({
        ok: false,
        code: "wrong_recipient",
      });
    });

    test("the box refuses a backup cut short, out of order, of another backup, or wrapped for another restore", async () => {
      const person = await newAccount(load);
      const box = SyloCrypto.instantiate(await load(), { environment: "local" });
      const epoch = ok(person.chain.currentEpoch("workspace", NOW));
      const seal = () => {
        const begun = ok(box.beginBackup({ kem: epoch.kem, pk: epoch.pk }));
        const segments = [ok(begun.backupSealer.seal(new Uint8Array([1]))).segment, ok(begun.backupSealer.seal(new Uint8Array([2]))).segment];
        segments.push(ok(begun.backupSealer.finish(new Uint8Array([3]))).segment);
        return { ...begun, segments };
      };
      const one = seal();
      const other = seal();
      const activation = activationWith(person, "workspace");
      const restoreKey = box.createRestoreKey();
      const wrap = (sealed: ReturnType<typeof seal>, key = restoreKey) =>
        ok(activation.rewrapBackup({ chain: person.chain, header: sealed.header, backup: sealed.backup, to: { kem: key.kem, pk: key.pk }, now: NOW })).header;
      const wrapped = wrap(one);
      const open = (bytes: Uint8Array, header = wrapped): Result<object> => {
        const { backupOpener } = ok(restoreKey.openBackup({ header }));
        const pushed = backupOpener.push(bytes);
        return pushed.ok ? backupOpener.finish() : pushed;
      };
      const of = (order: readonly number[], segments = one.segments) => concat([one.header, ...order.map((n) => segments[n] ?? new Uint8Array())]);
      expect(open(of([0, 1, 2])).ok).toBe(true);
      expect(open(of([0, 1]))).toEqual({ ok: false, code: "truncated" });
      expect(open(of([]))).toEqual({ ok: false, code: "truncated" });
      expect(open(of([0, 1, 2]).subarray(0, -1))).toEqual({ ok: false, code: "truncated" });
      expect(open(of([1, 0, 2]))).toEqual({ ok: false, code: "out_of_order" });
      expect(open(of([0, 2]))).toEqual({ ok: false, code: "out_of_order" });
      expect(open(concat([of([0, 1, 2]), one.segments[2] ?? new Uint8Array()]))).toEqual({ ok: false, code: "malformed" });
      const mixed = concat([one.header, one.segments[0] ?? new Uint8Array(), other.segments[1] ?? new Uint8Array(), one.segments[2] ?? new Uint8Array()]);
      expect(open(mixed)).toEqual({ ok: false, code: "wrong_backup" });
      expect(open(concat([other.header, ...other.segments]))).toEqual({ ok: false, code: "wrong_backup" });
      expect(open(of([0, 1, 2]), wrap(other))).toEqual({ ok: false, code: "wrong_backup" });

      const later = box.createRestoreKey();
      expect(later.openBackup({ header: wrapped })).toEqual({ ok: false, code: "wrong_recipient" });
      expect(restoreKey.openBackup({ header: one.header })).toEqual({ ok: false, code: "wrong_recipient" });

      const { backupOpener } = ok(restoreKey.openBackup({ header: wrapped }));
      expect(backupOpener.push(of([1]))).toEqual({ ok: false, code: "out_of_order" });
      expect(backupOpener.push(one.segments[1] ?? new Uint8Array())).toEqual({ ok: false, code: "out_of_order" });
      expect(backupOpener.finish()).toEqual({ ok: false, code: "out_of_order" });
    });
  });
}
