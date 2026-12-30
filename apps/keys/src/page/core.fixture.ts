// For tests only: the web-device operations of core.ts faked in TypeScript, until PR7w's module is the one the tests load. Sealing is the real
// `RestKey` (ChaCha20-Poly1305 under a key of the purpose), so what it proves is what the page does with its keys: which key it hands to which
// slot, and that a `vault` row opens only under the vault key. The proofs are the body followed by WebCrypto's signature, so a stand-in backend
// can check the page signed with the background key. Nothing here is a core: no scope secret exists, only a marker sealed in its place.

import { createHash } from "node:crypto";
import type { RestKey, TalkCard, WebDevice, WebTalkKeys } from "@sylo/crypto";
import { concat } from "./bytes.ts";
import type { OpenedTalk, SealedScope, TalkHandle, WebDeviceCore, WebTalkCore } from "./core.ts";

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

export function fakeCore(handles = new FakeHandles(), talk?: WebTalkCore): WebDeviceCore & { readonly handles: FakeHandles } {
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
    ...(talk === undefined ? {} : { talk }),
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

// ---- a browser's talk secrets (rules 389 and 390), faked ----------------------------------------------------------------------------------------

/** A fake talk wrap: the number and `t` in the clear, and the device it is for, which the fake checks as the core checks the wrap's context. */
export function fakeWrap(input: { readonly device: Uint8Array; readonly rotations: number; readonly n: number; readonly t: Uint8Array }): Uint8Array {
  return encoder.encode(JSON.stringify({ device: b64(input.device), rotations: input.rotations, n: input.n, t: b64(input.t) }));
}

/** A fake talk card of the account: its number and the two keys `t` gives. The fake's check refuses one whose `account` isn't the chain's. */
export function fakeCard(input: { readonly account: Uint8Array; readonly rotations: number; readonly n: number; readonly t: Uint8Array }): Uint8Array {
  const { pk, spk } = talkPublic(input.t);
  return encoder.encode(JSON.stringify({ account: b64(input.account), rotations: input.rotations, n: input.n, pk: b64(pk), spk: b64(spk) }));
}

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const unb64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "base64url"));
const digest = (...parts: (string | Uint8Array)[]): Uint8Array => {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
  }
  return new Uint8Array(hash.digest());
};

/** The public keys a talk secret gives, in the fake: hashes of it, never it. */
export function talkPublic(t: Uint8Array): { readonly pk: Uint8Array; readonly spk: Uint8Array } {
  return { pk: digest("pk", t), spk: digest("spk", t) };
}

/** What a fake talk handle was asked, and what it holds. */
export interface FakeTalkCall {
  readonly call: string;
  readonly input: Record<string, unknown>;
}

/** The fake core's talk handles: every one made, the calls each was asked and which were dropped. */
export class FakeTalk {
  readonly handles: { readonly rotations: number; readonly n: number; readonly t: Uint8Array; readonly calls: FakeTalkCall[]; dropped: boolean }[] = [];
  /** Wraps opened, by number. */
  readonly opened: string[] = [];
  /** The devices the fake's wraps are checked against: the web device handle's id, which the fake can't read from the handle. */
  device: Uint8Array | undefined;
  /** The account the fake's cards are checked against. */
  account: Uint8Array | undefined;
}

/**
 * The talk calls of core.ts faked: a wrap opens when it names the device (`talk.device`); the secret is sealed at rest with the real `RestKey`; a card checks
 * when it names `talk.account`. Each handle holds `t` as an own, enumerable member and each result carries it beside what the core would give, so a page
 * that passed a result or a handle on whole would carry `t` across: the tests look for its bytes in everything the page sends.
 */
