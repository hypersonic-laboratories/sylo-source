// An instance's whole memory, read between calls and after dropAll, through a long run of the API: every secret a test can derive on its own
// from what it was given (the specs' derivations, done here with Web Crypto), searched in 12-byte pieces either way round; every 16-byte
// window of each plaintext; and, after dropAll, every high-entropy block a new instance doesn't hold.

import { describe, expect, test } from "vitest";
import type { CompiledModule, Result } from "../../ts/index.ts";
import { realRandom, watched } from "./instance.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const encoder = new TextEncoder();
const subtle = globalThis.crypto.subtle;
// A piece of a secret this long counts as a copy of it; a plaintext window this long, as a copy of the plaintext.
const SECRET_PIECE = 12;
const PLAINTEXT_PIECE = 16;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function cborHead(major: number, length: number): number[] {
  if (length < 24) {
    return [(major << 5) | length];
  }
  return length < 256 ? [(major << 5) | 24, length] : [(major << 5) | 25, length >> 8, length & 255];
}

function cbor(value: string | number | Uint8Array | readonly (string | number | Uint8Array)[]): number[] {
  if (typeof value === "string") {
    const text = [...encoder.encode(value)];
    return [...cborHead(3, text.length), ...text];
  }
  if (typeof value === "number") {
    return cborHead(0, value);
  }
  if (value instanceof Uint8Array) {
    return [...cborHead(2, value.length), ...value];
  }
  return [...cborHead(4, value.length), ...value.flatMap((item) => cbor(item))];
}

/** A tagged input (crypto objects spec, rule 10): the CBOR array of the tag and its items. */
function tagged(tag: string, ...items: (string | number)[]): Uint8Array {
  return new Uint8Array(cbor([`sylo/v1/${tag}`, ...items]));
}

/** A copy Web Crypto takes: its types want bytes over an ArrayBuffer, never a shared one. */
function owned(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

async function hkdf(ikm: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
  const key = await subtle.importKey("raw", owned(ikm), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: owned(info) }, key, 256));
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const imported = await subtle.importKey("raw", owned(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await subtle.sign("HMAC", imported, owned(data)));
}

/** HPKE's DeriveKeyPair for DHKEM(X25519, HKDF-SHA256) (RFC 9180, 7.1.3): the private key, before clamping. */
async function x25519Secret(ikm: Uint8Array): Promise<Uint8Array> {
  const suite = new Uint8Array([...encoder.encode("KEM"), 0x00, 0x20]);
  const prk = await hmac(new Uint8Array(32), new Uint8Array([...encoder.encode("HPKE-v1"), ...suite, ...encoder.encode("dkp_prk"), ...ikm]));
  return hmac(prk, new Uint8Array([0, 32, ...encoder.encode("HPKE-v1"), ...suite, ...encoder.encode("sk"), 1]));
}

function clamped(scalar: Uint8Array): Uint8Array {
  const copy = scalar.slice();
  copy[0] = (copy[0] ?? 0) & 248;
  copy[31] = ((copy[31] ?? 0) & 127) | 64;
  return copy;
}

/** An Ed25519 seed's expansion (RFC 8032, 5.1.5): the scalar's bytes, clamped and not, and the nonce prefix. */
async function ed25519Expanded(seed: Uint8Array): Promise<Uint8Array[]> {
  const hash = new Uint8Array(await subtle.digest("SHA-512", owned(seed)));
  return [hash.slice(0, 32), clamped(hash.slice(0, 32)), hash.slice(32)];
}

/** Every 32-byte string a dev device's file holds (CBOR's header for one is 0x58 0x20): its ARK, then its two ES256 scalars. */
function fileSecrets(file: Uint8Array): Uint8Array[] {
  const strings: Uint8Array[] = [];
  for (let at = 0; at + 34 <= file.length; at++) {
    if (file[at] === 0x58 && file[at + 1] === 0x20) {
      strings.push(file.slice(at + 2, at + 34));
      // past the string: a random secret holds the header's two bytes about once in 2,000, and must not count as another
      at += 33;
    }
  }
  return strings;
}

