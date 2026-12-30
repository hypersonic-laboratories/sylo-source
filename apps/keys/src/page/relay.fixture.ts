// For tests only: the backend's pairing and device routes for one account, in memory, with a phone that approves (the real crypto core on a
// dev device, as crypto/wasm/test/shared/web-join.ts drives one). The relay may swap what it relays, and it checks what the key page sends:
// the head it stores must extend the chain, a request proof must be signed by the entry's background key, the retire statement by the same.

import { createPublicKey, createVerify } from "node:crypto";
import { type BundleChain, type DevDevice, type Pairing, SyloCrypto } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import type { PlaceToken } from "@sylo/protocol/api/routes";
import { LOOKUP_LENGTH, PAIRING_ALPHABET, readCode } from "@sylo/protocol/pairing-code";
import { sameBytes, toBase64url } from "./bytes.ts";
import { splitSigned } from "./core.fixture.ts";
import type { Answered, ClaimedSession, Polled, Prove, ProvenRequest, Relay, Tokens } from "./relay.ts";

export const T0 = 1_790_000_000_000;
export const USER = "user-1";
const PLACE: PlaceToken = { country: "MX", region: "Mexico City", city: "Mexico City", at: 0, key: "edge-1", sig: "A".repeat(86) };

function ok<T>(outcome: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** The P-256 verification of a raw r||s signature, as the backend does under the chain's key. */
export function verifyRaw(pk: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  const key = createPublicKey({
    // biome-ignore lint/security/noSecrets: the fixed DER prefix of a P-256 public key.
    key: Buffer.concat([Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex"), pk]),
    format: "der",
    type: "spki",
  });
  return createVerify("SHA256").update(message).verify({ key, dsaEncoding: "ieee-p1363" }, signature);
}

interface Row {
  id: Uint8Array;
  exp: number;
  share: Uint8Array;
  ticket: string;
  lookup: string;
  state: "open" | "answered" | "offered" | "claimed" | "declined";
  responder?: Uint8Array;
  responderPairing?: Pairing;
  offer?: Uint8Array;
  transfer?: Uint8Array;
}

export interface World {
  readonly time: { now: number };
  readonly relay: Relay;
  readonly heads: Uint8Array[];
  readonly registered: string[];
  readonly cancels: Uint8Array[];
  readonly asked: string[];
  readonly session: ClaimedSession;
  /** Whether the phone types the code the page shows and approves the offer as it arrives. */
  auto: { type: boolean; approve: boolean; decline: boolean };
  /** The code the page showed last. */
  shown: string | undefined;
  /** What the relay answers with when it is down. */
  down: boolean;
  /** The scope wraps served to the device. */
  wraps: { scope: string; epoch: number; envelope: Uint8Array }[];
  /** The talk wraps served to the device (backend API rule 244), and the code the route refuses with instead, when set (production's `closed`). */
  talkWraps: { rotations: number; n: number; envelope: Uint8Array }[];
  talkRefusal: string | undefined;
  /** The account's newest talk card `get_person` answers (backend API rule 237), none unless set, and the code it refuses with instead, when set. */
  ownTalkCard: Uint8Array | undefined;
  ownTalkRefusal: string | undefined;
  /** The tokens `renew` hands out. */
  renewed: number;
  phone: { readonly crypto: SyloCrypto; readonly device: DevDevice; readonly chain: BundleChain };
  type(display: string): void;
  approve(): void;
  /** Drops a device from the account (the phone's removal): a head with a lapsed entry. */
  removeDevices(): void;
  clock(): number;
  wait(ms: number): Promise<void>;
}

/** The relay and phone for `environment`: the phone's core must be the page's, since the environment is part of what a pairing derives. */
export async function world(environment: "production" | "staging" | "preview" | "local" = "staging"): Promise<World> {
  const module = await loadKeyPageModule();
  const phoneCrypto = SyloCrypto.instantiate(module, { environment });
  const device = phoneCrypto.createDevDevice();
  const epochs = ["conversation", "core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const genesis = ok(device.genesis({ at: T0, epochs })).head;
  const opened = ok(phoneCrypto.openChain({ heads: [genesis], pinned: null }));
  const heads = [genesis];
  const rows = new Map<string, Row>();
  const time = { now: T0 + 10 };
  const session: { -readonly [K in keyof ClaimedSession]: ClaimedSession[K] } = {
    session: toBase64url(new Uint8Array(32).fill(5)),
    backendToken: "backend-1",
    edgeToken: "edge-1",
    expires: T0 + 3_600_000,
    user: USER,
  };
  const state: World = {
    time,
    heads,
    registered: [],
    cancels: [],
    asked: [],
    session,
    auto: { type: true, approve: true, decline: false },
    shown: undefined,
    down: false,
    wraps: [],
    talkWraps: [],
    talkRefusal: undefined,
    ownTalkCard: undefined,
    ownTalkRefusal: undefined,
    renewed: 0,
    phone: { crypto: phoneCrypto, device, chain: opened.chain },
    relay: undefined as unknown as Relay,
    type: () => undefined,
    approve: () => undefined,
    removeDevices: () => undefined,
    clock: () => time.now,
    wait: async (ms) => {
      time.now += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
  const done = <T>(route: string, value: T): Answered<T> => {
    state.asked.push(`${route} 200`);
    return { ok: true, value };
  };
  const refused = <T>(route: string, code: string): Answered<T> => {
    state.asked.push(`${route} ${code}`);
    return { ok: false, code };
  };
  const byId = (id: Uint8Array): Row | undefined => rows.get(toBase64url(id));
  /** Whether `proof` is a request proof the entry's background key made for `req`: the core's own check on the chain where the proof is the
   * core's (a real web device), else the fake core's split proof (core.fixture.ts). */
  const proven = (entry: Uint8Array, proof: Uint8Array, req: ProvenRequest): boolean => {
    const digest = phoneCrypto.requestDigest(req);
    if (opened.chain.verifyRequestProof({ proof, request: digest, presence: false, now: time.now }).ok) {
      return true;
    }
    const split = splitSigned(proof);
    const background = entryKeys(entry).find((key) => key.role === "background");
    return background !== undefined && verifyRaw(background.pk, split.body, split.signature);
  };
  const entryKeys = (entryId: Uint8Array): readonly { readonly role: string; readonly pk: Uint8Array }[] =>
    opened.chain.last().devices.find((each) => sameBytes(each.id, entryId))?.keys ?? [];

  state.type = (display) => {
    const read = readCode(display);
    if (!read.ok) {
      throw new Error(`the page showed a code that doesn't read: ${read.code}`);
    }
    const { lookup, secret } = read;
    const row = [...rows.values()].find((each) => each.lookup === lookup);
    if (row === undefined) {
      return;
    }
    const scanned = phoneCrypto.joinPairing({ kind: "device", initiator: "joiner", exp: row.exp, pairing: row.id, secret });
    ok(scanned.pairing.finish({ peer: row.share, now: time.now }));
    row.responder = scanned.share;
    row.responderPairing = scanned.pairing;
    row.state = "answered";
  };
  state.approve = () => {
    const row = [...rows.values()].find((each) => each.state === "offered");
    if (row === undefined || row.responderPairing === undefined || row.offer === undefined) {
      return;
    }
    if (state.auto.decline) {
      row.state = "declined";
      return;
    }
    const offer = ok(row.responderPairing.openOffer({ chain: opened.chain, box: row.offer }));
    const members = ok(opened.chain.changeMembers({ add: offer.device ?? {}, at: time.now })).members;
    const statement = ok(device.sign("device-change", members, "passcode")).signed;
    const { head } = ok(device.signChangeHead({ chain: opened.chain, statement, entry: offer.device ?? {}, at: time.now }));
    row.transfer = ok(row.responderPairing.transferWeb({ chain: opened.chain, head, device })).box;
    row.state = "claimed";
  };
  state.removeDevices = () => {
    const web = opened.chain
      .last()
      .devices.filter((each) => each.keys.some((key) => key.role === "passkey"))
      .map((each) => each.id);
    const head = ok(device.signLapsedHead({ chain: opened.chain, retired: web, at: time.now })).head;
    if (head !== null) {
      ok(opened.chain.extend(head));
      heads.push(head);
    }
  };

  let lookups = 0;
  const request = (route: string, backendToken: string): boolean => {
    if (state.down) {
      return false;
    }
    if (backendToken === session.backendToken) {
      return true;
    }
    state.asked.push(`${route} unauthenticated`);
    return false;
  };
  const relay: Relay = {
    postPairing: async (made) => {
      if (state.down) {
        return { ok: false, code: "network" };
      }
      lookups += 1;
      const lookup = Array.from({ length: LOOKUP_LENGTH }, (_, index) => PAIRING_ALPHABET.charAt((lookups * 7 + index * 3) % PAIRING_ALPHABET.length)).join("");
      rows.set(toBase64url(made.id), { id: made.id, exp: made.exp, share: made.share, ticket: toBase64url(made.ticket), lookup, state: "open" });
      return done("post_pairing", { lookup, exp: made.exp });
    },
    pollPairing: async (pairing, ticket) => {
      const row = byId(pairing);
      if (state.down) {
        return { ok: false, code: "network" };
      }
      if (row === undefined || row.ticket !== toBase64url(ticket)) {
        return refused("poll_pairing", "pairing_not_found");
      }
      if (row.state === "open" && state.auto.type && state.shown !== undefined) {
        state.type(state.shown);
      }
      const polled: Polled = {
        state: row.state,
        ...(row.responder === undefined || row.state === "open" ? {} : { share: row.responder }),
        ...(row.state === "claimed" ? { transfer: row.transfer, session } : {}),
      };
      return done("poll_pairing", polled);
    },
    postOffer: async (pairing, body) => {
      const row = byId(pairing);
      if (row === undefined || row.ticket !== toBase64url(body.ticket)) {
        return refused("post_offer", "pairing_not_found");
      }
      row.offer = body.offer;
      row.state = "offered";
      if (state.auto.approve) {
        queueMicrotask(() => state.approve());
      }
      return done("post_offer", {});
    },
    place: async () => (state.down ? { ok: false, code: "network" } : done("edge_place", { ...PLACE, at: time.now })),
    getBundle: async (token) =>
      request("get_bundle", token) ? done("get_bundle", [...heads]) : { ok: false, code: state.down ? "network" : "unauthenticated" },
    postHead: async (token, head) => {
      if (!request("post_bundle_head", token)) {
        return { ok: false, code: "unauthenticated" };
      }
      const chain = phoneCrypto.openChain({ heads: [...heads, head], pinned: null });
      if (!chain.ok) {
        return refused("post_bundle_head", "bundle_refused");
      }
      chain.chain.drop();
      if (!sameBytes(heads.at(-1) ?? new Uint8Array(), head)) {
        heads.push(head);
        ok(opened.chain.extend(head));
      }
      return done("post_bundle_head", {});
    },
    putDevice: async (token, entry, platform, prove: Prove) => {
      if (!request("put_device", token)) {
        return { ok: false, code: "unauthenticated" };
      }
      const req: ProvenRequest = { method: "PUT", target: `/v1/devices/${toBase64url(entry)}`, body: new TextEncoder().encode(JSON.stringify({ platform })) };
      if (!proven(entry, await prove(req), req)) {
        return refused("put_device", "proof_refused");
      }
      state.registered.push(`${toBase64url(entry)} ${platform}`);
      return done("put_device", {});
    },
    getScopeWraps: async (token, entry, prove) => {
      if (!request("get_scope_wraps", token)) {
        return { ok: false, code: state.down ? "network" : "unauthenticated" };
      }
      const req: ProvenRequest = { method: "GET", target: `/v1/scope-wraps/${toBase64url(entry)}`, body: new Uint8Array() };
      if (!proven(entry, await prove(req), req)) {
        return refused("get_scope_wraps", "proof_refused");
      }
      return done("get_scope_wraps", [...state.wraps]);
    },
    getTalkWraps: async (token, entry, prove) => {
      if (!request("get_talk_wraps", token)) {
        return { ok: false, code: state.down ? "network" : "unauthenticated" };
      }
      const req: ProvenRequest = { method: "GET", target: `/v1/talk-wraps/${toBase64url(entry)}`, body: new Uint8Array() };
      if (!proven(entry, await prove(req), req)) {
        return refused("get_talk_wraps", "proof_refused");
      }
      if (state.talkRefusal !== undefined) {
        return refused("get_talk_wraps", state.talkRefusal);
      }
      return done("get_talk_wraps", [...state.talkWraps]);
    },
    getOwnTalkCard: async (token, _account) => {
      if (!request("get_person", token)) {
        return { ok: false, code: state.down ? "network" : "unauthenticated" };
      }
      if (state.ownTalkRefusal !== undefined) {
        return refused("get_person", state.ownTalkRefusal);
      }
      return done("get_person", state.ownTalkCard === undefined ? null : new Uint8Array(state.ownTalkCard));
    },
    edgeCancel: async (_account, cancel) => {
      if (state.down) {
        return { ok: false, code: "network" };
      }
      state.cancels.push(cancel);
      return done("edge_cancel", {});
    },
    renew: async (): Promise<Answered<Tokens>> => {
      state.renewed += 1;
      session.expires = time.now + 3_600_000;
      return done("renew", { backendToken: session.backendToken, edgeToken: session.edgeToken, expires: session.expires });
    },
  };
  (state as { relay: Relay }).relay = relay;
  return state;
}