export function fakeTalkCore(talk = new FakeTalk(), options: { readonly cache?: boolean } = {}): WebTalkCore & { readonly fake: FakeTalk } {
  const handleFor = (rotations: number, n: number, t: Uint8Array): OpenedTalk => {
    const record: FakeTalk["handles"][number] = { rotations, n, t, calls: [], dropped: false };
    talk.handles.push(record);
    const asked =
      <T extends object>(call: string, answer: (input: Record<string, unknown>) => T) =>
      (input: object) => {
        if (record.dropped) {
          throw new Error("dropped");
        }
        record.calls.push({ call, input: input as Record<string, unknown> });
        return { ok: true as const, ...answer(input as Record<string, unknown>), t };
      };
    const words = (input: Record<string, unknown>) => String(input.chat);
    const handle = {
      t,
      secret: t,
      openKeySet: asked("openKeySet", () => ({})),
      openMessage: asked("openMessage", (input) => ({
        message: {
          chat: words(input),
          epoch: input.epoch,
          from: input.from,
          card: { rotations, n },
          id: input.id,
          count: 1,
          prev: new Uint8Array(32),
          words: "hello from a phone",
          seen: { seq: 0, run: new Uint8Array(32) },
          log: { n: 2, id: new Uint8Array(32).fill(2) },
          at: 1,
          secret: t,
        },
        signed: digest("signed", t),
        hash: digest("hash", t),
      })),
      openInvite: asked("openInvite", () => ({ name: "Friday dinner", salt: new Uint8Array(16).fill(1), n: 3 })),
      openGroupName: asked("openGroupName", (input) => ({
        name: "Friday dinner",
        salt: new Uint8Array(16).fill(1),
        n: 3,
        people: (input.people as { account: Uint8Array }[]).map(({ account }) => ({ account, name: "Ben", salt: new Uint8Array(16).fill(2), n: 4, t })),
      })),
      openMemberName: asked("openMemberName", () => ({ name: "Ben", salt: new Uint8Array(16).fill(2) })),
      makeKeySet: asked("makeKeySet", (input) => ({ set: digest("set", String(input.chat)) })),
      sealMessage: asked("sealMessage", (input) => ({
        id: new Uint8Array(16).fill(7),
        envelope: digest("envelope", String(input.words)),
        hash: digest("hash", String(input.words)),
      })),
      makeRemoval: asked("makeRemoval", () => ({ removal: digest("removal") })),
      makeCardEntries: asked("makeCardEntries", () => ({ entries: [digest("entry-1"), digest("entry-2")] })),
      makeAlert: asked("makeAlert", () => ({ alert: new Uint8Array(2304).fill(9) })),
      makeGroupAlert: asked("makeGroupAlert", (input) => ({
        body: digest("body"),
        parts: (input.to as Uint8Array[]).map((to) => ({ account: digest("account", to), part: digest("part", to), t })),
      })),
      // Calls a web device's handle refuses as the caller's misuse: the page has no way to reach them.
      sealAlertKeys: () => {
        throw new Error("misuse");
      },
      drop: () => {
        record.dropped = true;
      },
    };
    return { keys: { rotations, n, ...talkPublic(t), t } as WebTalkKeys, talk: handle as unknown as TalkHandle };
  };
  const tOf = (handle: TalkHandle): Uint8Array => (handle as unknown as { t: Uint8Array }).t;
  const cache = (slot: string, sealed: Uint8Array) => concat(encoder.encode(`${slot}\n`), sealed);
  return {
    fake: talk,
    openTalkWrap: (_device, input) => {
      let read: { device: string; rotations: number; n: number; t: string };
      try {
        read = JSON.parse(new TextDecoder().decode(input.envelope));
      } catch {
        return { ok: false, code: "invalid_envelope" };
      }
      if (talk.device === undefined || read.device !== b64(talk.device) || read.rotations !== input.rotations || read.n !== input.n) {
        return { ok: false, code: "wrong_context" };
      }
      talk.opened.push(`${input.rotations}/${input.n}`);
      return { ok: true, ...handleFor(input.rotations, input.n, unb64(read.t)) };
    },
    sealTalkRest: (_device, input) => {
      const t = tOf(input.talk);
      const held = talk.handles.find((each) => each.t === t);
      const sealed = input.rest.seal(encoder.encode(JSON.stringify({ rotations: held?.rotations, n: held?.n, t: b64(t) })));
      return sealed.ok ? { ok: true, sealed: sealed.sealed } : { ok: false, code: "invalid_key" };
    },
    openTalkRest: (_device, input) => {
      const opened = input.rest.open(input.sealed);
      if (!opened.ok) {
        return { ok: false, code: "open_failed" };
      }
      const read = JSON.parse(new TextDecoder().decode(opened.plaintext)) as { rotations: number; n: number; t: string };
      return read.rotations === input.rotations && read.n === input.n
        ? { ok: true, ...handleFor(read.rotations, read.n, unb64(read.t)) }
        : { ok: false, code: "open_failed" };
    },
    verifyOwnTalkCard: (_chain, card) => {
      let read: { account: string; rotations: number; n: number; pk: string; spk: string };
      try {
        read = JSON.parse(new TextDecoder().decode(card));
      } catch {
        return { ok: false, code: "invalid_object" };
      }
      if (talk.account === undefined || read.account !== b64(talk.account)) {
        return { ok: false, code: "wrong_account" };
      }
      const checked: TalkCard = {
        account: unb64(read.account),
        rotations: read.rotations,
        n: read.n,
        pk: unb64(read.pk),
        spk: unb64(read.spk),
        apk: new Uint8Array(),
        head: 0,
      };
      return { ok: true, ...checked };
    },
    ...(options.cache === false
      ? {}
      : {
          sealChats: (_device, input) => ({ ok: true, sealed: cache(input.slot, digest("sealed", input.plaintext)) }),
          openChats: (_device, input) => {
            const prefix = encoder.encode(`${input.slot}\n`);
            const slot = input.envelope.subarray(0, prefix.length);
            return Buffer.from(slot).equals(Buffer.from(prefix)) ? { ok: true, plaintext: encoder.encode("kept") } : { ok: false, code: "wrong_context" };
          },
        }),
  };
}
