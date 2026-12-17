// "Remove and lock out" on the device it keeps (crypto objects spec, rule 340), with a device and a backend that stand in: the order of the
// post, the swap and the send to the objects; that only this device's own verified chain decides whether the head landed, whatever the
// backend answered; that the new root key is wiped only once another head holds its place; and a stop at each step taken up again. The
// rotation itself is the crypto core's, made by a phone's native instance alone, and is checked there (crypto/core, crypto/mobile).
import { describe, expect, test } from "vitest";
import type { DevicesRoutes, PushAnswer } from "../devices/backend.ts";
import type { DevicesDevice } from "../devices/device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { readAfter } from "./after.ts";
import type { HeadPosted, RotationRoutes } from "./backend.ts";
import type { PendingRotation, RotatingDevice, RotationMade, RotationPlan, RotationSigners } from "./device.ts";
import { type LockOutInput, lockOut, resumeLockOut } from "./lock-out.ts";
import { standingOf } from "./standing.ts";

const GENESIS = Uint8Array.of(1);
const ROTATION = Uint8Array.of(9, 9);
const OTHER = Uint8Array.of(6, 6);
const WRAP = Uint8Array.of(7);
/** The account of the device these tests stand in for (its one byte, 5), as the note of a rotation names it. */
const ACCOUNT = "BQ";
const TRUSTED: RotationSigners = { committed: true, biometric: true, homeElsewhere: false, wrapNamed: true };

interface World {
  input: LockOutInput;
  readonly log: string[];
  /** What the backend's chain holds. */
  readonly served: Uint8Array[];
  /** What this device's verified chain holds: the last chain it read. */
  adopted: Uint8Array[];
  readonly plans: RotationPlan[];
  pending: PendingRotation | undefined;
  signers: RotationSigners | { readonly blocked: string };
  /** What the backend answers each post, and whether it stores the head whatever it answers. */
  posts: { readonly says: HeadPosted; readonly stores?: boolean }[];
  made: RotationMade[];
  pushes: ("taken" | "bundle_fork" | "later")[];
  lockedOut: boolean;
  chainFails: boolean;
  servedWrap: Uint8Array | null | "network";
  reopens: number;
  words: string | undefined;
}

function world(): World {
  const log: string[] = [];
  const served: Uint8Array[] = [GENESIS];
  const state: World = {
    log,
    served,
    adopted: [GENESIS],
    plans: [],
    pending: undefined,
    signers: TRUSTED,
    posts: [{ says: "stored" }],
    made: [{ ok: true, head: ROTATION, wrap: WRAP, words: undefined }],
    pushes: ["taken"],
    lockedOut: false,
    chainFails: false as boolean,
    servedWrap: WRAP,
    reopens: 0,
    words: undefined,
    input: undefined as unknown as LockOutInput,
  };
  const turning: RotatingDevice = {
    signers: () => state.signers,
    begin: async (plan) => {
      log.push("begin");
      state.plans.push(plan);
      const made = state.made.shift() ?? { ok: false, code: "no_more" };
      if (made.ok) {
        state.pending = { head: made.head, wrap: made.wrap, stage: "made", ...(made.words === undefined ? {} : { newWords: true as const }) };
      }
      return made;
    },
    pending: async () => state.pending,
    complete: async () => {
      log.push("complete");
      const had = state.pending !== undefined;
      state.pending = undefined;
      return had;
    },
    abandon: async () => {
      log.push("abandon");
      state.pending = undefined;
    },
  };
  const device = {
    id: Uint8Array.of(1),
    account: () => Uint8Array.of(5),
    heads: () => state.adopted,
    adoptChain: async (heads: readonly Uint8Array[]) => {
      state.adopted = [...heads];
      return true;
    },
    // every head these tests make sits right after the genesis, but the one made on top of a plain head that landed there
    headOf: (head: Uint8Array) => ({ seq: head[0] === 8 ? 2 : 1, id: head }),
    rotation: () => turning,
    lockedOut: () => state.lockedOut,
  } as unknown as DevicesDevice;
  const routes = {
    chain: async () => {
      log.push("chain");
      return state.chainFails ? { ok: false, code: "network" } : { ok: true, value: [...served] };
    },
    pushHead: async (_account: Uint8Array, head: Uint8Array): Promise<{ ok: true; value: PushAnswer } | { ok: false; code: string }> => {
      log.push("push");
      const next = state.pushes.shift() ?? "later";
      if (next === "later") {
        return { ok: false, code: "network" };
      }
      const pin = { seq: head[0] === 8 ? 2 : 1, id: head };
      return { ok: true, value: { sylo: pin, keyrelease: pin, syloHead: next, keyreleaseHead: "taken" } };
    },
  } as unknown as DevicesRoutes;
  const rotation: RotationRoutes = {
    postHead: async (head, wrap) => {
      log.push(wrap === undefined ? "post" : "post+wrap");
      const posted = state.posts.shift() ?? { says: "network" as const };
      if ((posted.stores ?? posted.says === "stored") && !served.includes(head)) {
        served.push(head);
      }
      return posted.says;
    },
    wrap: async () => state.servedWrap,
  };
  state.input = {
    device,
    routes,
    rotation,
    store: memoryStore(),
    reopen: async () => {
      log.push("reopen");
      state.reopens -= 1;
      return state.reopens >= 0 ? undefined : device;
    },
    now: () => 1_000,
    words: {
      hold: (words) => {
        state.words = words;
      },
      held: () => state.words,
    },
  };
  return state;
}