/** The secrets an account's ARK gives (rules 21, 22 and 27, and the X25519 keys and auth keys of rule 28) for its scope epochs. */
async function accountSecrets(ark: Uint8Array, epochs: readonly [string, number][]): Promise<Map<string, Uint8Array>> {
  const secrets = new Map<string, Uint8Array>([["ark", ark]]);
  const identity = await hkdf(ark, tagged("identity-key"));
  secrets.set("identity seed", identity);
  for (const [index, part] of (await ed25519Expanded(identity)).entries()) {
    secrets.set(`identity expanded ${index}`, part);
  }
  const dataKey = await hkdf(ark, tagged("data-key"));
  secrets.set("data key", dataKey);
  for (const [scope, epoch] of epochs) {
    const secret = await hkdf(dataKey, tagged("scope-secret", scope, epoch));
    secrets.set(`scope secret ${scope}/${epoch}`, secret);
    const x25519 = await x25519Secret(secret);
    secrets.set(`x25519 ${scope}/${epoch}`, x25519);
    secrets.set(`x25519 clamped ${scope}/${epoch}`, clamped(x25519));
    secrets.set(`auth key ${scope}/${epoch}`, await hkdf(secret, tagged("auth-key")));
  }
  return secrets;
}

/** Pieces of byte strings, indexed by their first four bytes, found in a memory in one pass over it. */
class Pieces {
  readonly #index = new Map<number, { readonly label: string; readonly piece: Uint8Array }[]>();

  /** Every piece of `bytes` `length` long, from each `stride`th byte. */
  add(label: string, bytes: Uint8Array, length: number, stride: number): this {
    for (let at = 0; at + length <= bytes.length; at += stride) {
      const piece = bytes.subarray(at, at + length);
      const key = new DataView(piece.buffer, piece.byteOffset, 4).getUint32(0, true);
      const listed = this.#index.get(key) ?? [];
      listed.push({ label, piece });
      this.#index.set(key, listed);
    }
    return this;
  }

  /**
   * The labels of the pieces `memory` holds somewhere. With `pristine`, a new instance's memory, a piece it holds at the same address isn't
   * counted: the module's own data (its messages are English) is there from the start, and a run's random recovery words can spell a stretch
   * of it, about once in 3,000 runs. A copy made by a call lies where a new instance has something else, and is still found.
   */
  found(memory: Uint8Array, pristine?: Uint8Array): Set<string> {
    const labels = new Set<string>();
    const view = new DataView(memory.buffer, memory.byteOffset, memory.length);
    for (let at = 0; at + 4 <= memory.length; at++) {
      const key = view.getUint32(at, true);
      const listed = key === 0 ? undefined : this.#index.get(key);
      for (const { label, piece } of listed ?? []) {
        if (
          !labels.has(label) &&
          at + piece.length <= memory.length &&
          piece.every((byte, offset) => memory[at + offset] === byte) &&
          !(pristine !== undefined && at + piece.length <= pristine.length && piece.every((byte, offset) => pristine[at + offset] === byte))
        ) {
          labels.add(label);
        }
      }
    }
    return labels;
  }
}

/** Each secret's pieces, as they are and reversed: p256 keeps a scalar as little-endian limbs, the big-endian bytes reversed. */
function secretPieces(secrets: ReadonlyMap<string, Uint8Array>): Pieces {
  const pieces = new Pieces();
  for (const [label, secret] of secrets) {
    pieces.add(label, secret, SECRET_PIECE, 4).add(label, secret.slice().reverse(), SECRET_PIECE, 4);
  }
  return pieces;
}

/** The 16-byte blocks of `memory` that differ from a new instance's and hold at least 12 distinct bytes besides zero. */
function highEntropyBlocks(memory: Uint8Array, pristine: Uint8Array): number[] {
  const blocks: number[] = [];
  for (let at = 0; at + 16 <= memory.length; at += 16) {
    const block = memory.subarray(at, at + 16);
    const differs = block.some((byte, offset) => byte !== (pristine[at + offset] ?? 0));
    if (differs && new Set(block.filter((byte) => byte !== 0)).size >= 12) {
      blocks.push(at);
    }
  }
  return blocks;
}

