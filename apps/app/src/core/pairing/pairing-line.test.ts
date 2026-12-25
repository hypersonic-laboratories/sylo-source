// Adding and removing a device on an account that has a line (crypto objects spec, rule 357; backend API spec, rules 22 and 209), both
// phones' cores real and against the relay of the backend's routes, as pairing.test.ts runs them. The relay is held to the one rule this
// is about: a head that changes the trusted set is stored only with the line statement that states it, and no other head with one (`rule22`,
// which the backend's own tests hold it to on real heads of the same kinds, person-record-core.test.ts). The core's on-line call is a
// native instance's alone, so it is stood in for by one that holds the real head back until its statement is signed, and says
// `line_mismatch`, as the core does, for a change that leaves the trusted set as it was. What is checked is what the phones do around it:
// the approving phone sends the head and its statement in one request, the new phone waits for the head as served, a failure in between
// leaves nothing half-stored, and a computer says to use the phone.
import { BundleChain, type LineAct, PlatformDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDevice, type JoiningDevice } from "../device/app-device.ts";
import { type FakeKeysOptions, fakeKeys } from "../device/test-keys.ts";
import type { DevicesRoutes } from "../devices/backend.ts";
import { dropHome, removeDevice, resumeRemoval } from "../devices/removal.ts";
import { removalLine } from "../devices/words.ts";
import { type OnLine, type TakenLine, untakenLine } from "../people/own-line.ts";
import { memoryStore } from "../platform/device-store.ts";
import { lockOutLine } from "../rotation/words.ts";
import { ApproveCore } from "./approver.ts";
import type { ClaimedSession } from "./backend.ts";
import { JoinCore } from "./joiner.ts";
import { relay } from "./test-relay.ts";