const BIOMETRIC = { way: "biometric", words: "typed words" } as const;
const steps = (w: World, ...names: string[]) => w.log.filter((step) => names.includes(step));

describe("a rotation that goes through", () => {
  test("reads the chain, signs, posts the head with its wrap, and swaps keys only once its own chain holds the head", async () => {
    const w = world();
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(steps(w, "begin", "post+wrap", "complete", "reopen", "push")).toEqual(["begin", "post+wrap", "complete", "reopen", "push"]);
    // a read of the chain stands between the post and the swap
    expect(w.log.slice(w.log.indexOf("post+wrap"), w.log.indexOf("complete"))).toContain("chain");
    expect(w.plans).toEqual([{ authority: "biometric", words: "typed words" }]);
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, account: ACCOUNT });
  });

  test("the recovery words sign alone where the device has no trusted biometric key", async () => {
    const w = world();
    w.signers = { ...TRUSTED, biometric: false };
    expect((await lockOut(w.input, { way: "words", words: "typed words" }, "prompt")).ok).toBe(true);
    expect(w.plans).toEqual([{ authority: "words", words: "typed words" }]);
  });

  test("an object that hasn't taken the head yet leaves it kept, and the next look sends it again", async () => {
    const w = world();
    w.pushes = ["later"];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "pending" });
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, unsent: ROTATION, account: ACCOUNT });
    w.pushes = ["taken"];
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, account: ACCOUNT });
    expect(await resumeLockOut(w.input)).toBeUndefined();
  });

  test("an object on a branch no rotation replaces (bundle_fork) says so, and the head is sent no more", async () => {
    const w = world();
    w.pushes = ["bundle_fork"];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "unfinished" });
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, account: ACCOUNT });
  });

  test("a swap the phone's store won't begin changes nothing: the note goes back, the rotation stays kept, and the next try finishes it", async () => {
    const w = world();
    const turning = w.input.device.rotation?.();
    const complete = turning?.complete;
    let fails = 1;
    if (turning !== undefined) {
      turning.complete = async () => {
        if (fails > 0) {
          fails -= 1;
          return false;
        }
        return (await complete?.()) ?? false;
      };
    }
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "network", kept: true });
    expect(w.pending).toBeDefined();
    expect(await readAfter(w.input.store)).toBeUndefined();
    expect(w.log).not.toContain("reopen");
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(steps(w, "begin")).toHaveLength(1);
  });

  test("a swap that throws part way leaves the note as it is: the throw goes up, and the next look still sends the head to the objects", async () => {
    const w = world();
    const turning = w.input.device.rotation?.();
    if (turning !== undefined) {
      turning.complete = async () => {
        // the new key is in the vault, and the rest of the swap stopped
        w.pending = undefined;
        throw new Error("the store stopped");
      };
    }
    await expect(lockOut(w.input, BIOMETRIC, "prompt")).rejects.toThrow("the store stopped");
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, unsent: ROTATION, account: ACCOUNT });
    expect(w.log).not.toContain("push");
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
    expect(w.log).toContain("push");
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, account: ACCOUNT });
  });

  test("a stored note that didn't read back throws too: nothing was swapped, the note of the rotation stays, and the next look sees it through", async () => {
    const w = world();
    const turning = w.input.device.rotation?.();
    const complete = turning?.complete;
    if (turning !== undefined) {
      // as the device does (app-device.ts): both keys as they were, the rotation still kept, and a throw in place of "nothing done"
      turning.complete = async () => {
        throw Object.assign(new Error("the note of a rotation seen stored didn't read back"), { code: "rotation_note_unread" });
      };
    }
    await expect(lockOut(w.input, BIOMETRIC, "prompt")).rejects.toMatchObject({ code: "rotation_note_unread" });
    expect(w.pending).toBeDefined();
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, unsent: ROTATION, account: ACCOUNT });
    expect(w.log).not.toContain("push");
    // the store reads again
    if (turning !== undefined && complete !== undefined) {
      turning.complete = complete;
    }
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
    expect(w.pending).toBeUndefined();
    expect(w.log).toContain("push");
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, account: ACCOUNT });
  });

  test("the note of the rotation is written before the keys are swapped, and a device that doesn't open again is left to the next look", async () => {
    const w = world();
    w.reopens = 99;
    const store = w.input.store;
    const set = store.set.bind(store);
    store.set = async (key, value) => {
      w.log.push("note");
      await set(key, value);
    };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "pending" });
    expect(w.log.indexOf("note")).toBeLessThan(w.log.indexOf("complete"));
    expect(steps(w, "reopen")).toHaveLength(3);
    expect(steps(w, "push")).toEqual([]);
    // the head still waits to be sent, by whichever look opens the device again
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, unsent: ROTATION, account: ACCOUNT });
    w.reopens = 0;
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
  });
});