/** A seed's Ed25519 key, as `label` and its expansion. */
async function addEd25519(secrets: Map<string, Uint8Array>, label: string, seed: Uint8Array): Promise<void> {
  secrets.set(`${label} seed`, seed);
  for (const [index, part] of (await ed25519Expanded(seed)).entries()) {
    secrets.set(`${label} expanded ${index}`, part);
  }
}

/** A recipient secret's X25519 key and auth key (rule 28), as `label`. */
async function addRecipient(secrets: Map<string, Uint8Array>, label: string, secret: Uint8Array): Promise<void> {
  const x25519 = await x25519Secret(secret);
  secrets.set(`${label} secret`, secret);
  secrets.set(`${label} x25519`, x25519);
  secrets.set(`${label} x25519 clamped`, clamped(x25519));
  secrets.set(`${label} auth key`, await hkdf(secret, tagged("auth-key")));
}

/** A dev device's file's ARK and its two ES256 scalars. */
function deviceSecrets(file: Uint8Array): { readonly ark: Uint8Array; readonly scalars: readonly Uint8Array[] } {
  const [ark, ...scalars] = fileSecrets(file);
  if (ark === undefined || scalars.length !== 2) {
    throw new Error("a dev device's file holds its ARK and two scalars");
  }
  return { ark, scalars };
}

/** An envelope with one bit of its last chunk changed. */
function tamperedWith(envelope: Uint8Array): Uint8Array {
  const tampered = envelope.slice();
  tampered.set([(tampered.at(-5) ?? 0) ^ 1], tampered.length - 5);
  return tampered;
}

function plaintext(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let at = 0; at < length; at += 65_536) {
    realRandom(bytes.subarray(at, Math.min(length, at + 65_536)));
  }
  return bytes;
}

