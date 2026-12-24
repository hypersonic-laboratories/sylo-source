// Your Sylo on a computer through the package's API, in whichever runtime imports this: a device takes its Sylo in, its keeper vouches for
// the runtime's activation in a ticket, and a client's channel runs against the runtime's from two instances, as a phone's and a computer's
// do, with the channel proof first and frames both ways; a home's release goes from the keeper's ARK to the runtime, and a package written
// with no key opens only under its manifest.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type DevDevice, type Result, SyloCrypto, SyloCryptoError, type TapeMap } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = T0 + DAY + HOUR;
const ROUTINE = "AAECAwQFBgcICQoLDA0ODw";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** A dev device's account whose next head takes the Sylo in, its own presence key signing the statement. */
async function home(load: () => Promise<CompiledModule>) {
  const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
  const device: DevDevice = crypto.createDevDevice();
  const genesis = ok(device.genesis({ at: T0, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const opened = ok(crypto.openChain({ heads: [genesis], pinned: null }));
  const id = device.info().id;
  const statement = ok(device.sign("home", { account: opened.account, prev: opened.head, seq: 1, to: id, at: T0 + HOUR }, "passcode")).signed;
  const head = ok(device.signHomeHead({ chain: opened.chain, statement, home: id, at: T0 + DAY })).head;
  const extended = ok(opened.chain.extend(head));
  return { crypto, device, chain: opened.chain, account: opened.account, head: extended.head, id, heads: [genesis, head] };
}

export function defineHomeTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`your Sylo on a computer in ${runtime}`, () => {
    test("the chain names the home, and only a statement brings it back", async () => {
      const { device, chain, account, head, id } = await home(load);
      expect(chain.home()).toEqual(id);
      const back = ok(device.sign("home", { account, prev: head, seq: 2, from: id, at: T0 + 2 * DAY }, "passcode")).signed;
      const byBackground = ok(device.sign("home", { account, prev: head, seq: 2, from: id, at: T0 + 2 * DAY }, "background")).signed;
      expect(device.signHomeHead({ chain, statement: byBackground, home: null, at: T0 + 2 * DAY })).toEqual({ ok: false, code: "wrong_key_role" });
      ok(chain.extend(ok(device.signHomeHead({ chain, statement: back, home: null, at: T0 + 2 * DAY })).head));
      expect(chain.home()).toBeNull();
    });

    test("a client's channel runs against the runtime's activation from another instance, its proof first", async () => {
      const { crypto, device, chain, account, head, id, heads } = await home(load);
      // The computer: its own instance, chain and runtime's activation, and the keeper's ticket for it.
      const computer = SyloCrypto.instantiate(await load(), { environment: "local" });
      const computerChain = ok(computer.openChain({ heads, pinned: null })).chain;
      const activation = computer.createActivation();
      const ticket = ok(
        device.sign(
          "home-ticket",
          { account, bundle: head, device: id, activation: activation.keyObject, key: activation.channelKey(), at: NOW - HOUR, exp: NOW + HOUR },
          "background",
        ),
      ).signed;
      const verified = ok(chain.verifyHomeTicket({ ticket, now: NOW, last: null }));
      expect(verified.activationId).toEqual(activation.id);
      expect(chain.verifyHomeTicket({ ticket, now: NOW, last: { at: NOW, id: verified.id } })).toEqual({ ok: false, code: "old_ticket" });
      // The handshake, each end in its own instance.
      const started = ok(crypto.initiateHomeChannel({ account, ticket: verified.id, key: verified.key }));
      expect(started.message.length).toBe(96);
      const answered = ok(activation.respondChannel({ account, ticket: verified.id, message: started.message }));
      expect(answered.message.length).toBe(48);
      const client = ok(started.initiator.finish(answered.message)).channel;
      expect(client.hash).toEqual(answered.hash);
      // The channel proof, alone, before anything else: the runtime checks it against its own chain.
      const proof = ok(device.sign("channel-proof", { account, bundle: head, hash: client.hash }, "background")).signed;
      const opened = ok(answered.channel.open(ok(client.seal(proof)).message)).plaintext;
      expect(ok(computerChain.verifyChannelProof({ proof: opened, hash: answered.hash, now: NOW, cancelled: [] }))).toMatchObject({
        by: "device",
        role: "background",
      });
      const frame = new TextEncoder().encode('{"type":"send","text":"Dinner at eight?"}');
      expect(ok(answered.channel.open(ok(client.seal(frame)).message)).plaintext).toEqual(frame);
      const reply = ok(answered.channel.seal(new TextEncoder().encode('{"type":"typing"}'))).message;
      expect(new TextDecoder().decode(ok(client.open(reply)).plaintext)).toBe('{"type":"typing"}');
      // A message replayed ends the channel, and its keys with it.
      expect(client.open(reply)).toEqual({ ok: false, code: "open_failed" });
      expect(() => client.seal(frame)).toThrow();
      // Message 1 under another ticket opens nothing at the runtime.
      const other = ok(crypto.initiateHomeChannel({ account, ticket: new Uint8Array(32).fill(1), key: verified.key }));
      expect(activation.respondChannel({ account, ticket: verified.id, message: other.message })).toEqual({ ok: false, code: "open_failed" });
      other.initiator.drop();
      answered.channel.drop();
    });

    test("a home's release goes from the keeper's ARK to the runtime under the home's receipt", async () => {
      const { crypto, device, chain, account, head } = await home(load);
      const activation = crypto.createActivation();
      // `core` at the epoch the take-in turned it to (crypto objects rule 290), which a package made at home is sealed to.
      const current = chain.currentEpoch("core", NOW);
      const scopes = [{ scope: "core", epoch: current.ok ? current.epoch : 1 }];
      expect(scopes).toEqual([{ scope: "core", epoch: 2 }]);
      const routine: TapeMap = {
        kind: "routine",
        account,
        bundle: head,
        scopes,
        nbf: T0,
        exp: T0 + 30 * DAY,
        reads: 10,
        routine: ROUTINE,
        schedule: { every: "day" },
        releases: 5,
      };
      const intent = ok(device.sign("intent", routine, "passcode")).signed;
      const released = ok(device.homeReleaseScopes({ chain, intent })).scopes;
      expect(released).toEqual(scopes);
      const intentId = ok(crypto.decodeObject("intent", intent)).id;
      const members: TapeMap = {
        account,
        bundle: head,
        seq: 1,
        intent: intentId,
        aud: activation.id,
        scopes: released.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
        due: NOW,
        at: NOW,
      };
      const receipt = ok(device.sign("home-receipt", members, "background")).signed;
      const receiptId = ok(crypto.decodeObject("home-receipt", receipt)).id;
      const release = ok(device.sealHomeRelease({ chain, activationKey: activation.keyObject, receipt: receiptId, scopes: released })).release;
      expect(ok(chain.verifyHomeReceipt({ receipt, intent, activation: activation.id })).seq).toBe(1);
      expect(ok(activation.openHomeRelease({ chain, receipt, intent, release })).released).toEqual(scopes);
      const byPresence = ok(device.sign("home-receipt", members, "passcode")).signed;
      expect(activation.openHomeRelease({ chain, receipt: byPresence, intent, release })).toEqual({ ok: false, code: "wrong_key_role" });
      expect(ok(chain.verifyHomeReceipts({ receipt, previous: null })).seq).toBe(1);
      // The keyring now holds core: a package's parts written with no key open under the home's manifest.
      const pkg = new Uint8Array(16).fill(4);
      const parts = ["tables", "kv"].map((data, part) => {
        const begun = ok(chain.beginPackagePart({ package: pkg, part, now: NOW }));
        const segment = ok(begun.backupSealer.finish(new TextEncoder().encode(data))).segment;
        return new Uint8Array([...begun.header, ...segment]);
      });
      const hashes = await Promise.all(parts.map(async (part) => new Uint8Array(await sha256(part))));
      const manifest = ok(
        device.sign(
          "home-manifest",
          {
            account,
            bundle: head,
            package: pkg,
            purpose: "backup",
            seq: 1,
            storage: 1,
            parts: parts.map((part, i) => ({ i, size: part.length, hash: hashes[i] as Uint8Array })),
            at: NOW,
          },
          "background",
        ),
      ).signed;
      // Checked once, then each part given in pieces cut anywhere: the data comes out as segments complete, the parts in order.
      const begun = ok(activation.beginPackage({ chain, manifest, expected: { purpose: "backup" } }));
      expect([begun.package, begun.seq, begun.storage, begun.parts, begun.files]).toEqual([pkg, 1, 1, 2, []]);
      let text = "";
      for (const [index, part] of parts.entries()) {
        for (let at = 0; at < part.length; at += 5) {
          const piece = ok(begun.opening.part({ chain, part: index, bytes: part.subarray(at, at + 5), now: NOW }));
          text += new TextDecoder().decode(piece.data);
          expect(piece.done).toBe(at + 5 >= part.length);
        }
      }
      expect(begun.opening.finish()).toEqual({ ok: true });
      expect(text).toBe("tableskv");
      begun.opening.drop();
      expect(() => begun.opening.finish()).toThrow(SyloCryptoError);
      // Out of order: the opening ends, and every later call gives the same code.
      const swapped = ok(activation.beginPackage({ chain, manifest, expected: { purpose: "backup" } })).opening;
      expect(swapped.part({ chain, part: 1, bytes: parts[1] as Uint8Array, now: NOW })).toEqual({ ok: false, code: "out_of_order" });
      expect(swapped.part({ chain, part: 0, bytes: parts[0] as Uint8Array, now: NOW })).toEqual({ ok: false, code: "out_of_order" });
      expect(swapped.finish()).toEqual({ ok: false, code: "out_of_order" });
      // Another account's chain checks no manifest of this one, and an opening of another instance opens nothing here.
      const other = await home(load);
      expect(other.crypto.createActivation().beginPackage({ chain: other.chain, manifest, expected: { purpose: "backup" } })).toEqual({
        ok: false,
        code: "wrong_account",
      });
      const elsewhere = ok(activation.beginPackage({ chain, manifest, expected: { purpose: "backup" } })).opening;
      expect(() => elsewhere.part({ chain: other.chain, part: 0, bytes: parts[0] as Uint8Array, now: NOW })).toThrow(SyloCryptoError);
      // A relay holds no part and no key: it checks the manifest's signature and purpose alone, and keeps what it says.
      expect(ok(chain.checkHomeManifest({ manifest }))).toEqual({ ok: true, package: pkg, purpose: "backup", move: null, seq: 1, storage: 1, parts: 2 });
      expect(chain.checkHomeManifest({ manifest, purpose: "move", move: new Uint8Array(32) })).toEqual({ ok: false, code: "wrong_package" });
      const manifestByPresence = ok(
        device.sign(
          "home-manifest",
          { account, bundle: head, package: pkg, purpose: "backup", seq: 2, storage: 1, parts: [{ i: 0, size: 1, hash: hashes[0] as Uint8Array }], at: NOW },
          "passcode",
        ),
      ).signed;
      expect(chain.checkHomeManifest({ manifest: manifestByPresence })).toEqual({ ok: false, code: "wrong_key_role" });
    });

    test("a store checks a part's header with no key, on a person's own server too", async () => {
      const { crypto, chain, account } = await home(load);
      const pkg = new Uint8Array(16).fill(5);
      const begun = ok(chain.beginPackagePart({ package: pkg, part: 2, now: NOW }));
      const part = new Uint8Array([...begun.header, ...ok(begun.backupSealer.finish(new Uint8Array(9000))).segment]);
      const input = { prefix: part.subarray(0, 4096), length: part.length, account, package: pkg, part: 2 };
      const read = { ok: true, kid: ok(chain.currentEpoch("core", NOW)).kid, headerLength: begun.header.length };
      expect(crypto.decodePackagePartHeader(input)).toEqual(read);
      expect(crypto.decodePackagePartHeader({ ...input, prefix: begun.header, length: begun.header.length })).toEqual(read);
      for (const other of [{ part: 3 }, { package: new Uint8Array(16) }, { account: new Uint8Array(32) }, { account: new Uint8Array() }]) {
        expect(crypto.decodePackagePartHeader({ ...input, ...other })).toEqual({ ok: false, code: "wrong_context" });
      }
      expect(crypto.decodePackagePartHeader({ ...input, prefix: new Uint8Array(4096).fill(0x81) })).toEqual({ ok: false, code: "too_large" });
      expect(crypto.decodePackagePartHeader({ ...input, prefix: part.subarray(0, 40), length: 40 })).toEqual({ ok: false, code: "malformed" });
      // An instance with a server makes no home operation, but its backend stores packages as any other does.
      const own = SyloCrypto.instantiate(await load(), { environment: "local", server: new Uint8Array(32).fill(0x5e) });
      expect(own.decodePackagePartHeader(input)).toEqual(read);
      expect(() => crypto.decodePackagePartHeader({ ...input, prefix: part.subarray(0, 4095) })).toThrow(SyloCryptoError);
      expect(() => own.decodePackagePartHeader({ ...input, prefix: part })).toThrow(SyloCryptoError);
    });

    test("a package of 60,000 files: its list made, read and checked in pieces, more than one call carries whole", async () => {
      const { crypto, device, chain, account, head } = await home(load);
      const files = Array.from({ length: 60_000 }, (_, index) => ({ hash: fileHash(index), size: 1 + ((index * 7919) % 67_108_864) }));
      const list = ok(crypto.packageFileList(files));
      expect([list.count, list.size]).toEqual([60_000, files.reduce((sum, file) => sum + file.size, 0)]);
      expect(list.bytes.length).toBeGreaterThan(DEFAULT_CALL_BYTES);
      expect(ok(crypto.readPackageFileList(list.bytes)).files).toHaveLength(60_000);
      expect(crypto.readPackageFileList(list.bytes.subarray(0, list.bytes.length - 1))).toEqual({ ok: false, code: "malformed" });
      // An importer checks it against the manifest before any part, and has every entry.
      const pkg = new Uint8Array(16).fill(6);
      const members: TapeMap = {
        account,
        bundle: head,
        package: pkg,
        purpose: "backup",
        seq: 1,
        storage: 1,
        parts: [{ i: 0, size: 1, hash: new Uint8Array(32) }],
        files: { count: list.count, size: list.size, hash: list.hash },
        at: NOW,
      };
      const manifest = ok(device.sign("home-manifest", members, "background")).signed;
      const activation = crypto.createActivation();
      const begun = ok(activation.beginPackage({ chain, manifest, expected: { purpose: "backup" }, files: list.bytes }));
      expect(begun.files).toHaveLength(60_000);
      expect(new Set(begun.files.map((file) => hex(file.hash)))).toEqual(new Set(files.map((file) => hex(file.hash))));
      begun.opening.drop();
      const changed = list.bytes.slice();
      changed[100] = (changed[100] ?? 0) ^ 1;
      expect(activation.beginPackage({ chain, manifest, expected: { purpose: "backup" }, files: changed })).toEqual({ ok: false, code: "wrong_package" });
      // An instance of the smallest call cap makes the same list in many more pages.
      const small = SyloCrypto.instantiate(await load(), { environment: "local", maxCallBytes: 4096 });
      expect(ok(small.packageFileList(files.slice(0, 500)))).toEqual(ok(crypto.packageFileList(files.slice(0, 500))));
    });
  });
}

/** The module's default `maxCallBytes`. */
const DEFAULT_CALL_BYTES = 2_162_688;

/** A file's hash, the same for the same index and another for each. */
function fileHash(index: number): Uint8Array {
  const hash = new Uint8Array(32).fill(0xa5);
  const view = new DataView(hash.buffer);
  view.setUint32(0, Math.imul(index, 2_654_435_761) >>> 0);
  view.setUint32(28, index);
  return hash;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(data: Uint8Array): Promise<ArrayBuffer> {
  return globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(data));
}