describe("new recovery words a rotation made", () => {
  const New: RotationMade = { ok: true, head: ROTATION, wrap: WRAP, words: "new words" };

  test("are handed back once, and noted as not yet seen (never the words)", async () => {
    const w = world();
    w.made = [New];
    expect(await lockOut(w.input, { way: "biometric", newWords: true }, "prompt")).toEqual({ ok: true, state: "done", words: "new words" });
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, wordsUnseen: true, account: ACCOUNT });
    expect(JSON.stringify(await w.input.store.get("sylo.rotation.after"))).not.toContain("new words");
  });

  test("survive a post that got no answer: the retry finishes the rotation and still gives them", async () => {
    const w = world();
    w.made = [New];
    w.posts = [{ says: "network" }];
    expect(await lockOut(w.input, { way: "biometric", newWords: true }, "prompt")).toEqual({ ok: false, code: "network", kept: true });
    w.posts = [{ says: "stored" }];
    expect(await lockOut(w.input, { way: "biometric", newWords: true }, "prompt")).toEqual({ ok: true, state: "done", words: "new words" });
    expect(steps(w, "begin")).toHaveLength(1);
  });

  test("are given by the next look's resume too, while this run of the app still holds them", async () => {
    const w = world();
    w.made = [New];
    w.posts = [{ says: "network" }];
    await lockOut(w.input, { way: "biometric", newWords: true }, "prompt");
    w.posts = [{ says: "stored" }];
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done", words: "new words" });
  });

  test("lost with the app (a crash before the head landed) are said lost, so they are made again", async () => {
    const w = world();
    w.made = [New];
    w.posts = [{ says: "network", stores: true }];
    w.chainFails = true;
    await lockOut(w.input, { way: "biometric", newWords: true }, "prompt").catch(() => undefined);
    // the app starts again: nothing in memory, the record still says words were made
    w.words = undefined;
    w.chainFails = false;
    w.pending = { head: ROTATION, wrap: WRAP, stage: "made", newWords: true };
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done", wordsLost: true });
    expect(await readAfter(w.input.store)).toEqual({ at: 1_000, wordsUnseen: true, account: ACCOUNT });
  });
});

