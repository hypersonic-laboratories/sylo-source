// For tests only: the web-device operations of core.ts faked in TypeScript, until PR7w's module is the one the tests load. Sealing is the real
// `RestKey` (ChaCha20-Poly1305 under a key of the purpose), so what it proves is what the page does with its keys: which key it hands to which
// slot, and that a `vault` row opens only under the vault key. The proofs are the body followed by WebCrypto's signature, so a stand-in backend
// can check the page signed with the background key. Nothing here is a core: no scope secret exists, only a marker sealed in its place.

import { createHash } from "node:crypto";
import type { RestKey, WebDevice } from "@sylo/crypto";
import { concat } from "./bytes.ts";
import type { SealedScope, WebDeviceCore } from "./core.ts";

const encoder = new TextEncoder();
const u64 = (value: number): Uint8Array => {
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  view.setUint32(0, Math.floor(value / 2 ** 32));
  view.setUint32(4, value % 2 ** 32);
  return out;
};

/** The device handles this core made, with the epochs each holds. */
export class FakeHandles {
  readonly epochs = new Map<unknown, { scope: string; epoch: number }[]>();
  readonly dropped = new Set<unknown>();
}

export function fakeCore(handles = new FakeHandles()): WebDeviceCore & { readonly handles: FakeHandles } {
  const heldBy = (device: unknown): { scope: string; epoch: number }[] => {
    let held = handles.epochs.get(device);
    if (held === undefined) {
      held = [{ scope: "vault", epoch: 1 }];
      handles.epochs.set(device, held);
    }
    return held;
  };
  const keyOf = (scope: string, keys: { unlock: RestKey; vault: RestKey }): RestKey => (scope === "vault" ? keys.vault : keys.unlock);
  const prepared = (...parts: Uint8Array[]) => {
    const body = concat(...parts);
    return { ok: true as const, body, message: body };
  };
  const signed = (tag: number, body: Uint8Array, signature: Uint8Array) => concat(Uint8Array.of(tag), body, signature);
  return {
    handles,
    sealRest: (device, keys) => {
      const recipient = keys.unlock.seal(encoder.encode("recipient"));
      if (!recipient.ok) {
        return { ok: false, code: "invalid_key" };
      }
      const scopes: SealedScope[] = [];
      for (const { scope, epoch } of heldBy(device)) {
        const sealed = keyOf(scope, keys).seal(encoder.encode(`${scope}/${epoch}`));
        if (!sealed.ok) {
          return { ok: false, code: "invalid_key" };
        }
        scopes.push({ scope, epoch, sealed: sealed.sealed });
      }
      return { ok: true, recipient: recipient.sealed, scopes };
    },
    openRest: (input) => {
      if (!input.unlock.open(input.recipient).ok) {
        return { ok: false, code: "open_failed" };
      }
      const held: { scope: string; epoch: number }[] = [];
      for (const each of input.scopes) {
        if (!keyOf(each.scope, input).open(each.sealed).ok) {
          return { ok: false, code: "open_failed" };
        }
        held.push({ scope: each.scope, epoch: each.epoch });
      }
      const webDevice = { drop: () => handles.dropped.add(webDevice) } as unknown as WebDevice;
      handles.epochs.set(webDevice, held);
      return { ok: true, webDevice };
    },
    openScopeWrap: (device, input) => {
      if (input.envelope.length === 0) {
        return { ok: false, code: "key_mismatch" };
      }
      heldBy(device).push({ scope: input.scope, epoch: input.epoch });
      return { ok: true, scope: input.scope, epoch: input.epoch };
    },
    epochs: (device) => heldBy(device),
    prepareRequestProof: (input) => prepared(input.account, input.bundle, input.by, input.request, u64(input.at)),
    prepareConnectionProof: (input) => prepared(input.account, input.bundle, input.by, input.aud, input.challenge),
    finishProof: (input) => ({ ok: true, proof: signed(input.type === "request" ? 1 : 2, input.body, input.signature) }),
    prepareRetire: (input) => prepared(input.account, input.bundle, input.by, input.device, u64(input.at)),
    finishRetire: (input) => ({ ok: true, cancel: signed(3, input.body, input.signature) }),
    // A Locked statement's body is the members as JSON, and its challenge the hash of it, so a test can see what the passkey was asked to sign.
    prepareLockStatement: (input) => {
      const text = (bytes: Uint8Array | undefined) => (bytes === undefined ? null : Buffer.from(bytes).toString("base64url"));
      const members = {
        type: input.kind === "open" ? "lock-open" : "lock-put",
        account: text(input.account),
        bundle: text(input.bundle),
        device: text(input.device),
        by: text(input.by),
        lock: text(input.lock),
        kid: text(input.kid),
        items: [...input.items].sort(),
        work: input.work ?? null,
        activation: text(input.activation),
        nbf: input.nbf,
        exp: input.exp,
      };
      const body = encoder.encode(JSON.stringify(members));
      return { ok: true, body, challenge: createHash("sha256").update(body).digest("base64url") };
    },
    finishLockStatement: (input) => ({ ok: true, statement: signed(4, input.body, input.sig) }),
  };
}

/** The body and signature of a fake proof or statement, for a stand-in backend to check. */
export function splitSigned(bytes: Uint8Array): { readonly tag: number; readonly body: Uint8Array; readonly signature: Uint8Array } {
  return { tag: bytes[0] ?? 0, body: bytes.slice(1, bytes.length - 64), signature: bytes.slice(bytes.length - 64) };
}