const START = Date.UTC(2026, 10, 24, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
/** The account's line as served: its bytes are the core's to check, and that check is stood in for. */
const FIRST = Uint8Array.of(0x50, 0);

afterEach(() => {
  vi.restoreAllMocks();
});

function clock() {
  let at = START;
  return {
    now: () => at,
    wait: async (ms: number) => {
      at += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

async function until(ready: () => boolean, turns = 600): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    if (ready()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("never got there");
}

interface Options {
  readonly approverKeys?: FakeKeysOptions;
  /** Whether the account has a line (the default), and whether this place signs statements (a phone, the default). */
  readonly hasLine?: boolean;
  readonly here?: boolean;
  /** Whether the build reads the line at all (`RELEASE.peers`); off, the approver is given none. */
  readonly reads?: boolean;
  /** What the backend does with the approver's head and statement: stores them (the default), loses them, stores them and loses its answer, or refuses them. */
  readonly stores?: "yes" | "no" | "silently" | "second" | "refused";
  /** The new phone posts its head before the approving phone's request lands. */
  readonly joinerFirst?: boolean;
  /** What the core says of the served line when it is checked on its own; it passes when left out. */
  readonly lineCheck?: string;
  /** The line wasn't taken, with this code: what an approval is given in its place. */
  readonly untaken?: string;
}

async function world(options: Options = {}) {
  const time = clock();
  const approverKeys = fakeKeys(options.approverKeys);
  const approverStore = memoryStore();
  const approverDevice = await AppDevice.open(approverStore, "staging", { now: time.now, crypto, keys: approverKeys });
  const checker = await crypto();
  const between = relay(checker, approverDevice.genesis, time.now);
  const hasLine = options.hasLine !== false;
  /** Whether `head`, after the chain as stored, changes the trusted set: asked of the real core, as the backend asks it. */
  const moves = (head: Uint8Array, heads: readonly Uint8Array[] = between.heads): boolean => {
    const opened = checker.openChain({ heads: [...heads, head], pinned: null });
    if (!opened.ok) {
      return false;
    }
    const moved = opened.chain.lineState().seq === heads.length;
    opened.chain.drop();
    return moved;
  };
  /** What the backend does with the approver's next head and statement. */
  const backend = { stores: options.stores };
  const isStored = (head: Uint8Array): boolean => between.heads.some((each) => encodeBase64url(each) === encodeBase64url(head));
  /** What rule 22 refuses a head for, with the `line` it came with or none: undefined for a head it takes, or holds already. */
  const rule22 = (head: Uint8Array, statement?: Uint8Array): "line_missing" | "invalid_request" | undefined => {
    if (isStored(head)) {
      return undefined;
    }
    if (statement === undefined) {
      return hasLine && moves(head) ? "line_missing" : undefined;
    }
    return backend.stores !== "refused" && moves(head) ? undefined : "invalid_request";
  };
  /** Each head the backend stored with its statement, in one request. */
  const together: { head: Uint8Array; line: Uint8Array }[] = [];
  /** Every try of the approving phone's head with its statement, as its bytes. */
  const tries: string[] = [];
  const refusedBare: Uint8Array[] = [];
  let releaseApprover: (() => void) | undefined;
  const joinerWent = new Promise<void>((resolve) => {
    releaseApprover = resolve;
  });
  const joinerBackend: typeof between.joiner = {
    ...between.joiner,
    postHead: async (token, head) => {
      if (rule22(head) === "line_missing") {
        refusedBare.push(head);
        releaseApprover?.();
        return { ok: false, code: "line_missing" };
      }
      return between.joiner.postHead(token, head);
    },
  };
  const approverBackend: typeof between.approver = {
    ...between.approver,
    postHeadOnLine: async (head, statement) => {
      if (options.joinerFirst === true) {
        await joinerWent;
      }
      tries.push(`${encodeBase64url(head)}.${encodeBase64url(statement)}`);
      if (backend.stores === "no" || (backend.stores === "second" && tries.length === 1)) {
        return "network";
      }
      const refused = rule22(head, statement);
      if (refused !== undefined) {
        return { refused };
      }
      const stored = await between.approver.postHead(head);
      if (stored === "stored") {
        together.push({ head, line: statement });
      }
      if (backend.stores === "silently") {
        return "network";
      }
      return stored === "failed" ? { refused: "bundle_refused" } : stored;
    },
  };
  const signedIn: ClaimedSession[] = [];
  const kept: AppDevice[] = [];
  const joinerKeys = fakeKeys();
  const join = new JoinCore({
    device: () => AppDevice.pairingJoiner(memoryStore(), "staging", { now: time.now, crypto, keys: joinerKeys }),
    backend: joinerBackend,
    label: () => "Pixel 9 on Android 17",
    platform: () => "android",
    keep: async (joining: JoiningDevice) => {
      kept.push(await joining.keep());
    },
    signIn: (session) => signedIn.push(session),
    linkHost: () => STAGING_LINK_HOST,
    now: time.now,
    wait: time.wait,
  });
  const line: OnLine = { statements: hasLine ? [FIRST] : [], here: options.here !== false };
  const taken = { count: 0 };
  const approve = new ApproveCore({
    device: async () => approverDevice.approver(),
    backend: approverBackend,
    ...(options.reads === false
      ? {}
      : {
          takeLine: async (): Promise<TakenLine> => {
            taken.count += 1;
            return options.untaken === undefined ? { ok: true, line, card: undefined } : untakenLine(options.untaken, options.here !== false);
          },
        }),
    now: time.now,
    wait: time.wait,
  });

  // The core's on-line call, stood in for: the real head, held back until its statement is signed; `line_mismatch` for a change that
  // leaves the trusted set as it was, which needs no statement.
  const held = new Map<LineAct, Uint8Array>();
  const acts = { begun: 0, dropped: 0 };
  /** What each on-line call was asked with, but the chain. */
  const asks: { line: readonly Uint8Array[]; entry: unknown; homing: Uint8Array | undefined; at: number; statement: Uint8Array }[] = [];
  /** What the act asked the phone's key to sign, and the statement its signature finishes. */
  const toSign = { body: Uint8Array.of(1, 1), message: Uint8Array.of(2) };
  const signedSet = Uint8Array.of(0x51, 1);
  vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: false, code: "invalid_words" });
  vi.spyOn(PlatformDevice.prototype, "signChangeHeadOnLine").mockImplementation(function (this: PlatformDevice, input) {
    const { line: given, homing, ...rest } = input;
    asks.push({ line: given, entry: input.entry, homing, at: input.at, statement: input.statement });
    // as the core: the whole served line, from its statement 0, or nothing is signed
    if (given.length !== line.statements.length || given.some((each, at) => each !== line.statements[at])) {
      return { ok: false, code: given.length === 0 ? "stale_line" : "line_mismatch" };
    }
    // a home statement is the core's to check against a chain that names a home, which these chains don't: the head is made without it
    const head = this.signChangeHead(rest);
    if (!head.ok) {
      return head;
    }
    if (!moves(head.head, approverDevice.devices().heads())) {
      return { ok: false, code: "line_mismatch" };
    }
    acts.begun += 1;
    const act = {
      drop: () => {
        acts.dropped += 1;
      },
    } as unknown as LineAct;
    held.set(act, head.head);
    return { ok: true, act, members: {}, signer: new Uint8Array(32), statement: toSign };
  });
  const finish = PlatformDevice.prototype.finish;
  vi.spyOn(PlatformDevice.prototype, "finish").mockImplementation(function (this: PlatformDevice, input) {
    if (input.type !== "peer-line") {
      return finish.call(this, input);
    }
    // as the core: only the body the act gave, with a signature
    return input.body === toSign.body && input.signature.length > 8 ? { ok: true, signed: signedSet } : { ok: false, code: "bad_signature" };
  });
  vi.spyOn(SyloCrypto.prototype, "finishLineAct").mockImplementation((input) => {
    const head = held.get(input.act);
    if (head === undefined) {
      return { ok: false, code: "line_mismatch" };
    }
    held.delete(input.act);
    // as the core: an act is finished once, by its own signer's statement
    return input.statement === signedSet ? { ok: true, head, statement: signedSet } : { ok: false, code: "unknown_key" };
  });
  // the served line's own check: the core's, stood in for; it passes unless the test says what it refuses with
  vi.spyOn(BundleChain.prototype, "verifyOwnLine").mockImplementation(() =>
    options.lineCheck === undefined ? { ok: true, n: 0, line: new Uint8Array(32), replaced: false } : { ok: false, code: options.lineCheck },
  );
  const decode = SyloCrypto.prototype.decodeObject;
  vi.spyOn(SyloCrypto.prototype, "decodeObject").mockImplementation(function (this: SyloCrypto, type, object) {
    return type === "peer-line"
      ? { ok: true, object: { at: 1, key: { alg: "ed25519", pk: new Uint8Array(32) } }, id: new Uint8Array(32), sig: new Uint8Array() }
      : decode.call(this, type, object);
  } as typeof decode);

  /** The new phone shows its code, the phone signed in types it and approves. */
  const pair = async (): Promise<void> => {
    join.show();
    await until(() => join.getSnapshot().step === "showing");
    approve.type();
    approve.setTyped(join.getSnapshot().code ?? "");
    approve.submit();
    await until(() => approve.getSnapshot().step === "asking");
    approve.approve();
  };
  return {
    time,
    between,
    approverKeys,
    approverStore,
    approverDevice,
    join,
    approve,
    together,
    tries,
    refusedBare,
    signedIn,
    kept,
    taken,
    acts,
    asks,
    rule22,
    backend,
    line,
    pair,
  };
}

describe("approving a new phone with a trusted key, on an account that has a line", () => {
  it("the approving phone sends the head with its statement in one request, under one check, and the new phone is in", async () => {
    const w = await world();
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.together).toHaveLength(1);
    expect(w.together[0]).toEqual({ head: w.between.heads[1], line: Uint8Array.of(0x51, 1) });
    expect(w.between.heads).toHaveLength(2);
    // the approval went first, so the backend checked the head against a chain that didn't hold it yet
    const order = w.between.asked.filter((each) => each.startsWith("post_approval") || each.startsWith("post_bundle_head"));
    expect(order[0]).toBe("post_approval 200");
    // one Face ID for the statement adding the device and the line's statement
    expect(w.approverKeys.prompts).toHaveLength(1);
    expect(w.kept).toHaveLength(1);
    expect(w.taken.count).toBe(1);
    // the core was given the whole served line, the entry it adds, the statement the presence key signed, and the head's time
    expect(w.asks).toHaveLength(1);
    expect(w.asks[0]).toMatchObject({ line: w.line.statements, homing: undefined, at: expect.any(Number) });
    expect(w.asks[0]?.at).toBeGreaterThanOrEqual(START);
    expect(w.asks[0]?.entry).toMatchObject({ id: w.kept[0]?.id });
    expect(w.asks[0]?.statement.length).toBeGreaterThan(64);
  });

  it("a platform whose check covers one signature asks a second time, for the line's statement", async () => {
    const w = await world({ approverKeys: { holds: false } });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined");
    expect(w.approverKeys.prompts).toHaveLength(2);
    expect(w.together).toHaveLength(1);
  });

  it("the second check dismissed leaves no head anywhere: the act is dropped, nothing is sent, and the sheet stays up", async () => {
    const w = await world({ approverKeys: { holds: false, checks: ["pass", "cancelled"] } });
    await w.pair();
    await until(() => w.approve.getSnapshot().problem !== undefined);
    expect(w.acts).toEqual({ begun: 1, dropped: 1 });
    expect(w.between.asked.some((each) => each.startsWith("post_approval"))).toBe(false);
    expect(w.between.heads).toHaveLength(1);
    expect(w.together).toEqual([]);
    expect(w.approve.getSnapshot().step).toBe("asking");
  });

  it("the new phone, posting first, is told line_missing and waits for the head the approving phone stores", async () => {
    const w = await world({ joinerFirst: true });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.refusedBare).toHaveLength(1);
    expect(w.together).toHaveLength(1);
    // the head the new phone was refused alone is the one that then landed with its statement
    expect(w.refusedBare[0]).toEqual(w.between.heads[1]);
    expect(w.kept).toHaveLength(1);
  });

  it("no answer the first time: the same bytes go once more, and the pairing goes through with nobody asked again", async () => {
    const w = await world({ stores: "second" });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.tries).toHaveLength(2);
    expect(w.tries[1]).toBe(w.tries[0]);
    expect(w.approverKeys.prompts).toHaveLength(1);
  });

  it("no answer twice: the pairing is declined, no head is stored by either phone, and no device is added", async () => {
    const w = await world({ stores: "no" });
    await w.pair();
    await until(() => w.approve.getSnapshot().step === "ended" && w.join.getSnapshot().step === "ended", 4000);
    expect(w.tries).toHaveLength(2);
    // declined at the backend, so the new phone hears it at once
    expect(w.join.getSnapshot().ended?.code).toBe("declined");
    expect(w.between.heads).toHaveLength(1);
    expect(w.together).toEqual([]);
    expect(w.kept).toEqual([]);
    expect(w.signedIn).toEqual([]);
  });

  it("a backend that refuses the head and its statement: both phones are told, neither keeps anything of it, and the same two pair once it takes them", async () => {
    // what the backend did to every one of these until change `line-with-device-change`
    const w = await world({ stores: "refused" });
    await w.pair();
    await until(() => w.approve.getSnapshot().step === "ended" && w.join.getSnapshot().step === "ended", 4000);
    expect(w.approve.getSnapshot().ended).toEqual({ code: "invalid_request", line: "Something went wrong, so nothing was added. Start again." });
    expect(w.join.getSnapshot().ended).toEqual({ code: "declined", line: "Your other device said no, so this one wasn't added." });
    expect([w.tries.length, w.between.heads.length, w.approverDevice.devices().heads().length]).toEqual([1, 1, 1]);
    expect([w.kept, w.signedIn]).toEqual([[], []]);
    w.backend.stores = "yes";
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect([w.together.length, w.between.heads.length, w.kept.length]).toEqual([1, 2, 1]);
    // the head that landed is a new one: nothing of the refused one was sent again
    expect(new Set(w.tries).size).toBe(2);
  });

  it("the same refusal once the new phone had claimed: it waits for a head that never comes, then says it couldn't finish, and nothing is kept", async () => {
    const w = await world({ stores: "refused", joinerFirst: true });
    await w.pair();
    await until(() => w.approve.getSnapshot().step === "ended" && w.join.getSnapshot().step === "ended", 4000);
    expect(w.join.getSnapshot().ended).toEqual({ code: "head_missing", line: "This device couldn't finish joining your account. Start again." });
    expect([w.refusedBare.length, w.between.heads.length, w.kept, w.signedIn]).toEqual([1, 1, [], []]);
  });

  it("the request stored and its answer lost: the chain shows it, and the pairing goes through", async () => {
    const w = await world({ stores: "silently" });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.together).toHaveLength(1);
    expect(w.between.heads).toHaveLength(2);
  });
});

