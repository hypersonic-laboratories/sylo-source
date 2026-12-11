// For tests only: the backend's pairing routes for one account, in memory, each request decided by the spec's own `pairing_step`, its
// heads checked, its request proofs verified and a web login's grant and deposit checked with the crypto core as the backend does. A relay
// that does as it's told, or one that swaps what it relays (a share, an offer, a transfer) or never stores a head it said it stored.
import type { SyloCrypto } from "@sylo/crypto";
import { type Match, type PairingStepResult, pairingStep, type HeldPairing as StepPairing } from "@sylo/protocol/api/pairing";
import type { PlaceToken } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { LOOKUP_LENGTH, PAIRING_ALPHABET } from "@sylo/protocol/pairing-code";
import {
  type Answered,
  type ApprovalBody,
  type ApproverBackend,
  approvalText,
  type ClaimedSession,
  type FoundPairing,
  type HeldPairing,
  type JoinerBackend,
  type Polled,
  type Proof,
  type ProvenRequest,
} from "./backend.ts";

/** What a relay swaps on the way through, each given what it relays and answering what it passes on instead. */
export interface Tampering {
  /** The initiator's share, as `find_pairing` hands it to the responder. */
  initiatorShare?: (share: Uint8Array) => Uint8Array;
  /** The responder's share, as the initiator reads it (`poll_pairing` for a joiner, `get_pairing` for an approver). */
  responderShare?: (share: Uint8Array) => Uint8Array;
  offer?: (box: Uint8Array) => Uint8Array;
  transfer?: (box: Uint8Array) => Uint8Array;
}

interface Row {
  readonly id: Uint8Array;
  readonly kind: "device" | "browser";
  readonly initiator: "joiner" | "approver";
  readonly exp: number;
  readonly made: number;
  readonly lookup: string;
  readonly initiatorShare: Uint8Array;
  state: string;
  approved: number | null;
  responderShare?: Uint8Array;
  offer?: Uint8Array;
  transfer?: Uint8Array;
  ticket?: string;
  user: string | null;
  /** The bodies an answer, offer and approval came with, for a retry. */
  bodies: Map<string, string>;
}

export interface Relay {
  readonly joiner: JoinerBackend;
  readonly approver: ApproverBackend;
  /** The account's heads, from its genesis, as stored. */
  readonly heads: Uint8Array[];
  /** The devices registered, base64url. */
  readonly registered: string[];
  /** Every route asked, in order, as `route status code`. */
  readonly asked: string[];
  /** The role of the key that signed each approval's request proof that carried a head, in order. */
  readonly approvalRoles: string[];
  readonly tampering: Tampering;
  /** Whether a head posted is stored; false makes a backend that answers `{}` and keeps nothing. */
  storesHeads: boolean;
  /** The sessions claimed. */
  readonly claimed: ClaimedSession[];
  /** The deposits put, by their intent's id in base64url, and the intents they came with. */
  readonly deposits: Map<string, { readonly intent: Uint8Array; readonly deposit: Uint8Array }>;
  /** The grants an approval registered, as the backend registers them. */
  readonly grants: Uint8Array[];
  /** The records a changeset wrote, by `kind/id`: each one's envelope, or undefined for a deletion. */
  readonly records: Map<string, Uint8Array | undefined>;
}

/** The user every session the relay hands out is for. */
export const USER = "user-1";
const SESSION: ClaimedSession = {
  session: encodeBase64url(new Uint8Array(32).fill(5)),
  backendToken: "joined-backend",
  edgeToken: "joined-edge",
  expires: 0,
  user: USER,
};
const PLACE: PlaceToken = { country: "MX", region: "Mexico City", city: "Mexico City", at: 0, key: "edge-1", sig: "A".repeat(86) };

