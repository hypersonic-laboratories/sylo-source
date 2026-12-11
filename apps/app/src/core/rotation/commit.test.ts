// Putting recovery words on record (crypto objects spec, rules 330 and 343), with a device and a backend that stand in: the head goes with
// its wrap, another head landing first is signed over, every refusal is told. The head itself is the crypto core's, made by a phone's native instance.
import { describe, expect, test } from "vitest";
import type { HeadPosted, RotationRoutes } from "./backend.ts";
import { type CommittingDevice, canCommit, commitExisting, commitmentOf, commitWords, type SignedCommit } from "./commit.ts";
import type { RotatingDevice, RotationSigners } from "./device.ts";

const WRAP = Uint8Array.of(7);
const HEAD = Uint8Array.of(9);
const TRUSTED: RotationSigners = { committed: false, biometric: true, homeElsewhere: false, wrapNamed: true };

function world(options: { signers?: RotationSigners | { blocked: string }; committed?: boolean; opens?: boolean; committedAfterRead?: boolean } = {}) {
  const log: string[] = [];
  const served: Uint8Array[] = [Uint8Array.of(1)];
  const state = {
    log,
    served,
    posts: ["stored"] as HeadPosted[],
    signed: [{ ok: true, head: HEAD, keep: async () => void log.push("keep") }] as SignedCommit[],
    servedWrap: WRAP as Uint8Array | null | "network",
    chainFails: false as boolean,
  };
  const device: CommittingDevice = {
    // `committedAfterRead`: another device committed words, which this one learns only once it has read the newest chain
    commitsRecovery: () => options.committed === true || (options.committedAfterRead === true && log.includes("adopt")),
    rotating: () => ({ signers: () => options.signers ?? TRUSTED }) as RotatingDevice,
    signRecoveryCommit: async () => {
      log.push("sign");
      return state.signed.shift() ?? { ok: false, code: "no_more" };
    },
    opensWrap: () => options.opens !== false,
    adoptChain: async () => {
      log.push("adopt");
      return true;
    },
  };
  const routes: RotationRoutes = {
    postHead: async (head, wrap) => {
      log.push(wrap === undefined ? "post" : "post+wrap");
      const posted = state.posts.shift() ?? "network";
      if (posted === "stored") {
        served.push(head);
      }
      return posted;
    },
    wrap: async () => state.servedWrap,
  };
  const chain = async () => (state.chainFails ? undefined : [...served]);
  return Object.assign(state, { device, routes, chain, input: { device, routes, chain, words: "the words", prompt: "prompt" } });
}

describe("committing recovery words", () => {
  test("reads the chain, signs the head and posts it with the wrap's bytes, then keeps it", async () => {
    const w = world();
    expect(await commitWords({ ...w.input, wrap: WRAP })).toEqual({ ok: true });
    expect(w.log).toEqual(["adopt", "sign", "post+wrap", "keep"]);
  });

  test("another head landing first is signed over on the newer chain", async () => {
    const w = world();
    w.posts = ["conflict", "stored"];
    w.signed = [
      { ok: true, head: Uint8Array.of(8), keep: async () => void w.log.push("keep:lost") },
      { ok: true, head: HEAD, keep: async () => void w.log.push("keep") },
    ];
    expect(await commitWords({ ...w.input, wrap: WRAP })).toEqual({ ok: true });
    expect(w.log).toEqual(["adopt", "sign", "post+wrap", "adopt", "sign", "post+wrap", "keep"]);
  });

  test("a head stored with its answer lost is found in the chain and kept, with nothing signed twice", async () => {
    const w = world();
    w.routes.postHead = async (head) => {
      w.served.push(head);
      return "network";
    };
    expect(await commitWords({ ...w.input, wrap: WRAP })).toEqual({ ok: true });
    expect(w.log).toEqual(["adopt", "sign", "keep"]);
  });

  test.each([
    [{ refused: "wrap_mismatch" }, "wrap_mismatch"],
    [{ refused: "bundle_refused", detail: "statement_missing" }, "statement_missing"],
    [{ refused: "chain_held", retryAfter: 60 }, "chain_held"],
    ["network", "network"],
  ] as const)("a post answered %j is told as %s, and nothing is kept", async (posted, code) => {
    const w = world();
    w.posts = [posted];
    expect(await commitWords({ ...w.input, wrap: WRAP })).toEqual({ ok: false, code });
    expect(w.log).not.toContain("keep");
  });

  test("offline, a dismissed check and a device that can't each sign or send nothing", async () => {
    const offline = world();
    offline.chainFails = true;
    expect(await commitWords({ ...offline.input, wrap: WRAP })).toEqual({ ok: false, code: "network" });
    expect(offline.log).toEqual([]);
    const dismissed = world();
    dismissed.signed = [{ ok: false, code: "cancelled" }];
    expect(await commitWords({ ...dismissed.input, wrap: WRAP })).toEqual({ ok: false, code: "cancelled" });
    expect(dismissed.log).toEqual(["adopt", "sign"]);
    expect(await commitWords({ ...dismissed.input, device: {}, wrap: WRAP })).toEqual({ ok: false, code: "unavailable_here" });
  });

  test("words the account already has are committed only once they open the wrap the backend serves", async () => {
    const opens = world();
    expect(await commitExisting(opens.input)).toEqual({ ok: true });
    const wrong = world({ opens: false });
    expect(await commitExisting(wrong.input)).toEqual({ ok: false, code: "words_mismatch" });
    expect(wrong.log).not.toContain("sign");
    const none = world();
    none.servedWrap = null;
    expect(await commitExisting(none.input)).toEqual({ ok: false, code: "no_wrap" });
    const unread = world();
    unread.servedWrap = "network";
    expect(await commitExisting(unread.input)).toEqual({ ok: false, code: "network" });
  });
});

describe("a chain another device already committed words on", () => {
  test("commits nothing for words the account already has, and says ok: there is nothing left to do", async () => {
    const w = world({ committedAfterRead: true });
    expect(await commitExisting(w.input)).toEqual({ ok: true });
    expect(w.log).toEqual(["adopt"]);
  });

  test("a first commitment that finds one there signs nothing; a replacement still goes", async () => {
    const first = world({ committedAfterRead: true });
    expect(await commitWords({ ...first.input, wrap: WRAP, onlyFirst: true })).toEqual({ ok: true });
    expect(first.log).toEqual(["adopt"]);
    const replacing = world({ committedAfterRead: true });
    expect(await commitWords({ ...replacing.input, wrap: WRAP })).toEqual({ ok: true });
    expect(replacing.log).toEqual(["adopt", "sign", "post+wrap", "keep"]);
  });
});

describe("where an account's words stand on a device", () => {
  test("on record wherever the chain commits a key; due on a phone whose biometric key the account trusts; otherwise nothing here can", () => {
    expect(commitmentOf(world({ committed: true }).device, false)).toBe("committed");
    expect(commitmentOf(world().device, true)).toBe("due");
    // a browser and the desktop app make no such head
    expect(commitmentOf(world().device, false)).toBe("unable");
    expect(commitmentOf(world({ signers: { ...TRUSTED, biometric: false } }).device, true)).toBe("unable");
    expect(commitmentOf(world({ signers: { blocked: "keys_moving" } }).device, true)).toBe("unable");
    expect(commitmentOf(undefined, true)).toBe("unable");
    expect(canCommit({}, true)).toBe(false);
  });
});