describe("an approval that leaves the trusted set as it was", () => {
  it("a phone with no trusted key approves with a plain head, no statement, and the new phone stores it as before", async () => {
    const w = await world({ approverKeys: { biometrics: "not-enrolled" } });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.together).toEqual([]);
    expect(w.refusedBare).toEqual([]);
    expect(w.acts.begun).toBe(0);
    expect(w.between.heads).toHaveLength(2);
    expect(w.approverKeys.prompts).toHaveLength(1);
  });
});

describe("a served line the core refuses on its own", () => {
  it("is never taken for a change that needs no statement: nothing is approved, and the sheet says why", async () => {
    // a phone with no trusted key: the on-line call says `line_mismatch`, which is also the core's word for a line that doesn't
    // state the chain, so the line is checked on its own before the plain head is made
    const w = await world({ approverKeys: { biometrics: "not-enrolled" }, lineCheck: "line_broken" });
    await w.pair();
    await until(() => w.approve.getSnapshot().problem !== undefined);
    expect(w.approve.getSnapshot()).toMatchObject({
      step: "asking",
      problem: "This device couldn't confirm your account's record with Sylo's servers, so nothing was changed. Try again later.",
    });
    expect(w.between.heads).toHaveLength(1);
    expect(w.between.asked.some((each) => each.startsWith("post_approval"))).toBe(false);
  });
});