/** A relay for the account whose genesis is `genesis`, checked with `checker` (an instance of the core of its own) on clock `now`. */
export function relay(checker: SyloCrypto, genesis: Uint8Array, now: () => number): Relay {
  const rows = new Map<string, Row>();
  const taken = new Set<string>();
  const heads = [genesis];
  const registered: string[] = [];
  const asked: string[] = [];
  const approvalRoles: string[] = [];
  const claimed: ClaimedSession[] = [];
  const deposits = new Map<string, { readonly intent: Uint8Array; readonly deposit: Uint8Array }>();
  const records = new Map<string, Uint8Array | undefined>();
  const grants: Uint8Array[] = [];
  const tampering: Tampering = {};
  let lookups = 0;
  const state: { storesHeads: boolean } = { storesHeads: true };

  const done = <T>(route: string, value: T): Answered<T> => {
    asked.push(`${route} 200`);
    return { ok: true, value };
  };
  const refused = <T>(route: string, code: string): Answered<T> => {
    asked.push(`${route} ${code}`);
    return { ok: false, code };
  };
  const match = (held: string | null | undefined, given: string | undefined): Match => {
    if (held === undefined || held === null) {
      return "none";
    }
    return held === given ? "same" : "other";
  };
  const step = (row: Row | undefined, caller: { user?: string; ticket?: string }, rest: Omit<Parameters<typeof pairingStep>[0], "pairing" | "now">) => {
    const pairing: StepPairing | null =
      row === undefined
        ? null
        : {
            kind: row.kind,
            initiator: row.initiator,
            state: row.state as StepPairing["state"],
            exp: row.exp,
            made: row.made,
            approved: row.approved,
            user: match(row.user, caller.user),
            ticket: match(row.ticket, caller.ticket),
          };
    return pairingStep({ ...rest, pairing, now: now() });
  };
  const rowOf = (id: Uint8Array) => rows.get(encodeBase64url(id));
  /**
   * Whether `proof` is a request proof of a device the account's chain lists, for exactly this request: by a presence key where `need` is
   * true, by any key where it is false, and where it holds the head an approval carries, by a presence key's or else by any key when that
   * head is the next, adds exactly the device and carries a statement a presence key of the proof's own device signed (backend API spec, rule 136).
   */
  const proven = (request: ProvenRequest, proof: Uint8Array, need: boolean | { readonly head: Uint8Array; readonly device: Uint8Array }): boolean => {
    const opened = checker.openChain({ heads, pinned: null });
    if (!opened.ok) {
      return false;
    }
    const digest = checker.requestDigest({ method: request.method, target: request.target, body: request.body });
    const verified = opened.chain.verifyRequestProof({ proof, request: digest, presence: need === true });
    opened.chain.drop();
    if (verified.ok && typeof need === "object") {
      approvalRoles.push(verified.role);
    }
    if (!verified.ok || typeof need === "boolean" || verified.role === "biometric" || verified.role === "passcode") {
      return verified.ok;
    }
    return coSigned(need.head, need.device, verified.device);
  };
  const coSigned = (head: Uint8Array, added: Uint8Array, signer: Uint8Array): boolean => {
    const before = checker.decodeObject("bundle", heads.at(-1) ?? new Uint8Array());
    const after = checker.decodeObject("bundle", head);
    const opened = checker.openChain({ heads: [...heads, head], pinned: null });
    if (!before.ok || !after.ok || !opened.ok) {
      return false;
    }
    try {
      const ids = (object: Record<string, unknown>) =>
        Array.isArray(object.devices) ? object.devices.map((entry) => encodeBase64url(Reflect.get(entry, "id"))) : [];
      const [listed, next] = [ids(before.object), ids(after.object)];
      const adds = next.filter((id) => !listed.includes(id));
      const statement = typeof after.object.ext === "object" && after.object.ext !== null ? Reflect.get(after.object.ext, "change") : undefined;
      const by = statement instanceof Uint8Array ? checker.decodeObject("device-change", statement) : undefined;
      const kid = by?.ok === true ? by.object.by : undefined;
      const device = kid instanceof Uint8Array ? opened.chain.keyHistory(kid)?.device : undefined;
      return (
        listed.every((id) => next.includes(id)) &&
        adds.length === 1 &&
        adds[0] === encodeBase64url(added) &&
        device !== undefined &&
        encodeBase64url(device) === encodeBase64url(signer)
      );
    } finally {
      opened.chain.drop();
    }
  };
  /**
   * A web intent as `post_approval` checks one (rule 136): its code, or undefined when it verifies in the reader role with a deposit held, or none
   * while the chain names a home (rule 163); a hands intent, with none.
   */
  const grantProblem = (grant: Uint8Array): string | undefined => {
    const decoded = checker.decodeObject("intent", grant);
    if (!decoded.ok) {
      return "intent_refused";
    }
    const opened = checker.openChain({ heads, pinned: null });
    if (!opened.ok) {
      return "intent_refused";
    }
    const verified = opened.chain.verifyIntent({ intent: grant, now: now(), as: "reader", cancelled: [] });
    const home = opened.chain.home() !== null;
    opened.chain.drop();
    if (!verified.ok || (verified.kind !== "web" && verified.kind !== "hands")) {
      return "intent_refused";
    }
    // A hands grant opens no data, so no deposit stands for it, nor for any grant at home, whose computer releases its keys.
    return verified.kind === "hands" || home || deposits.has(encodeBase64url(decoded.id)) ? undefined : "deposit_not_found";
  };
  /** Whether the account's newest head names a home: its Sylo lives on a computer, and no deposit is taken (rule 163). */
  const atHome = (): boolean => {
    const opened = checker.openChain({ heads, pinned: null });
    if (!opened.ok) {
      return false;
    }
    const home = opened.chain.home() !== null;
    opened.chain.drop();
    return home;
  };
  /** Rule 22, as far as a pairing meets it: a head at a place another holds conflicts; one that doesn't extend the chain is refused. */
  const storeHead = (head: Uint8Array): Answered<Record<string, never>> => {
    const decoded = checker.decodeObject("bundle", head);
    const stored = decoded.ok ? heads[Number(decoded.object.seq)] : undefined;
    if (stored !== undefined && encodeBase64url(stored) === encodeBase64url(head)) {
      return done("post_bundle_head", {});
    }
    if (decoded.ok && Number(decoded.object.seq) < heads.length) {
      return refused("post_bundle_head", "head_conflict");
    }
    const opened = checker.openChain({ heads: [...heads, head], pinned: null });
    if (!opened.ok) {
      return refused("post_bundle_head", "bundle_refused");
    }
    opened.chain.drop();
    if (state.storesHeads) {
      heads.push(head);
    }
    return done("post_bundle_head", {});
  };
  const proveWith = async (
    prove: (request: ProvenRequest) => Promise<Proof>,
    request: ProvenRequest,
    need: Parameters<typeof proven>[2],
  ): Promise<string | undefined> => {
    const proof = await prove(request);
    if (!proof.ok) {
      return proof.code;
    }
    return proven(request, proof.proof, need) ? undefined : "proof_refused";
  };
  const newLookup = (): string => {
    lookups += 1;
    return Array.from({ length: LOOKUP_LENGTH }, (_, index) => PAIRING_ALPHABET.charAt((lookups * 7 + index * 3) % PAIRING_ALPHABET.length)).join("");
  };
  const make = (made: { id: Uint8Array; kind: "device" | "browser"; exp: number; share: Uint8Array }, caller: "joiner" | "approver", ticket?: string) => {
    const key = encodeBase64url(made.id);
    const decided = pairingStep({
      route: "post_pairing",
      caller: caller === "joiner" ? "joiner" : "app",
      pairing: taken.has(key) ? ({} as StepPairing) : null,
      now: now(),
      exp: made.exp,
      share: true,
      same: false,
    });
    if (!decided.ok) {
      return refused<{ lookup: string; exp: number }>("post_pairing", decided.code);
    }
    taken.add(key);
    const row: Row = {
      id: made.id,
      kind: made.kind,
      initiator: caller,
      exp: made.exp,
      made: now(),
      lookup: newLookup(),
      initiatorShare: made.share,
      state: "open",
      approved: null,
      user: caller === "approver" ? USER : null,
      bodies: new Map(),
      ...(ticket === undefined ? {} : { ticket }),
    };
    rows.set(key, row);
    return done("post_pairing", { lookup: row.lookup, exp: row.exp });
  };
  const find = (lookup: string, caller: "app" | "joiner"): Answered<FoundPairing> => {
    const row = [...rows.values()].find((each) => each.lookup === lookup && each.state === "open" && now() <= each.exp);
    const decided = step(row, {}, { route: "find_pairing", caller, share: false, same: false });
    if (!decided.ok || row === undefined) {
      return refused("find_pairing", decided.ok ? "pairing_not_found" : decided.code);
    }
    const share = tampering.initiatorShare?.(row.initiatorShare) ?? row.initiatorShare;
    return done("find_pairing", { id: row.id, kind: row.kind, initiator: row.initiator, exp: row.exp, share });
  };
  const failed = (route: string, decided: PairingStepResult & { ok: false }) => refused<Record<string, never>>(route, decided.code);
  /** A joiner's poll as the backend answers it, through whatever the relay swaps. */
  const polledOf = (row: Row): Polled => {
    const share = row.initiator === "joiner" ? row.responderShare : undefined;
    const relayed = share === undefined ? undefined : (tampering.responderShare?.(share) ?? share);
    const transfer = row.state === "claimed" ? row.transfer : undefined;
    return {
      state: row.state,
      ...(relayed === undefined ? {} : { share: relayed }),
      ...(transfer === undefined ? {} : { transfer: tampering.transfer?.(transfer) ?? transfer, session: SESSION }),
    };
  };

  const joiner: JoinerBackend = {
    post: async (made) => make(made, "joiner", encodeBase64url(made.ticket)),
    find: async (lookup) => find(lookup, "joiner"),
    offer: async (pairing, body) => {
      const row = rowOf(pairing);
      const ticket = encodeBase64url(body.ticket);
      const same = row?.bodies.get("offer") === encodeBase64url(body.offer);
      const decided = step(row, { ticket }, { route: "post_offer", caller: "joiner", share: body.share !== undefined, same });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("post_offer", "pairing_not_found") : failed("post_offer", decided);
      }
      row.offer = tampering.offer?.(body.offer) ?? body.offer;
      row.bodies.set("offer", encodeBase64url(body.offer));
      if (body.share !== undefined) {
        row.responderShare = body.share;
        row.ticket = ticket;
      }
      row.state = decided.state;
      return done("post_offer", {});
    },
    poll: async (pairing, ticket) => {
      const row = rowOf(pairing);
      const decided = step(row, { ticket: encodeBase64url(ticket) }, { route: "poll_pairing", caller: "joiner", share: false, same: false });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("poll_pairing", "pairing_not_found") : refused("poll_pairing", decided.code);
      }
      if (decided.state === "claimed" && !decided.answered) {
        claimed.push(SESSION);
      }
      row.state = decided.state;
      return done("poll_pairing", polledOf(row));
    },
    place: async () => done("edge_place", { ...PLACE, at: now() }),
    chain: async (backendToken) => (backendToken === SESSION.backendToken ? done("get_bundle", [...heads]) : refused("get_bundle", "unauthenticated")),
    postHead: async (backendToken, head) => (backendToken === SESSION.backendToken ? storeHead(head) : refused("post_bundle_head", "unauthenticated")),
    register: async (backendToken, device, _platform, prove) => {
      const target = `/v1/devices/${encodeBase64url(device)}`;
      const request = { method: "PUT", target, body: new TextEncoder().encode(JSON.stringify({ platform: _platform })) };
      if (backendToken !== SESSION.backendToken || !proven(request, prove(request), false)) {
        return refused("put_device", "proof_refused");
      }
      registered.push(encodeBase64url(device));
      return done("put_device", {});
    },
  };

  const approver: ApproverBackend = {
    post: async (made, prove) => {
      const problem = await proveWith(prove, postRequest(made), false);
      return problem === undefined ? make(made, "approver") : refused("post_pairing", problem);
    },
    find: async (lookup) => find(lookup, "app"),
    answer: async (pairing, share, prove) => {
      const row = rowOf(pairing);
      const target = `/v1/pairings/${encodeBase64url(pairing)}/answer`;
      const problem = await proveWith(
        prove,
        { method: "POST", target, body: new TextEncoder().encode(JSON.stringify({ share: encodeBase64url(share) })) },
        false,
      );
      if (problem !== undefined) {
        return refused("post_answer", problem);
      }
      const same = row?.bodies.get("answer") === encodeBase64url(share);
      const decided = step(row, { user: USER }, { route: "post_answer", caller: "app", share: true, same });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("post_answer", "pairing_not_found") : failed("post_answer", decided);
      }
      row.responderShare = share;
      row.bodies.set("answer", encodeBase64url(share));
      row.user = USER;
      row.state = decided.state;
      return done("post_answer", {});
    },
    get: async (pairing) => {
      const row = rowOf(pairing);
      const decided = step(row, { user: USER }, { route: "get_pairing", caller: "app", share: false, same: false });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("get_pairing", "pairing_not_found") : refused("get_pairing", decided.code);
      }
      const share =
        row.initiator === "approver" && row.responderShare !== undefined ? (tampering.responderShare?.(row.responderShare) ?? row.responderShare) : undefined;
      const held: HeldPairing = {
        id: row.id,
        kind: row.kind,
        initiator: row.initiator,
        exp: row.exp,
        state: row.state,
        ...(share === undefined ? {} : { share }),
        ...(row.offer === undefined ? {} : { offer: row.offer, place: { country: PLACE.country, region: "Mexico City", city: "Mexico City" } }),
      };
      return done("get_pairing", held);
    },
    chain: async () => done("get_bundle", [...heads]),
    postHead: async (head) => {
      const stored = storeHead(head);
      if (stored.ok) {
        return "stored";
      }
      return stored.code === "head_conflict" ? "conflict" : "failed";
    },
    changeset: async (changes, prove) => {
      const request = (body: string) => ({ method: "POST", target: "/v1/changesets", body: new TextEncoder().encode(body) });
      const text = JSON.stringify({
        changes: changes.map((change) => ({ ...change, envelope: "envelope" in change ? encodeBase64url(change.envelope) : undefined })),
      });
      if (!proven(request(text), prove(request(text)), false)) {
        asked.push("post_changeset proof_refused");
        return { ok: false, code: "proof_refused" };
      }
      for (const change of changes) {
        records.set(`${change.kind}/${change.id}`, change.op === "put" ? change.envelope : undefined);
      }
      asked.push("post_changeset 200");
      return { ok: true };
    },
    approve: async (pairing, body, prove) => {
      const row = rowOf(pairing);
      const text = approvalText(body);
      const problem = await proveWith(
        prove,
        { method: "POST", target: `/v1/pairings/${encodeBase64url(pairing)}/approval`, body: new TextEncoder().encode(text) },
        // a presence key's proof adds a device, or any key's when the body carries the head that adds it; a browser's or a Chrome's grant takes any key
        // of the device (backend API spec, rule 136)
        presenceNeeded(body),
      );
      if (problem !== undefined) {
        return refused("post_approval", problem);
      }
      const kind = "device" in body ? "device" : "grant";
      const decided = step(row, { user: USER }, { route: "post_approval", caller: "app", share: false, kind, same: row?.bodies.get("approval") === text });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("post_approval", "pairing_not_found") : failed("post_approval", decided);
      }
      if ("grant" in body) {
        const refusal = grantProblem(body.grant);
        if (refusal !== undefined) {
          return refused("post_approval", refusal);
        }
        grants.push(body.grant);
      }
      row.transfer = body.transfer;
      row.bodies.set("approval", text);
      row.state = decided.state;
      row.approved ??= now();
      return done("post_approval", {});
    },
    decline: async (pairing, prove) => {
      const row = rowOf(pairing);
      const problem = await proveWith(prove, { method: "DELETE", target: `/v1/pairings/${encodeBase64url(pairing)}`, body: new Uint8Array() }, false);
      if (problem !== undefined) {
        return refused("delete_pairing", problem);
      }
      const decided = step(row, { user: USER }, { route: "delete_pairing", caller: "app", share: false, same: false });
      if (!decided.ok || row === undefined) {
        return decided.ok ? refused("delete_pairing", "pairing_not_found") : failed("delete_pairing", decided);
      }
      row.state = "declined";
      return done("delete_pairing", {});
    },
    deposit: async (intent, deposit, prove) => {
      const text = JSON.stringify({ intent: encodeBase64url(intent), deposit: encodeBase64url(deposit) });
      const problem = await proveWith(prove, { method: "POST", target: "/v1/deposits", body: new TextEncoder().encode(text) }, false);
      if (problem !== undefined) {
        return refused("put_deposit", problem);
      }
      if (atHome()) {
        return refused("put_deposit", "home_account");
      }
      const decoded = checker.decodeObject("intent", intent);
      if (!decoded.ok) {
        return refused("put_deposit", "intent_refused");
      }
      deposits.set(encodeBase64url(decoded.id), { intent, deposit });
      return done("put_deposit", {});
    },
  };

  return {
    joiner,
    approver,
    heads,
    registered,
    asked,
    approvalRoles,
    tampering,
    claimed,
    deposits,
    grants,
    records,
    get storesHeads() {
      return state.storesHeads;
    },
    set storesHeads(value: boolean) {
      state.storesHeads = value;
    },
  };
}

function postRequest(made: { id: Uint8Array; kind: string; exp: number; share: Uint8Array }): ProvenRequest {
  const text = JSON.stringify({ id: encodeBase64url(made.id), kind: made.kind, exp: made.exp, share: encodeBase64url(made.share) });
  return { method: "POST", target: "/v1/pairings", body: new TextEncoder().encode(text) };
}

/** What a request proof of this approval has to be (backend API spec, rule 136): false for a grant's, true for a device with no head, else the head. */
function presenceNeeded(body: ApprovalBody): boolean | { readonly head: Uint8Array; readonly device: Uint8Array } {
  if (!("device" in body)) {
    return false;
  }
  return body.head === undefined ? true : { head: body.head, device: body.device };
}