describe("the words a rotation takes", () => {
  test("with a key committed the words are asked for, whoever signs", async () => {
    const w = world();
    expect(await lockOut(w.input, { way: "biometric" }, "prompt")).toEqual({ ok: false, code: "words_needed" });
    w.signers = { ...TRUSTED, biometric: false };
    expect(await lockOut(w.input, { way: "words" }, "prompt")).toEqual({ ok: false, code: "words_needed" });
    expect(w.log).not.toContain("begin");
  });

  test("with none committed, typed words go with the account's wrap, which they must open", async () => {
    const w = world();
    w.signers = { ...TRUSTED, committed: false };
    await lockOut(w.input, BIOMETRIC, "prompt");
    expect(w.plans).toEqual([{ authority: "biometric", words: "typed words", wrap: WRAP }]);
  });

  test("an account with no wrap gets new words in the rotation head, so its words open something afterwards", async () => {
    const w = world();
    w.signers = { ...TRUSTED, committed: false, wrapNamed: false };
    w.servedWrap = null;
    await lockOut(w.input, { way: "biometric" }, "prompt");
    expect(w.plans).toEqual([{ authority: "biometric", newWords: true }]);
  });

  test("a wrap the backend can't be asked for signs nothing", async () => {
    const w = world();
    w.signers = { ...TRUSTED, committed: false };
    w.servedWrap = "network";
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "network" });
    expect(w.log).not.toContain("begin");
  });

  test("the words never sign where no key is committed, and nothing signs without a trusted signer", async () => {
    const w = world();
    w.signers = { committed: false, biometric: false, homeElsewhere: false, wrapNamed: false };
    expect(await lockOut(w.input, { way: "words", words: "typed words" }, "prompt")).toEqual({ ok: false, code: "no_signer" });
    expect(await lockOut(w.input, { way: "biometric" }, "prompt")).toEqual({ ok: false, code: "no_signer" });
  });
});

describe("a rotation that isn't made", () => {
  test("offline, nothing is signed", async () => {
    const w = world();
    w.chainFails = true;
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "network" });
    expect(w.log).toEqual(["chain"]);
  });

  test("a served chain that doesn't keep this device's pin signs nothing; one that is only behind it does", async () => {
    const fork = world();
    fork.input.device.adoptChain = async () => false;
    fork.adopted = [GENESIS, OTHER];
    fork.served[0] = Uint8Array.of(2);
    expect(await lockOut(fork.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "head_conflict" });
    expect(fork.log).not.toContain("begin");
    const behind = world();
    behind.input.device.adoptChain = async () => false;
    behind.adopted = [GENESIS, OTHER];
    await lockOut(behind.input, BIOMETRIC, "prompt");
    expect(behind.log).toContain("begin");
  });

  test("a session that ended is said as that, before anybody is asked: the person signs in again first", async () => {
    const w = world();
    w.input.routes.chain = async () => ({ ok: false, code: "unauthenticated" });
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "unauthenticated" });
    expect(w.log).not.toContain("begin");
  });

  test("a home on another device, a device still moving its keys and a dev device each stop before any check", async () => {
    const w = world();
    w.signers = { ...TRUSTED, homeElsewhere: true };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "home_elsewhere" });
    w.signers = { blocked: "keys_moving" };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "keys_moving" });
    const none = { ...w.input, device: { ...w.input.device, rotation: () => undefined } as DevicesDevice };
    expect(await lockOut(none, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "unavailable_here" });
    expect(w.log).not.toContain("begin");
  });

  test.each([
    ["cancelled", "cancelled"],
    ["invalidated", "invalidated"],
    ["key_mismatch", "words_mismatch"],
    ["open_failed", "words_mismatch"],
    ["bad_checksum", "words_mismatch"],
    ["home_mismatch", "home_elsewhere"],
    ["unknown_key", "no_signer"],
    ["statement_missing", "statement_missing"],
  ])("the device's %s is told as %s, with nothing posted", async (code, told) => {
    const w = world();
    w.made = [{ ok: false, code }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: told });
    expect(w.log).not.toContain("post+wrap");
  });
});