describe("a line that wasn't taken, at an approval", () => {
  it.each(["line_swapped", "stale_line", "not_yet_valid", "network", "line_refused"])(
    "%s: a trusted key's approval, which would need a statement, is refused before anything is asked",
    async (code) => {
      const w = await world({ untaken: code });
      await w.pair();
      await until(() => w.approve.getSnapshot().problem !== undefined || w.approve.getSnapshot().step === "ended");
      expect(w.approverKeys.prompts).toEqual([]);
      expect(w.between.heads).toHaveLength(1);
      if (code !== "network") {
        expect(w.approve.getSnapshot()).toMatchObject({
          step: "asking",
          problem: "This device couldn't confirm your account's record with Sylo's servers, so nothing was changed. Try again later.",
        });
      }
    },
  );

  it.each(["line_swapped", "stale_line", "network"])("%s: an approval that leaves the trusted set alone goes through as it always did", async (code) => {
    const w = await world({ untaken: code, approverKeys: { biometrics: "not-enrolled" } });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.together).toEqual([]);
    expect(w.between.heads).toHaveLength(2);
  });
});

describe("an account with no line, or a build that reads none", () => {
  it.each<[string, Options]>([
    ["no line", { hasLine: false }],
    ["the switch off", { hasLine: false, reads: false }],
  ])("%s: the approval is made and stored as it always was", async (_name, options) => {
    const w = await world(options);
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.acts.begun).toBe(0);
    expect(w.together).toEqual([]);
    expect(w.taken.count).toBe(options.reads === false ? 0 : 1);
    expect(w.approverKeys.prompts).toHaveLength(1);
    // the new phone stored the head itself, as it claims
    expect(w.between.asked.filter((each) => each.startsWith("post_bundle_head"))).toEqual(["post_bundle_head 200"]);
  });
});

