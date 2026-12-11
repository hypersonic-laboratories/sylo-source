// What a removal comes to for each answer the edge's cancel route can give its head (backend API spec, rules 22 and 93; crypto objects spec,
// rule 66), against a stand-in device and routes: done once both objects take it with a pin at or past it; ended, and sent no more, once
// either answers `bundle_fork`; kept and sent again at the next look on any other answer.
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import type { Answered, DevicesRoutes, Pin, PushAnswer } from "./backend.ts";
import type { DevicesDevice } from "./device.ts";
import { removeDevice, resumeRemoval } from "./removal.ts";

const HEAD = new Uint8Array([1, 2, 3]);
const SEQ = 2;
const AT_HEAD: Pin = { seq: SEQ, id: new Uint8Array(32).fill(2) };
const BEHIND: Pin = { seq: 1, id: new Uint8Array(32).fill(1) };
const PAST: Pin = { seq: 3, id: new Uint8Array(32).fill(3) };

function unused(): never {
  throw new Error("a removal doesn't ask for this");
}

/** A device whose removal is the head `HEAD` at `SEQ`, both objects already holding the heads before it. */
function device(): DevicesDevice {
  return {
    id: new Uint8Array(16),
    account: () => new Uint8Array(32),
    listed: () => [],
    pin: () => ({ seq: SEQ, head: HEAD }),
    heads: () => [],
    adoptChain: async () => true,
    keepHead: async () => undefined,
    headOf: () => ({ seq: AT_HEAD.seq, id: AT_HEAD.id }),
    removalBlocked: () => undefined,
    signRemoval: async () => ({ ok: true, head: HEAD }),
    requestProof: unused,
    sealRecord: unused,
    openRecord: unused,
    encodeValue: unused,
    decodeValue: unused,
  };
}

/** A backend that stores the head, and an edge that answers every push of it with `answer`; `pushes` counts them. */
function routes(answer: Answered<PushAnswer>): DevicesRoutes & { readonly pushes: () => number } {
  let pushes = 0;
  return {
    pushes: () => pushes,
    chain: async () => ({ ok: true, value: [] }),
    postHead: async () => "stored",
    devices: unused,
    records: unused,
    changeset: unused,
    putScopeWrap: unused,
    pushHead: async () => {
      pushes += 1;
      return answer;
    },
    edgeHeads: unused,
  };
}

/** Both objects' answers on the route: each one's pin, and its word on the head. */
function answered(sylo: readonly [Pin, string], keyrelease: readonly [Pin, string]): Answered<PushAnswer> {
  return { ok: true, value: { sylo: sylo[0], keyrelease: keyrelease[0], syloHead: sylo[1], keyreleaseHead: keyrelease[1] } };
}

async function removal(answer: Answered<PushAnswer>) {
  const store = memoryStore();
  const edge = routes(answer);
  const removed = await removeDevice({ device: device(), routes: edge, store, target: new Uint8Array(16).fill(9), prompt: "Remove it" });
  return { removed, again: () => resumeRemoval(device(), edge, store), pushes: edge.pushes };
}

describe("a removal's end", () => {
  it.for([
    ["both take it at their pins", answered([AT_HEAD, "taken"], [AT_HEAD, "taken"])],
    ["both take it, one with a later pin whose chain holds it", answered([PAST, "taken"], [AT_HEAD, "taken"])],
  ] as const)("is done when %s, and nothing is sent again", async ([, answer]) => {
    const { removed, again, pushes } = await removal(answer);
    expect(removed).toEqual({ ok: true, state: "removed" });
    expect(await again()).toBeUndefined();
    expect(pushes()).toBe(1);
  });

  it.for([
    ["your Sylo answers it `bundle_fork`", answered([PAST, "bundle_fork"], [AT_HEAD, "taken"])],
    ["the per-person object answers it `bundle_fork`", answered([AT_HEAD, "taken"], [PAST, "bundle_fork"])],
    ["both answer it `bundle_fork`", answered([PAST, "bundle_fork"], [PAST, "bundle_fork"])],
    ["the edge refuses it for both with `bundle_fork`", { ok: true, value: { refused: "bundle_fork", sylo: PAST, keyrelease: PAST } }],
  ] as const)("can't finish when %s: it is sent no more, and nothing of it is kept", async ([, answer]) => {
    const { removed, again, pushes } = await removal(answer);
    expect(removed).toEqual({ ok: true, state: "unfinished" });
    expect(pushes()).toBe(1);
    expect(await again()).toBeUndefined();
    expect(pushes()).toBe(1);
  });

  it.for([
    ["the edge can't reach an object", { ok: false, code: "unavailable" }],
    ["the edge can't be reached", { ok: false, code: "network" }],
    ["both take it with a pin behind it", answered([BEHIND, "taken"], [BEHIND, "taken"])],
    ["one takes it and the other refuses it with another code", answered([AT_HEAD, "taken"], [BEHIND, "stale_bundle"])],
    ["the edge refuses it with another code", { ok: true, value: { refused: "chain_broken", sylo: BEHIND, keyrelease: BEHIND } }],
    ["an answer says nothing of the head", { ok: true, value: { sylo: AT_HEAD, keyrelease: AT_HEAD } }],
  ] as const)("stays pending when %s, and is sent again at the next look", async ([, answer]) => {
    const { removed, again, pushes } = await removal(answer);
    expect(removed).toEqual({ ok: true, state: "pending" });
    const sent = pushes();
    expect(await again()).toEqual({ ok: true, state: "pending" });
    expect(pushes()).toBeGreaterThan(sent);
  });
});