describe("whatever the backend answers, the new root key is never wiped while its head may still land", () => {
  const refusals: [string, HeadPosted, string][] = [
    ["a held chain", { refused: "chain_held", retryAfter: 120 }, "chain_held"],
    ["statement_missing", { refused: "bundle_refused", detail: "statement_missing" }, "statement_missing"],
    ["old_identity", { refused: "bundle_refused", detail: "old_identity" }, "old_identity"],
    ["rotated_epoch", { refused: "bundle_refused", detail: "rotated_epoch" }, "rotated_epoch"],
    ["wrap_mismatch", { refused: "wrap_mismatch" }, "wrap_mismatch"],
    ["bundle_fork", { refused: "bundle_fork" }, "bundle_fork"],
    ["a 401", { refused: "unauthenticated" }, "unauthenticated"],
    ["a 429", { refused: "rate_limited", retryAfter: 30 }, "rate_limited"],
    ["quota_exceeded", { refused: "quota_exceeded" }, "quota_exceeded"],
  ];

  test.each(refusals)("%s is told by its code and leaves the rotation kept, to post again as the same bytes", async (_name, says, code) => {
    const w = world();
    w.posts = [{ says }];
    const told = await lockOut(w.input, BIOMETRIC, "prompt");
    expect(told).toMatchObject({ ok: false, code, kept: true });
    expect(w.log).not.toContain("abandon");
    expect(w.log).not.toContain("complete");
    expect(w.pending).toMatchObject({ head: ROTATION, stage: "made" });
    // the next try asks nobody again, and goes through once the backend takes it
    w.posts = [{ says: "stored" }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(steps(w, "begin")).toHaveLength(1);
  });

  test("a held chain's wait is passed on", async () => {
    const w = world();
    w.posts = [{ says: { refused: "chain_held", retryAfter: 120 } }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "chain_held", kept: true, retryAfter: 120 });
  });

  test.each(refusals)("a backend that stored the head and answered %s still ends in the swap: the chain says so", async (_name, says) => {
    const w = world();
    w.posts = [{ says, stores: true }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(w.log).not.toContain("abandon");
    expect(w.log).toContain("complete");
  });

  test("the head stored, the app dead, and the re-post answered 401: the next look finds the head in the chain and finishes", async () => {
    const w = world();
    w.pending = { head: ROTATION, wrap: WRAP, stage: "made" };
    w.served.push(ROTATION);
    w.posts = [{ says: { refused: "unauthenticated" } }];
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
    // found before anything was posted again
    expect(w.log).not.toContain("post+wrap");
    expect(w.log).not.toContain("abandon");
  });

  test("a false head_conflict with the head in the chain read finishes the rotation", async () => {
    const w = world();
    w.posts = [{ says: "conflict", stores: true }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(w.log).not.toContain("abandon");
    expect(steps(w, "begin")).toHaveLength(1);
  });

  test("a head_conflict with the chain still ending before the head keeps the rotation too", async () => {
    const w = world();
    w.posts = [{ says: "conflict" }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "head_conflict", kept: true });
    expect(w.log).not.toContain("abandon");
    expect(w.pending).toBeDefined();
  });

  test("a post that got no answer keeps both keys, and the same bytes go again with no new check", async () => {
    const w = world();
    w.posts = [{ says: "network" }];
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "network", kept: true });
    expect(w.pending).toEqual({ head: ROTATION, wrap: WRAP, stage: "made" });
    w.posts = [{ says: "stored" }];
    w.log.length = 0;
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(steps(w, "begin")).toEqual([]);
  });

  test("an answer of stored with a chain that can't be read swaps nothing yet", async () => {
    const w = world();
    const chain = w.input.routes.chain;
    let reads = 0;
    w.input.routes.chain = async () => {
      reads += 1;
      return reads > 2 ? { ok: false, code: "network" } : chain();
    };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "network", kept: true });
    expect(w.log).not.toContain("complete");
    w.input.routes.chain = chain;
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
  });

  test("a crash once the head was noted stored still reads the chain, and swaps on its word", async () => {
    const w = world();
    w.pending = { head: ROTATION, wrap: WRAP, stage: "stored" };
    w.served.push(ROTATION);
    expect(await resumeLockOut(w.input)).toEqual({ ok: true, state: "done" });
    expect(w.log).toEqual(["chain", "complete", "reopen", "push"]);
  });
});