describe("a computer or a browser, which signs no line statement", () => {
  it("a trusted key there says to use the phone before anything is asked, and the sheet stays up", async () => {
    const w = await world({ here: false });
    await w.pair();
    await until(() => w.approve.getSnapshot().problem !== undefined);
    expect(w.approve.getSnapshot()).toMatchObject({ step: "asking", problem: "To add this device, approve it in the Sylo app on your phone." });
    expect(w.approverKeys.prompts).toEqual([]);
    expect(w.between.heads).toHaveLength(1);
    expect(w.between.asked.some((each) => each.startsWith("post_approval"))).toBe(false);
  });

  it("an approval that wouldn't move the line goes through there as before", async () => {
    const w = await world({ here: false, approverKeys: { biometrics: "not-enrolled" } });
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    expect(w.together).toEqual([]);
    expect(w.between.heads).toHaveLength(2);
  });
});

describe("removing a device a trusted key added, on an account that has a line", () => {
  /** Rule 22's two refusals as `post_bundle_head` answers them: `line_missing` is the detail of a refused bundle, the other a code of its own. */
  const refusal = (code: "line_missing" | "invalid_request") => (code === "line_missing" ? { refused: "bundle_refused", detail: code } : { refused: code });
  /** Two phones on the account, the second approved by the first's trusted key, and the routes a removal uses, held to the same rule. */
  async function paired(options: Options & { posts?: "stored" | "network" | "line_missing" | "silently" } = {}) {
    const w = await world(options);
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    const answers: { posts: string } = { posts: options.posts ?? "stored" };
    const posted: { head: Uint8Array; line: Uint8Array | undefined }[] = [];
    const pushed: Uint8Array[] = [];
    const routes = {
      chain: async () => ({ ok: true as const, value: [...w.between.heads] }),
      postHead: async (head: Uint8Array, statement?: Uint8Array) => {
        posted.push({ head, line: statement });
        if (answers.posts === "network") {
          return "network" as const;
        }
        if (answers.posts === "refused") {
          return { refused: "bundle_refused", detail: "stale_line" };
        }
        if (answers.posts === "silently") {
          w.between.heads.push(head);
          return "network" as const;
        }
        const refused = answers.posts === "line_missing" ? answers.posts : w.rule22(head, statement);
        if (refused !== undefined) {
          return refusal(refused);
        }
        w.between.heads.push(head);
        return "stored" as const;
      },
      putScopeWrap: async () => ({ ok: true as const, value: {} }),
      pushHead: async (_account: Uint8Array, head: Uint8Array) => {
        pushed.push(head);
        const decoded = (await crypto()).decodeObject("bundle", head);
        const pin = { seq: decoded.ok ? Number(decoded.object.seq) : 0, id: decoded.ok ? decoded.id : new Uint8Array() };
        return { ok: true as const, value: { sylo: pin, keyrelease: pin, syloHead: "taken", keyreleaseHead: "taken" } };
      },
    } as unknown as DevicesRoutes;
    const [added] = w.kept;
    if (added === undefined) {
      throw new Error("no second phone");
    }
    w.approverKeys.prompts.length = 0;
    return { ...w, routes, posted, pushed, answers, target: added.id };
  }
  const line =
    (w: Awaited<ReturnType<typeof paired>>, here = true) =>
    async (): Promise<TakenLine> => ({ ok: true, line: { ...w.line, here }, card: undefined });

  it("the head goes to the backend with its statement in one request, under one check, and only then to the objects", async () => {
    const w = await paired();
    const removed = await removeDevice({
      device: w.approverDevice.devices(),
      routes: w.routes,
      store: w.approverStore,
      target: w.target,
      prompt: "Remove",
      line: line(w),
    });
    expect(removed).toEqual({ ok: true, state: "removed" });
    expect(w.posted).toHaveLength(1);
    expect(w.posted[0]?.line).toEqual(Uint8Array.of(0x51, 1));
    expect(w.pushed).toEqual([w.posted[0]?.head]);
    expect(w.approverKeys.prompts).toEqual(["Remove"]);
    expect(w.between.heads).toHaveLength(3);
  });

  it("no answer: the head may be stored, so it is noted with its statement, kept nowhere and sent to no object, and posted again as the same bytes", async () => {
    const w = await paired({ posts: "network" });
    const device = w.approverDevice.devices();
    const input = { device, routes: w.routes, store: w.approverStore, target: w.target, prompt: "Remove", line: line(w) };
    expect(await removeDevice(input)).toEqual({ ok: true, state: "unconfirmed" });
    expect(w.pushed).toEqual([]);
    expect(device.heads()).toHaveLength(2);
    const noted = JSON.parse((await w.approverStore.get("sylo.devices.pending")) ?? "{}") as Record<string, unknown>;
    expect(noted).toMatchObject({ stored: false, kept: false, line: encodeBase64url(Uint8Array.of(0x51, 1)) });
    // the next look, still with no answer: the same bytes again, and still nothing kept or sent on
    expect(await resumeRemoval(device, w.routes, w.approverStore)).toEqual({ ok: true, state: "unconfirmed" });
    expect(w.pushed).toEqual([]);
    // the backend answers: stored, and only now kept by this device and sent to the objects, with nobody asked again
    w.answers.posts = "stored";
    expect(await resumeRemoval(device, w.routes, w.approverStore)).toEqual({ ok: true, state: "removed" });
    expect(w.posted).toHaveLength(3);
    expect(new Set(w.posted.map((each) => `${encodeBase64url(each.head)}.${encodeBase64url(each.line ?? new Uint8Array())}`)).size).toBe(1);
    expect(w.pushed).toEqual([w.posted[0]?.head]);
    expect(device.heads()).toHaveLength(3);
    expect(w.approverKeys.prompts).toEqual(["Remove"]);
    expect(await w.approverStore.get("sylo.devices.pending")).toBeUndefined();
  });

  it("a definite refusal after no answer drops the note: the head can never land, and nothing was kept or sent", async () => {
    const w = await paired({ posts: "network" });
    const device = w.approverDevice.devices();
    await removeDevice({ device, routes: w.routes, store: w.approverStore, target: w.target, prompt: "Remove", line: line(w) });
    w.answers.posts = "refused";
    expect(await resumeRemoval(device, w.routes, w.approverStore)).toEqual({ ok: false, code: "stale_line" });
    expect(await w.approverStore.get("sylo.devices.pending")).toBeUndefined();
    expect(w.pushed).toEqual([]);
    expect(device.heads()).toHaveLength(2);
  });

  it("a backend that refuses the head and its statement: nothing is noted, kept or sent on, and the removal goes through once it takes them", async () => {
    // what the backend did to every one of these until change `line-with-device-change`
    const w = await paired();
    w.backend.stores = "refused";
    const device = w.approverDevice.devices();
    const input = { device, routes: w.routes, store: w.approverStore, target: w.target, prompt: "Remove", line: line(w) };
    expect(await removeDevice(input)).toEqual({ ok: false, code: "invalid_request" });
    expect(removalLine("invalid_request")).toBe("Something went wrong, so nothing was removed. Try again.");
    expect(await w.approverStore.get("sylo.devices.pending")).toBeUndefined();
    expect([w.pushed, device.heads().length, w.between.heads.length]).toEqual([[], 2, 2]);
    w.backend.stores = "yes";
    expect(await removeDevice(input)).toEqual({ ok: true, state: "removed" });
    expect([w.pushed.length, w.between.heads.length]).toEqual([1, 3]);
  });

  it("no answer, and the chain then shows the head stored: kept and sent on at once", async () => {
    const w = await paired({ posts: "silently" });
    const device = w.approverDevice.devices();
    expect(await removeDevice({ device, routes: w.routes, store: w.approverStore, target: w.target, prompt: "Remove", line: line(w) })).toEqual({
      ok: true,
      state: "removed",
    });
    expect(w.pushed).toHaveLength(1);
  });

  it("a build that reads no line makes a bare head, which the backend refuses: it is never kept or sent to the objects", async () => {
    const w = await paired();
    const removed = await removeDevice({ device: w.approverDevice.devices(), routes: w.routes, store: w.approverStore, target: w.target, prompt: "Remove" });
    expect(removed).toEqual({ ok: false, code: "line_missing" });
    expect(w.posted).toEqual([{ head: expect.any(Uint8Array), line: undefined }]);
    expect(w.pushed).toEqual([]);
    expect(w.approverDevice.devices().heads()).toHaveLength(2);
    expect(await w.approverStore.get("sylo.devices.pending")).toBeUndefined();
  });

  it("a computer says to use the phone before anything is asked", async () => {
    const w = await paired();
    const removed = await removeDevice({
      device: w.approverDevice.devices(),
      routes: w.routes,
      store: w.approverStore,
      target: w.target,
      prompt: "Remove",
      line: line(w, false),
    });
    expect(removed).toEqual({ ok: false, code: "use_phone" });
    expect(w.approverKeys.prompts).toEqual([]);
    expect(w.posted).toEqual([]);
  });

  it.each(["network", "line_mismatch", "stale_line", "line_broken", "line_swapped", "not_yet_valid"])(
    "a line that wasn't taken (%s) stops a removal that would need a statement, before anything is asked",
    async (code) => {
      const w = await paired();
      const removed = await removeDevice({
        device: w.approverDevice.devices(),
        routes: w.routes,
        store: w.approverStore,
        target: w.target,
        prompt: "Remove",
        line: async () => untakenLine(code),
      });
      expect(removed).toEqual({ ok: false, code });
      expect(w.approverKeys.prompts).toEqual([]);
      expect(w.posted).toEqual([]);
    },
  );

  it.each(["line_swapped", "stale_line", "network"])(
    "a line that wasn't taken (%s) never stops a removal that leaves the trusted set alone: the plain head is made and stored as before",
    async (code) => {
      // a phone with no trusted key: the device it added isn't trusted either, so removing it moves nothing
      const w = await paired({ approverKeys: { biometrics: "not-enrolled" } });
      const removed = await removeDevice({
        device: w.approverDevice.devices(),
        routes: w.routes,
        store: w.approverStore,
        target: w.target,
        prompt: "Remove",
        line: async () => untakenLine(code),
      });
      expect(removed).toEqual({ ok: true, state: "removed" });
      expect(w.posted).toEqual([{ head: expect.any(Uint8Array), line: undefined }]);
      expect(w.approverKeys.prompts).toEqual(["Remove"]);
    },
  );
});

