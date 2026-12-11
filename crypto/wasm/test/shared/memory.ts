// What an instance's memory still holds once its keys are dropped, read from the outside: the package never shows its memory, so the test
// catches the WebAssembly.Instance it makes. The secrets looked for are the ones a test can know: a dev device's file holds its ARK and its
// two ES256 scalars, the key-release Worker's keys come from a master secret the test picks, and a record's plaintext is the test's own. The scan in
// scan.ts goes further: every secret derived from these, and every window of a plaintext.

import { describe, expect, test } from "vitest";
import type { CompiledModule, Result } from "../../ts/index.ts";
import { contains, watched } from "./instance.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** Every 32-byte string a dev device's file holds (CBOR's header for one is 0x58 0x20): its ARK and its two ES256 scalars. */
function fileSecrets(file: Uint8Array): Uint8Array[] {
  const strings: Uint8Array[] = [];
  for (let at = 0; at + 34 <= file.length; at++) {
    if (file[at] === 0x58 && file[at + 1] === 0x20) {
      strings.push(file.slice(at + 2, at + 34));
    }
  }
  return strings;
}

/** A secret as bytes, and reversed: p256 keeps a scalar as little-endian limbs, which is the big-endian bytes reversed. */
function forms(secrets: readonly Uint8Array[]): Uint8Array[] {
  return secrets.flatMap((secret) => [secret, secret.slice().reverse()]);
}

function found(memory: Uint8Array, secrets: readonly Uint8Array[]): number {
  return secrets.filter((secret) => contains(memory, secret)).length;
}

function random(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

export function defineMemoryTests(runtime: string, release: () => Promise<CompiledModule>): void {
  describe(`what an instance's memory keeps, in ${runtime}`, () => {
    test("after dropAll, no key and no plaintext is left anywhere in the instance's memory", async () => {
      const { crypto, memory } = watched(await release(), { environment: "staging" });
      const device = crypto.createDevDevice();
      const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
      const head = ok(device.genesis({ at: T0, epochs })).head;
      const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
      const { chain, account } = opened;
      const activation = crypto.createActivation();
      const scopes = [{ scope: "core", epoch: 1 }];
      const session = { kind: "session", account, bundle: opened.head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, aud: activation.id };
      const intent = ok(device.sign("intent", session, "background")).signed;
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      ok(activation.openIntentKeys({ chain, intent, now: T0 + 1, sealed }));
      const plaintext = random(64);
      const ctx = { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 };
      const record = ok(activation.seal({ chain, scope: "core", ctx, plaintext, now: T0 + 2 })).envelope;
      expect(ok(device.open({ chain, scope: "core", ctx, envelope: record, authenticated: true })).plaintext).toEqual(plaintext);
      const master = random(32);
      const worker = crypto.importKeyRelease(master);
      const routine = { kind: "routine", account, bundle: opened.head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, routine: "AAECAwQFBgcICQoLDA0ODw" };
      const deposited = ok(device.sign("intent", { ...routine, schedule: { every: "weekday" }, releases: 3 }, "passcode")).signed;
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent: deposited })).deposit;
      ok(worker.openDeposit({ chain, intent: deposited, now: T0 + 1, deposit, cancelled: [] }));
      const file = device.export();
      const secrets = forms([...fileSecrets(file), master]);
      file.fill(0);

      expect(found(memory(), secrets)).toBeGreaterThan(0);
      crypto.dropAll();
      expect(found(memory(), secrets)).toBe(0);
      expect(contains(memory(), plaintext)).toBe(false);
    });

    test("dropping a handle wipes its keys, and the others' stay", async () => {
      const { crypto, memory } = watched(await release(), { environment: "staging" });
      const dropped = crypto.createDevDevice();
      const kept = crypto.createDevDevice();
      ok(dropped.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] }));
      const droppedFile = dropped.export();
      const keptFile = kept.export();
      const droppedSecrets = forms(fileSecrets(droppedFile));
      const keptSecrets = forms(fileSecrets(keptFile));
      droppedFile.fill(0);
      keptFile.fill(0);

      const later = crypto.createDevDevice();
      // The newest handle, dropped first: a map leaves a removed last value's bytes in place, so only the key's own wipe clears them.
      const serviceSecret = random(32);
      const service = crypto.importServiceKey(serviceSecret.slice());

      expect(found(memory(), droppedSecrets)).toBeGreaterThan(0);
      expect(found(memory(), [serviceSecret])).toBe(1);
      service.drop();
      dropped.drop();
      expect(found(memory(), droppedSecrets)).toBe(0);
      expect(found(memory(), [serviceSecret])).toBe(0);
      expect(found(memory(), keptSecrets)).toBeGreaterThan(0);
      expect(later.info().id).toHaveLength(16);
    });

    test("the copy of a call's result the package reads out of the memory is zero-filled once read: a secret stays only in what it returns", async () => {
      const w = watched(await release(), { environment: "staging" });
      const slice = Uint8Array.prototype.slice;
      const copies: Uint8Array[] = [];
      // Only the package copies straight out of the instance's memory; the tests' watch copies a call's arguments, never its result.
      Uint8Array.prototype.slice = function (this: Uint8Array, ...args: Parameters<Uint8Array["slice"]>) {
        const copy = slice.apply(this, args);
        if (this.buffer === w.raw.memory.buffer) {
          copies.push(copy);
        }
        return copy;
      };
      let made: { readonly secret: Uint8Array } | undefined;
      try {
        made = w.crypto.createServiceKey();
      } finally {
        Uint8Array.prototype.slice = slice;
      }
      expect(made.secret).toHaveLength(32);
      expect(copies.length).toBeGreaterThan(0);
      expect(copies.some((copy) => contains(copy, made.secret))).toBe(false);
    });

    test("a call leaves nothing of a key on the stack: the Worker's keys and a device's, imported and dropped at once", async () => {
      const { crypto, memory } = watched(await release(), { environment: "staging" });
      const file = crypto.createDevDevice().export();
      const master = random(32);
      const all = forms([...fileSecrets(file), master]);
      crypto.dropAll();
      expect(found(memory(), all)).toBe(0);

      ok(crypto.importDevDevice(file)).device.drop();
      crypto.importKeyRelease(master).drop();
      file.fill(0);
      expect(found(memory(), all)).toBe(0);
    });
  });
}