describe("only another head at its place ends a rotation", () => {
  test("a plain head that landed there wipes the new key, and the device rotates again on top of it", async () => {
    const w = world();
    w.made = [
      { ok: true, head: ROTATION, wrap: WRAP, words: undefined },
      { ok: true, head: Uint8Array.of(8, 8), wrap: WRAP, words: undefined },
    ];
    w.posts = [{ says: "conflict" }, { says: "stored" }];
    const post = w.input.rotation.postHead;
    let posts = 0;
    w.input.rotation.postHead = async (head, wrap) => {
      posts += 1;
      if (posts === 1) {
        w.served.push(OTHER);
      }
      return post(head, wrap);
    };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: true, state: "done" });
    expect(steps(w, "begin", "abandon", "complete")).toEqual(["begin", "abandon", "begin", "complete"]);
  });

  test("another device's rotation there signs this one out: its new key is wiped and it pairs again", async () => {
    const w = world();
    w.posts = [{ says: "conflict" }];
    const post = w.input.rotation.postHead;
    w.input.rotation.postHead = async (head, wrap) => {
      w.served.push(OTHER);
      w.lockedOut = true;
      return post(head, wrap);
    };
    expect(await lockOut(w.input, BIOMETRIC, "prompt")).toEqual({ ok: false, code: "locked_out" });
    expect(steps(w, "begin", "abandon")).toEqual(["begin", "abandon"]);
    expect(w.pending).toBeUndefined();
  });

  test("found at the next look, it ends the kept rotation there", async () => {
    const w = world();
    w.pending = { head: ROTATION, wrap: WRAP, stage: "made" };
    w.served.push(OTHER);
    expect(await resumeLockOut(w.input)).toEqual({ ok: false, code: "head_conflict" });
    expect(w.log).toContain("abandon");
    expect(w.log).not.toContain("post+wrap");
  });

  test("nothing kept, nothing to resume", async () => {
    const w = world();
    expect(await resumeLockOut(w.input)).toBeUndefined();
    expect(w.log).toEqual([]);
  });
});

describe("the computer that hosts the person's Sylo, as a place a rotation is made", () => {
  test("goes the phone's way: its trusted biometric key signs, else the committed words, else nothing", () => {
    expect(standingOf("home", TRUSTED, undefined)).toEqual({ can: true, way: "biometric", words: "ask" });
    expect(standingOf("home", { ...TRUSTED, committed: false, wrapNamed: false }, false)).toEqual({ can: true, way: "biometric", words: "new" });
    expect(standingOf("home", { ...TRUSTED, biometric: false }, undefined)).toEqual({ can: true, way: "words" });
    expect(standingOf("home", { committed: false, biometric: false, homeElsewhere: false, wrapNamed: false }, undefined)).toEqual({
      can: false,
      why: "no_signer",
    });
    expect(standingOf("home", { blocked: "keys_moving" }, undefined)).toEqual({ can: false, why: "keys_moving" });
    expect(standingOf("home", undefined, undefined)).toEqual({ can: false, why: "unavailable" });
  });

  test("another computer and a browser still make none", () => {
    expect(standingOf("desktop", TRUSTED, true)).toEqual({ can: false, why: "desktop" });
    expect(standingOf("web", TRUSTED, true)).toEqual({ can: false, why: "web" });
  });
});