describe("the computer that hosts the Sylo, removed on an account that has a line", () => {
  /** Two phones, the second approved by the first's trusted key; the chain is read as naming the second as the home. */
  async function hosted(options: Options = {}) {
    const w = await world(options);
    await w.pair();
    await until(() => w.join.getSnapshot().step === "joined" && w.approve.getSnapshot().step === "added");
    const [added] = w.kept;
    if (added === undefined) {
      throw new Error("no second device");
    }
    vi.spyOn(BundleChain.prototype, "home").mockReturnValue(added.id);
    w.approverKeys.prompts.length = 0;
    w.asks.length = 0;
    const posted: { head: Uint8Array; line: Uint8Array | undefined }[] = [];
    const routes = {
      chain: async () => ({ ok: true as const, value: [...w.between.heads] }),
      postHead: async (head: Uint8Array, statement?: Uint8Array) => {
        posted.push({ head, line: statement });
        return "network" as const;
      },
    } as unknown as DevicesRoutes;
    return { ...w, target: added.id, routes, posted };
  }

  it("on a phone: the home statement goes to the core with the whole line, and the head comes with its set statement", async () => {
    const w = await hosted();
    const signed = await w.approverDevice.devices().signRemoval(w.target, "Remove", w.line);
    expect(signed).toMatchObject({ ok: true, line: Uint8Array.of(0x51, 1) });
    expect(w.asks).toHaveLength(1);
    expect(w.asks[0]?.line).toEqual(w.line.statements);
    expect(w.asks[0]?.homing?.length).toBeGreaterThan(64);
    expect(w.asks[0]?.entry).toBeUndefined();
    // three signatures: one check covers the home statement and the removal's, and the line's statement asks again
    expect(w.approverKeys.prompts).toEqual(["Remove", "Remove"]);
  });

  it("on a computer: use the phone, before anything is asked", async () => {
    const w = await hosted();
    const device = w.approverDevice.devices();
    expect(await device.signRemoval(w.target, "Remove", { ...w.line, here: false })).toEqual({ ok: false, code: "use_phone" });
    expect(device.strands?.(w.target, { ...w.line, here: false })).toBe("use_phone");
    // and a line that wasn't taken stops the same removal with its own code
    expect(device.strands?.(w.target, { statements: [], here: true, untaken: "line_swapped" })).toBe("line_swapped");
    // a phone, an account with no line, and a device no trusted key added are not stranded
    expect(device.strands?.(w.target, w.line)).toBeUndefined();
    expect(device.strands?.(w.target, { statements: [], here: false })).toBeUndefined();
    expect(device.strands?.(w.approverDevice.id, { ...w.line, here: false })).toBe("use_phone");
    expect(device.strands?.(new Uint8Array(16), { ...w.line, here: false })).toBeUndefined();
    expect(w.approverKeys.prompts).toEqual([]);
  });

  it("the desktop's own native code is never run for it: the person is told before they are asked", async () => {
    const w = await hosted();
    let ran = 0;
    const dropped = await dropHome({
      device: w.approverDevice.devices(),
      routes: w.routes,
      store: w.approverStore,
      prompt: "Remove",
      removes: w.target,
      line: async () => ({ ok: true, line: { ...w.line, here: false }, card: undefined }),
      native: async () => {
        ran += 1;
        return { ok: false, code: "unexpected" };
      },
    });
    expect(dropped).toEqual({ ok: false, code: "use_phone" });
    expect(ran).toBe(0);
    expect(w.posted).toEqual([]);
  });

  it("and a head native code made all the same, which the line would have to state, is never sent", async () => {
    const w = await hosted();
    vi.spyOn(BundleChain.prototype, "home").mockReturnValue(null);
    // a bare head that takes a trusted key out: what native code that knows no line would make
    const bare = await w.approverDevice.devices().signRemoval(w.target, "Remove");
    if (!bare.ok) {
      throw new Error(bare.code);
    }
    const dropped = await dropHome({
      device: w.approverDevice.devices(),
      routes: w.routes,
      store: w.approverStore,
      prompt: "Remove",
      line: async () => ({ ok: true, line: { ...w.line, here: false }, card: undefined }),
      native: async () => ({ ok: true, head: bare.head }),
    });
    expect(dropped).toEqual({ ok: false, code: "use_phone" });
    expect(w.posted).toEqual([]);
  });
});