export function defineScanTests(runtime: string, release: () => Promise<CompiledModule>): void {
  describe(`an instance's whole memory, read between calls and after dropAll, in ${runtime}`, () => {
    test("the scan finds a piece of a secret or a plaintext window wherever it lies", () => {
      const secret = plaintext(32);
      const text = plaintext(100);
      const memory = new Uint8Array(4096);
      memory.set(secret.subarray(8, 8 + SECRET_PIECE).reverse(), 1001);
      memory.set(text.subarray(37, 37 + PLAINTEXT_PIECE), 3003);
      expect(secretPieces(new Map([["secret", secret]])).found(memory)).toEqual(new Set(["secret"]));
      expect(new Pieces().add("text", text, PLAINTEXT_PIECE, 1).found(memory)).toEqual(new Set(["text"]));
      expect(new Pieces().add("text", text, PLAINTEXT_PIECE, 1).found(new Uint8Array(4096))).toEqual(new Set());
    });

    test("the scan leaves out a piece a new instance holds at the same address, and finds the same piece anywhere else", () => {
      const words = encoder.encode("another activation's package");
      const pristine = new Uint8Array(4096);
      pristine.set(words, 2000);
      const memory = pristine.slice();
      const pieces = new Pieces().add("words", words, SECRET_PIECE, 4);
      expect(pieces.found(memory, pristine)).toEqual(new Set());
      expect(pieces.found(memory)).toEqual(new Set(["words"]));
      // A pristine memory smaller than this one (a memory that grew) leaves out only a piece it holds whole.
      const one = new Pieces().add("words", words.subarray(0, SECRET_PIECE), SECRET_PIECE, 4);
      expect(one.found(memory, pristine.subarray(0, 2000 + SECRET_PIECE))).toEqual(new Set());
      expect(one.found(memory, pristine.subarray(0, 2000 + SECRET_PIECE - 1))).toEqual(new Set(["words"]));
      memory.set(words, 3000);
      expect(pieces.found(memory, pristine)).toEqual(new Set(["words"]));
    });

    test("a dev device's file gives its three secrets even when one of them holds CBOR's header for a 32-byte string", () => {
      const [ark, first, second] = [plaintext(32), plaintext(32), plaintext(32)];
      first.set([0x58, 0x20], 10);
      const string = (bytes: Uint8Array): number[] => [0x58, 0x20, ...bytes];
      const file = new Uint8Array([0xa3, 0x63, ...encoder.encode("ark"), ...string(ark), 0x61, 0x61, ...string(first), 0x61, 0x62, ...string(second)]);
      expect(deviceSecrets(file)).toEqual({ ark, scalars: [first, second] });
    });

    test("between calls only what handles hold is there, and after dropAll nothing a new instance doesn't hold", async () => {
      const module = await release();
      const pristine = watched(module, { environment: "staging" });
      pristine.crypto.dropAll();
      const empty = pristine.memory().slice();

      const { crypto, memory } = watched(module, { environment: "staging" });
      const transient: string[] = [];
      const between = (when: string, pieces: Pieces): void => {
        transient.push(...[...pieces.found(memory(), empty)].map((label) => `${when}: ${label}`));
      };

      const device = crypto.createDevDevice();
      const epochs = ["connectors", "conversation", "core", "files"].map((scope) => ({ scope, epoch: 1, from: T0 }));
      const opened = ok(crypto.openChain({ heads: [ok(device.genesis({ at: T0, epochs })).head], pinned: null }));
      const { chain, account } = opened;
      const file = device.export();
      const own = deviceSecrets(file);
      const scopes: [string, number][] = [...epochs.map((epoch): [string, number] => [epoch.scope, 1]), ["core", 2]];
      const secrets = await accountSecrets(own.ark, scopes);
      for (const [index, scalar] of own.scalars.entries()) {
        secrets.set(`dev es256 ${index}`, scalar);
      }

      const { words, wrap } = device.recovery(chain);
      const wordPieces = new Pieces().add("recovery words", encoder.encode(words), SECRET_PIECE, 4);
      const recovered = ok(crypto.recoverDevDevice({ chain, words, wrap })).device;
      for (const [index, scalar] of deviceSecrets(recovered.export()).scalars.entries()) {
        secrets.set(`recovered device es256 ${index}`, scalar);
      }
      between("after recovery", wordPieces);

      const later = T0 + HOUR;
      const entries = [...epochs.slice(0, 3), { scope: "core", epoch: 2, from: later }, ...epochs.slice(3)].map((epoch) => device.epochEntry(epoch));
      const members = { seq: 1, account, prev: chain.last().head, at: later, devices: [device.deviceEntry()], scopes: entries };
      ok(chain.extend(ok(device.signHead(members)).head));
      const activation = crypto.createActivation();
      const released = [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
        { scope: "core", epoch: 2 },
      ];
      const session = { kind: "session", account, bundle: chain.last().head, scopes: released, nbf: later, exp: later + HOUR, reads: 100, aud: activation.id };
      const intent = ok(device.sign("intent", session, "background")).signed;
      ok(
        activation.openIntentKeys({ chain, intent, now: later + 1, sealed: ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed }),
      );

      const big = plaintext(65_536 * 2 + 1234);
      const small = plaintext(100);
      const plaintexts = new Pieces().add("big plaintext", big, PLAINTEXT_PIECE, 1).add("small plaintext", small, PLAINTEXT_PIECE, 1);
      const ctx = { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 };
      const envelope = ok(activation.seal({ chain, scope: "core", ctx, plaintext: big, now: later + 2 })).envelope;
      between("after seal", plaintexts);
      expect(ok(activation.open({ chain, scope: "core", ctx, envelope, now: later + 2 })).plaintext).toEqual(big);
      between("after your Sylo's open", plaintexts);
      ok(device.open({ chain, scope: "core", ctx, envelope, authenticated: true }));
      between("after a device's open", plaintexts);
      const old = ok(device.seal({ chain, scope: "core", ctx: { ...ctx, id: "m2" }, plaintext: small, now: T0 + 5 })).envelope;
      expect(ok(activation.rewrap({ chain, scope: "core", ctx: { ...ctx, id: "m2" }, envelope: old, now: later + 3 })).envelope).not.toBeNull();
      between("after a rewrap", plaintexts);
      const tampered = tamperedWith(envelope);
      expect(activation.open({ chain, scope: "core", ctx, envelope: tampered, now: later + 3 }).ok).toBe(false);
      expect(device.open({ chain, scope: "core", ctx, envelope: tampered, authenticated: true }).ok).toBe(false);
      between("after opens refused mid-way", plaintexts);
      const files = { use: "record", scope: "files", kind: "doc", id: "d", version: 1 };
      const waiting = ok(chain.sealToCurrent({ scope: "files", ctx: files, plaintext: small, now: later + 4 })).envelope;
      expect(device.open({ chain, scope: "files", ctx: files, envelope: waiting, authenticated: true })).toEqual({ ok: false, code: "not_authenticated" });
      const entry = ok(device.logEntry({ chain, intent: small, at: later, now: later + 4 })).envelope;
      ok(device.open({ chain, scope: "core", ctx: { use: "unlock-log", account }, envelope: entry, authenticated: false }));
      between("after an unauthenticated seal and open", plaintexts);

      const master = realRandom(new Uint8Array(32));
      secrets.set("worker master", master.slice());
      await addEd25519(secrets, "worker signing", await hkdf(master, tagged("keyrelease-sign")));
      await addRecipient(secrets, "worker recipient", await hkdf(master, tagged("keyrelease-recipient")));
      const worker = crypto.importKeyRelease(master);
      const routine = {
        kind: "routine",
        account,
        bundle: chain.last().head,
        scopes: [{ scope: "core", epoch: 2 }],
        nbf: later,
        exp: later + 86_400_000,
        reads: 10,
        routine: "AAECAwQFBgcICQoLDA0ODw",
        schedule: { every: "weekday" },
        releases: 5,
      };
      const routineIntent = ok(device.sign("intent", routine, "passcode")).signed;
      const deposit = ok(device.deposit({ keyreleasePk: worker.recipientPk, intent: routineIntent })).deposit;
      const opening = ok(worker.redeem({ chain, intent: routineIntent, now: later + 1, deposit, cancelled: [] }));
      const redemption = {
        chain,
        intent: routineIntent,
        now: later + 2,
        deposit,
        cancelled: [],
        activationKey: activation.keyObject,
        seq: 1,
        scopes: opening.releasable,
        due: later + 1,
      };
      const { receipt, release: sealedRelease } = ok(worker.release(redemption));
      ok(activation.openRelease({ chain, keyreleasePk: worker.signPk, receipt, intent: routineIntent, release: sealedRelease }));
      const service = realRandom(new Uint8Array(32));
      await addEd25519(secrets, "service", service);
      const key = crypto.importServiceKey(service.slice());
      key.sign({
        key: "edge",
        method: "GET",
        target: "/",
        account: "AAAA",
        time: "1",
        nonce: "AAAAAAAAAAAAAAAAAAAAAA",
        body: new Uint8Array(),
      });
      ok(device.logEntry({ chain, intent: encoder.encode("x"), at: later, now: later + 1 }));
      ok(chain.sealLogEntry({ entry: { event: "release", receipt }, at: later, now: later + 1 }));
      ok(crypto.importDevDevice(file)).device.info();
      file.fill(0);
      between("after the rest", plaintexts);
      between("after the rest", wordPieces);

      // What the handles hold is there, which shows the derivations above are the core's; what none holds isn't, anywhere.
      const held = secretPieces(secrets).found(memory(), empty);
      for (const label of ["ark", "scope secret conversation/1", "scope secret core/1", "scope secret core/2", "worker recipient secret", "service seed"]) {
        expect(held, label).toContain(label);
      }
      expect(transient).toEqual([]);

      crypto.dropAll();
      const after = memory();
      expect([...secretPieces(secrets).found(after, empty)]).toEqual([]);
      expect([...plaintexts.found(after, empty)]).toEqual([]);
      expect([...wordPieces.found(after, empty)]).toEqual([]);
      expect(highEntropyBlocks(after, empty)).toEqual([]);
    });
  });
}
