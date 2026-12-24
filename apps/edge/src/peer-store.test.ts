// The store-time checks of the route between two Sylos (the people spec, rules 39 to 41), against the spec's own vectors: every `peer_store` case of
// docs/specs/people/v1.vectors.json, run by the code a person's Sylo runs, with the real crypto core reading each envelope's header as rule 48 says. A blocked
// sender's cases and an unadmitted one's sit beside each plain case with the same answer and nothing stored (rule 40): the step is cut in two, the sender's
// decision, which is given no word of a block, and the flag, which changes whether the bytes are stored and charged and nothing else. Nothing here differs by loop mode: the
// step takes no mode, so lab runs it as the default mode does.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import people from "../../../docs/specs/people/v1.vectors.json?raw";
import {
  applyFlag,
  DAY_MS,
  type EnvelopeHeader,
  type PeersEpochs,
  peerStore,
  reachable,
  type StoreView,
  senderDecision,
  takeableEpochs,
} from "./peer-store.ts";

const file = parseVectorFile(people, "people", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "peer store (apps/edge)";
const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const cases = file.cases.filter((vector) => vector.operation === "peer_store");

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at]);

function fields(value: VectorValue): VectorFields {
  if (!(value instanceof VectorFields)) {
    throw new Error("an object was expected");
  }
  return value;
}

function accounts(state: VectorFields, name: string): Uint8Array[] {
  return state.array(name).map((each) => {
    if (!(each instanceof Uint8Array)) {
      throw new Error(`${name} holds an item that isn't bytes`);
    }
    return each;
  });
}

/** An envelope's header as the core decodes it, with no key: what a person's Sylo reads of an item (`SyloKeys.envelopeHeader`). */
function headerOf(envelope: Uint8Array): EnvelopeHeader | undefined {
  if (envelope.length > 65_536) {
    return undefined;
  }
  const decoded = core.decodeObject("envelope", envelope);
  if (!decoded.ok) {
    return undefined;
  }
  const { kid, ctx, auth } = decoded.object;
  if (!(kid instanceof Uint8Array) || typeof ctx !== "object" || ctx === null) {
    return undefined;
  }
  return { kid, auth: auth === true, ctx: ctx as Readonly<Record<string, unknown>> };
}

/** The vectors' `state` as the step reads it for one sender at one moment. */
function viewOf(state: VectorFields, from: Uint8Array, now: number): StoreView {
  const day = Math.floor(now / DAY_MS);
  const peers = state.object("peers");
  const epochs: PeersEpochs = {
    rotation: peers.integer("rotation"),
    epochs: peers.array("epochs").map((each) => ({ epoch: fields(each).integer("epoch"), kid: fields(each).bytes("kid"), from: fields(each).integer("from") })),
  };
  const rows = state.array("senders").map(fields);
  const row = rows.find((each) => same(each.bytes("account"), from));
  const today = row?.integer("day") === day;
  const totals = state.object("totals");
  const listed = state.array("seen").map(fields);
  const chain = state.text("chain");
  const own = (name: string): number => row?.integer(name) ?? 0;
  return {
    production: state.boolean("production"),
    account: state.bytes("account"),
    chain: chain === "held" || chain === "deleted" ? chain : "unread",
    peers: epochs,
    card: state.names().includes("card") ? state.bytes("card") : undefined,
    hidden: accounts(state, "blocked").some((each) => same(each, from)) || !accounts(state, "admitted").some((each) => same(each, from)),
    sender: {
      known: row !== undefined,
      calls:
        row?.array("calls").map((at) => {
          if (typeof at !== "number") {
            throw new Error("a call's time is a number");
          }
          return at;
        }) ?? [],
      items: today ? own("items") : 0,
      held: own("held"),
      heldBytes: own("held_bytes"),
      seen: (id) => listed.some((each) => same(each.bytes("from"), from) && same(each.bytes("id"), id) && each.integer("exp") > now),
    },
    // What everyone else charged: the receiver's shared totals less this sender's own part of them.
    others: {
      items: Math.max(0, (totals.integer("day") === day ? totals.integer("items") : 0) - (today ? own("charged") : 0)),
      held: totals.integer("held") - own("held_charged"),
      heldBytes: totals.integer("held_bytes") - own("held_bytes_charged"),
    },
    senders: Math.max(rows.length, state.integer("sender_rows")),
  };
}

function run(vector: VectorCase): Record<string, unknown> {
  const { inputs } = vector;
  const [from, envelope, now] = [inputs.bytes("from"), inputs.bytes("envelope"), inputs.integer("now")];
  const outcome = peerStore(viewOf(inputs.object("state"), from, now), from, envelope, headerOf(envelope), now);
  const { answer } = outcome;
  return {
    answer: answer.answer,
    ...(answer.answer === "refused" ? { code: answer.code } : {}),
    ...(answer.answer === "stale_key" && answer.card !== undefined ? { card: answer.card } : {}),
    stored: outcome.keep,
  };
}