describe("what the person is told", () => {
  it("on a computer: to use the phone, for a removal and for a lock-out", () => {
    expect(removalLine("use_phone")).toBe("To remove this device, use the Sylo app on your phone.");
    expect(lockOutLine("use_phone")).toBe("To remove a device and lock it out, use the Sylo app on your phone.");
  });

  it("in a build that makes no line statement, on an account that has a line: that this build can't, and who can. Never to update", () => {
    const line = "This build can't change trusted devices on this account yet. Use the phone that set it up.";
    expect(removalLine("line_missing")).toBe(line);
    expect(lockOutLine("line_missing")).toBe(line);
    expect(line).not.toMatch(/update/i);
  });

  it("a served line this device didn't take: one plain sentence of its own, never the catch-all", () => {
    const line = "This device couldn't confirm your account's record with Sylo's servers, so nothing was changed. Try again later.";
    for (const code of ["line_swapped", "stale_line", "not_yet_valid", "line_mismatch", "line_broken", "line_refused"]) {
      expect(removalLine(code)).toBe(line);
      expect(lockOutLine(code)).toBe(line);
    }
    expect(removalLine("anything_else")).toBe("Something went wrong, so nothing was removed. Try again.");
  });

  it("a kept lock-out the account's new record keeps from landing: what happened, that nothing is lost, and what to do", () => {
    expect(lockOutLine("line_missing", true)).toBe(
      "Your account changed while this device was locking out the others, so it couldn't finish. Nothing is lost. Add or remove any device, then lock out again.",
    );
  });

  it("a removal the servers haven't answered: not removed yet, and still trying", () => {
    expect(removalLine("unconfirmed")).toBe("Sylo's servers haven't confirmed this yet, so the device is still on your account. This device keeps trying.");
  });
});
