// A restore's hand-off checked at any size, through the package's API in whichever runtime imports this: the records reach the core a few at a
// time as held records (crypto objects spec 1.60, rule 194), so a restore whose envelopes together are far more than one call carries is checked
// as one that fits is, and the core's refusals for a record changed, left out or another request's are the same.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type Handoff, SyloCrypto } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const ENVIRONMENT = "staging";
/** The instance's default `maxCallBytes` (2 MiB) and the room a call's own framing takes of it: what a vault's envelopes together pass. */
const DEFAULT_CALL_BYTES = 2_097_152;

type Cbor = string | number | Uint8Array | readonly Cbor[] | { readonly [key: string]: Cbor };

function head(major: number, value: number): number[] {
  if (value < 24) {
    return [(major << 5) | value];
  }
  if (value < 256) {
    return [(major << 5) | 24, value];
  }
  if (value < 65_536) {
    return [(major << 5) | 25, value >> 8, value & 255];
  }
  return [(major << 5) | 26, (value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) {
      return (a[index] as number) - (b[index] as number);
    }
  }
  return a.length - b.length;
}

/** The profile's canonical CBOR (crypto objects spec, rule 10) of the few kinds of value a hand-off's signed input holds. */
function cbor(value: Cbor): number[] {
  if (typeof value === "number") {
    return head(0, value);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return [...head(3, bytes.length), ...bytes];
  }
  if (value instanceof Uint8Array) {
    return [...head(2, value.length), ...value];
  }
  if (Array.isArray(value)) {
    return [...head(4, value.length), ...value.flatMap((item) => cbor(item))];
  }
  const members = Object.entries(value as { readonly [key: string]: Cbor })
    .map(([name, item]) => [cbor(name), cbor(item)] as const)
    .sort((a, b) => compare(a[0], b[0]));
  return [...head(5, members.length), ...members.flatMap(([name, item]) => [...name, ...item])];
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(data)));
}

/** A restore of `count` records of `size` bytes of envelope each, and a blob, signed as the restore key signs it (backend API spec, rule 41). */
async function restore(count: number, size: number): Promise<{ readonly key: Uint8Array; readonly account: Uint8Array; readonly handoff: Handoff }> {
  const pair = (await globalThis.crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as {
    privateKey: CryptoKey;
    publicKey: CryptoKey;
  };
  const key = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
  const account = new Uint8Array(32).fill(2);
  const request = new Uint8Array(16).fill(1);
  const records = Array.from({ length: count }, (_, index) => ({
    scope: index % 2 === 0 ? "core" : "vault",
    kind: "login",
    id: `id-${index}`,
    version: 1 + (index % 4),
    envelope: new Uint8Array(size).fill(index % 251),
  }));
  const blobs = [{ id: "blob-1", scope: "core", digest: new Uint8Array(32).fill(5) }];
  const digests = await Promise.all(
    records.map(async (record) => ({ scope: record.scope, kind: record.kind, id: record.id, version: record.version, digest: await sha256(record.envelope) })),
  );
  const message = Uint8Array.from(cbor(["sylo/v1/restore-handoff", ENVIRONMENT, account, request, digests, blobs]));
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, message));
  return { key, account, handoff: { request, records, blobs, sig } };
}

export function defineHeldTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a restore's hand-off checked at any size in ${runtime}`, () => {
    test("a restore of far more than one call carries is checked, whatever its records number", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: ENVIRONMENT });
      // 3,000 records of 1 KiB each are about 3 MiB of envelopes: more than the default call cap, so one call could never have carried them.
      const { key, account, handoff } = await restore(3000, 1024);
      expect(handoff.records.reduce((total, record) => total + record.envelope.length, 0)).toBeGreaterThan(DEFAULT_CALL_BYTES);
      const checked = crypto.verifyHandoff({ keys: [key], account, pending: handoff.request, handoff, now: T0 });
      if (!checked.ok) {
        throw new Error(`refused: ${checked.code}`);
      }
      expect(checked.records).toHaveLength(3000);
      expect(checked.blobs).toEqual([{ id: "blob-1", scope: "core", digest: new Uint8Array(32).fill(5) }]);
      // Each is its address and the digest of its envelope, in the order the hand-off carried them.
      const last = handoff.records[2999] as (typeof handoff.records)[number];
      expect(checked.records[2999]).toEqual({ scope: last.scope, kind: last.kind, id: last.id, version: last.version, digest: await sha256(last.envelope) });
      expect(checked.records.map((record) => record.id).slice(0, 3)).toEqual(["id-0", "id-1", "id-2"]);
    }, 120_000);

    test("a restore of none, of one, and of what one call carries, is checked as any other", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: ENVIRONMENT });
      for (const count of [0, 1, 40]) {
        const { key, account, handoff } = await restore(count, 512);
        const checked = crypto.verifyHandoff({ keys: [key], account, pending: handoff.request, handoff, now: T0 });
        expect(checked.ok && checked.records.length).toBe(count);
      }
    });

    test("a hand-off with a record changed or left out, another request, no pending request or another key is refused, and leaves nothing held", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: ENVIRONMENT });
      const { key, account, handoff } = await restore(400, 8192);
      const refused = { ok: false, code: "handoff_refused" };
      const changed = handoff.records.map((record, index) => (index === 250 ? { ...record, envelope: record.envelope.map((byte) => byte ^ 1) } : record));
      const other = (await restore(1, 8)).key;
      // Each refusal ends the set the records were held in. The core keeps eight at once, so a refusal that left one behind would stop the ninth.
      for (let round = 0; round < 4; round += 1) {
        expect(crypto.verifyHandoff({ keys: [key], account, pending: handoff.request, handoff: { ...handoff, records: changed }, now: T0 })).toEqual(refused);
        expect(
          crypto.verifyHandoff({ keys: [key], account, pending: handoff.request, handoff: { ...handoff, records: handoff.records.slice(1) }, now: T0 }),
        ).toEqual(refused);
        expect(crypto.verifyHandoff({ keys: [key], account, pending: new Uint8Array(16).fill(9), handoff, now: T0 })).toEqual(refused);
        expect(crypto.verifyHandoff({ keys: [key], account, pending: null, handoff, now: T0 })).toEqual(refused);
        expect(crypto.verifyHandoff({ keys: [other], account, pending: handoff.request, handoff, now: T0 })).toEqual(refused);
      }
      expect(crypto.verifyHandoff({ keys: [key], account, pending: handoff.request, handoff, now: T0 }).ok).toBe(true);
    }, 120_000);
  });
}