describe("peer_store, the people spec's vectors", () => {
  test.for(cases)("$id", (vector) => {
    if (!("expected" in vector)) {
      throw new Error(`${vector.id}: every outcome of peer_store is an answer`);
    }
    const result = run(vector);
    expect(Object.keys(result).sort()).toEqual(vector.expected.names());
    for (const name of vector.expected.names()) {
      expect(result[name], name).toEqual(vector.expected.get(name));
    }
  });

  test("a blocked sender's answers, and an unadmitted one's, are the plain case's byte for byte, with nothing stored", () => {
    const answered = (id: string): string => {
      const found = cases.find((vector) => vector.id === id);
      if (found === undefined || !("expected" in found)) {
        throw new Error(`no case ${id}`);
      }
      const { stored: _stored, ...answer } = Object.fromEntries(found.expected.names().map((name) => [name, found.expected.get(name)]));
      return JSON.stringify(answer, (_key, value: unknown) => (value instanceof Uint8Array ? [...value] : value));
    };
    const hidden = cases.filter((vector) => vector.id.endsWith("-blocked") || vector.id.endsWith("-unadmitted"));
    expect(hidden.length).toBeGreaterThan(60);
    for (const vector of hidden) {
      expect(answered(vector.id), vector.id).toBe(answered(vector.id.replace(/-(blocked|unadmitted)$/u, "")));
      expect("expected" in vector && vector.expected.boolean("stored"), vector.id).toBe(false);
    }
  });

  test("an id taken from a blocked sender is kept and counted as any other, with no envelope stored and nothing charged to the receiver", () => {
    const held = cases.find((vector) => vector.id === "shadow-held");
    if (held === undefined) {
      throw new Error("no case shadow-held");
    }
    const [from, envelope, now] = [held.inputs.bytes("from"), held.inputs.bytes("envelope"), held.inputs.integer("now")];
    const view = viewOf(held.inputs.object("state"), from, now);
    const outcome = peerStore(view, from, envelope, headerOf(envelope), now);
    expect(outcome.taken).toMatchObject({ size: envelope.length });
    expect([outcome.keep, outcome.charge, outcome.counted]).toEqual([false, false, true]);
    // The same call from the same sender with the flag down: the same decision, member for member, and only the flag's two words differ.
    const plain = peerStore({ ...view, hidden: false }, from, envelope, headerOf(envelope), now);
    expect({ ...plain, keep: false, charge: false }).toEqual(outcome);
    expect([plain.keep, plain.charge]).toEqual([true, true]);
  });

  test("the flag changes two words of an outcome and nothing else, for every case of the vectors", () => {
    for (const vector of cases) {
      const [from, envelope, now] = [vector.inputs.bytes("from"), vector.inputs.bytes("envelope"), vector.inputs.integer("now")];
      const view = viewOf(vector.inputs.object("state"), from, now);
      const decision = senderDecision(view, from, envelope, headerOf(envelope), now);
      for (const hidden of [true, false]) {
        const real = decision.taken !== undefined && !hidden;
        expect(applyFlag(decision, hidden), vector.id).toEqual({ ...decision, keep: real, charge: real });
        expect(peerStore({ ...view, hidden }, from, envelope, headerOf(envelope), now), vector.id).toEqual(applyFlag(decision, hidden));
      }
    }
  });

  test("an epoch is taken while it is current at some moment within two minutes of the clock, and never below the rotation epoch", () => {
    const kid = (n: number) => new Uint8Array(32).fill(n);
    const now = 1_800_000_000_000;
    const two = { rotation: 0, epochs: [1, 2].map((epoch) => ({ epoch, kid: kid(epoch), from: epoch === 1 ? 0 : now })) };
    expect(
      takeableEpochs(two, now)
        .map((each) => each.epoch)
        .sort(),
    ).toEqual([1, 2]);
    expect(takeableEpochs(two, now + 120_001).map((each) => each.epoch)).toEqual([2]);
    expect(takeableEpochs(two, now - 120_001).map((each) => each.epoch)).toEqual([1]);
    // After a rotation the older epoch is taken by no store, though its `from` is the latest that has passed.
    expect(
      takeableEpochs({ rotation: 2, epochs: two.epochs.map((each) => ({ ...each, from: each.epoch === 2 ? now + 86_400_000 : 0 })) }, now).map(
        (each) => each.epoch,
      ),
    ).toEqual([2]);
    expect(takeableEpochs({ rotation: 0, epochs: [] }, now)).toEqual([]);
  });

  test("an epoch's secret is reached as the core reaches it: held, or through links up to one that is, each to an epoch the last head lists", () => {
    const kid = (n: number) => new Uint8Array(32).fill(n);
    const peers = { rotation: 0, epochs: [1, 2, 3, 4].map((epoch) => ({ epoch, kid: kid(epoch), from: epoch })) };
    const holding =
      (...epochs: number[]) =>
      (epoch: number): boolean =>
        epochs.includes(epoch);
    // No link: the epoch's own secret, and no other.
    expect([1, 2, 3, 4].map((n) => reachable(peers, [], holding(3), kid(n)))).toEqual([false, false, true, false]);
    // A linked turn (2 to 3) and an older one (1 to 2): the secret of 3 reaches 2 and 1, and never 4, above it.
    const links = [
      { epoch: 1, to: 2 },
      { epoch: 2, to: 3 },
    ];
    expect([1, 2, 3, 4].map((n) => reachable(peers, links, holding(3), kid(n)))).toEqual([true, true, true, false]);
    expect([1, 2, 3, 4].map((n) => reachable(peers, links, holding(2), kid(n)))).toEqual([true, true, false, false]);
    // A link to an epoch the last head doesn't list leads nowhere, and a key id the head doesn't list is reached by nothing.
    const unlisted = { rotation: 0, epochs: peers.epochs.filter((each) => each.epoch !== 3) };
    expect(reachable(unlisted, links, holding(3), kid(2))).toBe(false);
    expect(reachable(peers, links, holding(1, 2, 3, 4), kid(9))).toBe(false);
    // A link that goes down or round is never followed: the climb ends.
    expect(reachable(peers, [{ epoch: 3, to: 3 }], holding(4), kid(3))).toBe(false);
  });

  test("claims exactly the cases it runs", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });
});
