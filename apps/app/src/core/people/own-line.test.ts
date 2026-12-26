// This account's own line and card, as a device keeps them up (./own-line.ts), with the real crypto core checking real statements: the
// chain, the line and the cards are the peers vectors' own (docs/specs/crypto-objects-peers/v1.vectors.json), since a statement and a card
// are signed only on a phone and the WebAssembly module signs neither. What a phone's core alone does (signing the first statement, making
// the card) is stood in for, and what is checked is what this module does around it: what is read and when, the one fact a device
// remembers, the rule for the first statement, and that a line which doesn't pass is never signed on or started over by itself.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorCase } from "@sylo/vectors/vectors";
import { beforeEach, describe, expect, test } from "vitest";
import vectors from "../../../../../docs/specs/crypto-objects-peers/v1.vectors.json" with { type: "json" };
import { memoryStore } from "../platform/device-store.ts";
import {
  CANCELLED_WAIT_MS,
  everyCoreKnowsPeers,
  type FirstStatement,
  forgetSignedFirstForTests,
  type LineChecked,
  type LineReader,
  type PublishInput,
  publishRecord,
  REFUSED_WAIT_MS,
  type RecordDevice,
  readFirstKept,
  readOwnRecord,
  refusalOf,
  takeLine,
} from "./own-line.ts";

const cases = parseVectorFile(JSON.stringify(vectors), "crypto-objects-peers", 1).cases;
const core = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const ORIGIN = "https://api.example.com";

function vector(id: string): VectorCase {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`the peers vectors have no ${id}`);
  }
  return found;
}

const list = (id: string, name: string): Uint8Array[] =>
  vector(id)
    .inputs.array(name)
    .map((each) => (each instanceof Uint8Array ? each : new Uint8Array()));

// The vectors' one chain: a genesis, two heads that change the trusted set, a plain head, a rotation, and a head that changes the set again.
const HEADS = list("verify-own-line-whole", "heads");
// Its line: the first statement, a `set` statement for each of heads 1 and 2, the handoff of head 4, and head 5's `set` statement.
const LINE = list("verify-own-line-whole", "held");
/** A first statement signed later that starts that line over, and one signed earlier, which starts nothing over. */
const [OVER = new Uint8Array()] = list("verify-own-line-start-over", "statements");
/** A card stands in by its bytes alone: making and checking one is the core's, on a phone. */
const CARD = Uint8Array.of(4, 4, 4);

const chain = (() => {
  const opened = core.openChain({ heads: HEADS, pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return opened.chain;
})();
const ACCOUNT = chain.last().account;

/** A statement's signer's key id, and when it says it was signed, as the core reads them. */
function read(statement: Uint8Array): { readonly id: Uint8Array; readonly at: number; readonly kid: Uint8Array } {
  const decoded = core.decodeObject("peer-line", statement);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  const key = decoded.object.key as { alg: string; pk: Uint8Array };
  return { id: decoded.id, at: Number(decoded.object.at), kid: core.keyId(key.alg, key.pk) };
}

/** The device's clock: a minute after the latest statement of the vectors was signed, unless a test moves it. */
const clock = { now: 0 };
const LATEST = Math.max(...[...LINE, OVER].map((each) => read(each).at));
beforeEach(() => {
  clock.now = LATEST + 60_000;
  forgetSignedFirstForTests();
});

/** Whether `kid` is in the trusted set the chain has now, after its last head: what a device asks of a statement 0 it hasn't seen. */
const signsNow = (kid: Uint8Array): boolean => chain.lineState().set.some((each) => encodeBase64url(each) === encodeBase64url(kid));

/** The check a device makes of a served line, as core/device/app-device.ts makes it: the core's, against the device's own chain. */
function checkLine(statements: readonly Uint8Array[]): LineChecked {
  const [first] = statements;
  if (first === undefined) {
    return { ok: false, code: "stale_line" };
  }
  const checked = chain.verifyOwnLine({ held: statements, statements: [], now: null });
  if (!checked.ok) {
    return { ok: false, code: checked.code };
  }
  const { id, at, kid } = read(first);
  return { ok: true, n: checked.n, now: clock.now, first: { bytes: first, id, at, current: signsNow(kid) } };
}

const reader: LineReader = { account: () => ACCOUNT, checkLine };

interface Served {
  line: Uint8Array[];
  card?: Uint8Array;
  /** What the next requests are answered with instead, by method and path prefix. */
  fails: Map<string, { status: number; body: unknown; retryAfter?: number }>;
  readonly asked: string[];
  readonly bodies: { path: string; body: unknown }[];
  page: number;
}

/** A backend that serves one account's record as rule 204 does, and takes `put_line`, `put_card`, a head and `get_devices`. */
function backend(start: Partial<Pick<Served, "line" | "card">> = {}) {
  const served: Served = {
    line: start.line ?? [],
    fails: new Map(),
    asked: [],
    bodies: [],
    page: 256,
    ...(start.card === undefined ? {} : { card: start.card }),
  };
  const answer = (status: number, body: unknown, retryAfter?: number): Response =>
    new Response(JSON.stringify(body), { status, ...(retryAfter === undefined ? {} : { headers: { "retry-after": String(retryAfter) } }) });
  /** The record as rule 204 serves it from statement `from` on. */
  const record = (from: number): Response => {
    const page = served.line.slice(from, from + served.page);
    const [first] = served.line;
    return answer(200, {
      account: encodeBase64url(ACCOUNT),
      ...(first === undefined ? {} : { first: encodeBase64url(first), line: page.map((each) => encodeBase64url(each)) }),
      ...(from + page.length < served.line.length ? { more: true } : {}),
      ...(served.card === undefined ? {} : { card: encodeBase64url(served.card), at: 1 }),
    });
  };
  const member = (body: unknown, name: string): Uint8Array => decodeBase64url(String(Reflect.get(Object(body), name))) ?? new Uint8Array();
  const routes: Record<string, (body: unknown, from: number) => Response> = {
    [`GET /v1/people/${encodeBase64url(ACCOUNT)}`]: (_body, from) => record(from),
    "PUT /v1/people/line": (body) => {
      served.line = [member(body, "statement")];
      return answer(200, { n: 0, line: encodeBase64url(new Uint8Array(32)) });
    },
    "PUT /v1/people/card": (body) => {
      served.card = member(body, "card");
      return answer(200, { epoch: 1, at: 2 });
    },
  };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(url);
    const route = `${init.method ?? "GET"} ${pathname}`;
    served.asked.push(`${route}${searchParams.size > 0 ? `?${searchParams}` : ""}`);
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    if (body !== undefined) {
      served.bodies.push({ path: pathname, body });
    }
    const failing = [...served.fails].find(([key]) => route.startsWith(key));
    if (failing !== undefined) {
      return answer(failing[1].status, failing[1].body, failing[1].retryAfter);
    }
    return routes[route]?.(body, Number(searchParams.get("n") ?? 1)) ?? answer(404, { error: "not_found" });
  };
  return { served, target: { origin: ORIGIN, backendToken: async () => "token", fetch } };
}

describe("reading this account's own record", () => {
  test("gives the whole line from statement 0 and the card, page by page", async () => {
    const { served, target } = backend({ line: LINE, card: CARD });
    served.page = 2;
    expect(await readOwnRecord(target, ACCOUNT)).toEqual({ ok: true, line: LINE, card: CARD });
    expect(served.asked).toEqual([0, 2, 4].map((n) => `GET /v1/people/${encodeBase64url(ACCOUNT)}?n=${n}`));
  });

  test("an account with no line reads as none, and a refusal or no answer as its code", async () => {
    const { served, target } = backend();
    expect(await readOwnRecord(target, ACCOUNT)).toEqual({ ok: true, line: [], card: undefined });
    served.fails.set("GET /v1/people", { status: 429, body: { error: "rate_limited" } });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: false, code: "rate_limited" });
    served.fails.set("GET /v1/people", { status: 503, body: {} });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: false, code: "network" });
    served.fails.set("GET /v1/people", { status: 200, body: { account: encodeBase64url(ACCOUNT), line: ["not base64url!"] } });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: false, code: "unexpected" });
    // an answer that says more follow and gives nothing would never end
    served.fails.set("GET /v1/people", { status: 200, body: { account: encodeBase64url(ACCOUNT), line: [], more: true } });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: false, code: "unexpected" });
  });

  test("the talk card served comes with it, and a flow that takes the line is given it", async () => {
    const { served, target } = backend();
    const talk = Uint8Array.of(7, 7);
    const body = { account: encodeBase64url(ACCOUNT), line: [], talk_at: 1 };
    served.fails.set("GET /v1/people", { status: 200, body: { ...body, talk: encodeBase64url(talk) } });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: true, talk });
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: true, talk: true })).toMatchObject({ ok: true, talk });
    // a build that keeps no talk keys up is given none, and locks out as before
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: true })).not.toHaveProperty("talk");
    served.fails.set("GET /v1/people", { status: 200, body: { ...body, talk: "AAAAA" } });
    expect(await readOwnRecord(target, ACCOUNT)).toMatchObject({ ok: false, code: "unexpected" });
  });
});

describe("taking a served line before signing on it", () => {
  test("a line that passes the core's check against the device's own chain is taken, and its statement 0 remembered", async () => {
    const { target } = backend({ line: LINE });
    const store = memoryStore();
    const taken = await takeLine({ device: reader, store, target, here: true });
    expect(taken).toEqual({ ok: true, line: { statements: LINE, here: true }, card: undefined });
    const first = core.decodeObject("peer-line", LINE[0] ?? new Uint8Array());
    expect(await readFirstKept(store, ACCOUNT)).toEqual({ id: first.ok ? first.id : undefined, at: first.ok ? first.object.at : undefined });
    // the same line again is taken again
    expect((await takeLine({ device: reader, store, target, here: false })).ok).toBe(true);
  });

  test.each([
    ["a statement left out", [LINE[0], LINE[2], LINE[3], LINE[4]], "line_broken"],
    ["two statements swapped", [LINE[0], LINE[2], LINE[1], LINE[3], LINE[4]], "line_broken"],
    ["a line that lags the chain", LINE.slice(0, 4), "line_mismatch"],
    ["a line that doesn't begin at number 0", LINE.slice(1), "line_broken"],
  ])("%s is a plain failure with the core's code, and nothing is remembered", async (_name, line, code) => {
    const { target } = backend({ line: line as Uint8Array[] });
    const store = memoryStore();
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code });
    expect(await readFirstKept(store, ACCOUNT)).toBeUndefined();
  });

  test("a line started over by a later first statement is taken, and the line it replaced is refused from then on", async () => {
    const { served, target } = backend({ line: LINE });
    const store = memoryStore();
    await takeLine({ device: reader, store, target, here: true });
    // the account's line was started over: the new statement 0 was signed after the one this device remembers, and passes whole
    served.line = [OVER];
    expect((await takeLine({ device: reader, store, target, here: true })).ok).toBe(true);
    const over = core.decodeObject("peer-line", OVER);
    expect((await readFirstKept(store, ACCOUNT))?.id).toEqual(over.ok ? over.id : undefined);
    // the start-over was signed by a signer the chain trusts now, as another of the person's devices would sign it
    expect(signsNow(read(OVER).kid)).toBe(true);
    // the old line still passes the core's check against the chain: only what the device remembers refuses it
    served.line = LINE;
    expect(checkLine(LINE).ok).toBe(true);
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "line_swapped" });
    expect((await readFirstKept(store, ACCOUNT))?.id).toEqual(over.ok ? over.id : undefined);
  });

  /** A device whose chain is `heads`, checking a served line with the real core as `reader` does. */
  function readerOn(heads: Uint8Array[]): LineReader {
    const opened = core.openChain({ heads, pinned: null });
    if (!opened.ok || encodeBase64url(opened.chain.last().account) !== encodeBase64url(ACCOUNT)) {
      throw new Error("the vector's chain isn't this account's");
    }
    return {
      account: () => ACCOUNT,
      checkLine: (statements) => {
        const [first] = statements;
        const checked = opened.chain.verifyOwnLine({ held: statements, statements: [], now: null });
        if (!checked.ok || first === undefined) {
          return { ok: false, code: checked.ok ? "stale_line" : checked.code };
        }
        const { id, at, kid } = read(first);
        const current = opened.chain.lineState().set.some((each) => encodeBase64url(each) === encodeBase64url(kid));
        return { ok: true, n: checked.n, now: clock.now, first: { bytes: first, id, at, current } };
      },
    };
  }

  test("a whole line by a signer the chain has since replaced is refused by the core itself, at first sight too (the vectors' own forged line)", async () => {
    // a statement 0 at the head before the rotation that took the signer out, and a handoff it signed for that rotation
    const id = "verify-own-line-replaced-signer-line";
    const device = readerOn(list(id, "heads"));
    const { target } = backend({ line: list(id, "held") });
    const store = memoryStore();
    expect(await takeLine({ device, store, target, here: true })).toMatchObject({ ok: false, code: "line_refused" });
    expect(await readFirstKept(store, ACCOUNT)).toBeUndefined();
    // and it stops a lock-out too: the core's refusal is one of the two things that do
    expect(await takeLine({ device, store, target, here: true, lockOut: true })).toMatchObject({ ok: false, code: "line_refused" });
  });

  test("the case the core can't refuse: a replaced signer that itself signed the head that replaced it. A device that remembers its line refuses it; first sight takes it", async () => {
    const id = "verify-own-line-replaced-signer-own-head";
    const heads = list(id, "heads");
    const other = list(id, "held");
    const device = readerOn(heads);
    // the true line of the same chain, which the device has seen before
    const truth = list("verify-own-line-whole", "held");
    expect(heads.map(encodeBase64url)).toEqual(HEADS.map(encodeBase64url));
    expect(device.checkLine(other).ok).toBe(true);
    const { served, target } = backend({ line: truth });
    const store = memoryStore();
    await takeLine({ device, store, target, here: true });
    const kept = await readFirstKept(store, ACCOUNT);
    served.line = other;
    expect(await takeLine({ device, store, target, here: true })).toMatchObject({ ok: false, code: "line_swapped" });
    expect(await readFirstKept(store, ACCOUNT)).toEqual(kept);
    // a device that has never seen its line has nothing to hold this one to: it takes what the core verifies
    expect((await takeLine({ device, store: memoryStore(), target, here: true })).ok).toBe(true);
  });

  /** A line the core passes, with a statement 0 of the test's making: for what no vector holds, a time far ahead. */
  function forged(first: Partial<FirstStatement>): LineReader {
    return {
      account: () => ACCOUNT,
      checkLine: (statements) => {
        const real = checkLine(LINE);
        const [bytes = new Uint8Array()] = statements;
        return real.ok ? { ...real, first: { bytes, id: new Uint8Array(32).fill(9), at: real.first.at + 1000, current: false, ...first } } : real;
      },
    };
  }

  test("a statement 0 timed far ahead is never remembered, even one a current signer signed, so the real line is never locked out", async () => {
    const { target } = backend({ line: LINE });
    const store = memoryStore();
    await takeLine({ device: reader, store, target, here: true });
    const kept = await readFirstKept(store, ACCOUNT);
    const ahead = forged({ current: true, at: clock.now + 120_001 });
    expect(await takeLine({ device: ahead, store, target, here: true })).toMatchObject({ ok: false, code: "not_yet_valid" });
    expect(await readFirstKept(store, ACCOUNT)).toEqual(kept);
    // a device that remembers nothing doesn't take it either
    const fresh = memoryStore();
    expect(await takeLine({ device: ahead, store: fresh, target, here: true })).toMatchObject({ ok: false, code: "not_yet_valid" });
    expect(await readFirstKept(fresh, ACCOUNT)).toBeUndefined();
    // two minutes of skew is allowed
    expect((await takeLine({ device: forged({ current: true, at: clock.now + 120_000 }), store, target, here: true })).ok).toBe(true);
  });

  test("a device that remembers a line and is served none signs on nothing", async () => {
    const { served, target } = backend({ line: LINE });
    const store = memoryStore();
    await takeLine({ device: reader, store, target, here: true });
    served.line = [];
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "stale_line" });
    // a device that remembers none takes an account with no line as one: its heads are made as they always were
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: true })).toEqual({
      ok: true,
      line: { statements: [], here: true },
      card: undefined,
    });
  });

  test.each(["{not json", JSON.stringify({ id: 5 }), "null"])(
    "a note that doesn't read (%s) is no note: the line is a first sight, and the note is written again",
    async (note) => {
      const { target } = backend({ line: LINE });
      const store = memoryStore();
      await store.set(`sylo.line.${encodeBase64url(ACCOUNT)}`, note);
      expect((await takeLine({ device: reader, store, target, here: true })).ok).toBe(true);
      expect((await readFirstKept(store, ACCOUNT))?.id).toEqual(read(LINE[0] ?? new Uint8Array()).id);
    },
  );

  /** A store that can't say what it keeps of the line just now: a keychain that is locked, say. */
  function lockedStore() {
    const store = memoryStore();
    const get = store.get.bind(store);
    store.get = async (key) => {
      if (key.startsWith("sylo.line.")) {
        throw new Error("the store didn't answer");
      }
      return get(key);
    };
    return store;
  }

  test("a store that throws on the read is not a first sight: nothing is taken on a guess, but for a lock-out", async () => {
    const { target } = backend({ line: LINE });
    const store = lockedStore();
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "unavailable" });
    // a lock-out isn't held to what the device remembers, so it goes on
    expect((await takeLine({ device: reader, store, target, here: true, lockOut: true })).ok).toBe(true);
  });

  test("so the look at start signs no first statement while the store can't be read, even where the identity key would ask nobody", async () => {
    // the backend serves no line, and what this device remembers can't be read: it may well remember one
    const p = phone({ signer: "identity" });
    const b = backend();
    // and it waits the look's usual few minutes, not an hour: nothing was refused
    expect(await publishRecord({ ...publishing(p, b), store: lockedStore() })).toEqual({ state: "waiting", why: "unavailable" });
    expect(p.calls).toEqual([]);
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test("the statement 0 it remembers is taken whatever its time says: a clock set back never locks a device out of its own line", async () => {
    const { target } = backend({ line: LINE });
    const store = memoryStore();
    await takeLine({ device: reader, store, target, here: true });
    clock.now = 1000;
    expect((await takeLine({ device: reader, store, target, here: true })).ok).toBe(true);
    // a device that doesn't remember it holds it to its clock
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: true })).toMatchObject({ ok: false, code: "not_yet_valid" });
  });

  test("a line that isn't taken comes with what an act other than a lock-out is given in its place", async () => {
    const { served, target } = backend({ line: LINE });
    served.fails.set("GET /v1/people", { status: 503, body: {}, retryAfter: 30 });
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: false })).toEqual({
      ok: false,
      code: "network",
      retryAfter: 30,
      plain: { statements: [], here: false, untaken: "network" },
    });
  });

  test("a line that wasn't read is the backend's code, or network", async () => {
    const { served, target } = backend({ line: LINE });
    served.fails.set("GET /v1/people", { status: 404, body: { error: "person_unknown" } });
    expect(await takeLine({ device: reader, store: memoryStore(), target, here: true })).toMatchObject({ ok: false, code: "person_unknown" });
  });

  test("the rule for another statement 0: a current signer, later than the one remembered, and not ahead of the clock", () => {
    const id = new Uint8Array(32).fill(1);
    const other = { bytes: new Uint8Array(), id: new Uint8Array(32).fill(2), at: 100, current: true };
    const now = 1000;
    expect(refusalOf(undefined, other, now)).toBeUndefined();
    expect(refusalOf({ id: other.id, at: 500 }, other, now)).toBeUndefined();
    expect(refusalOf({ id, at: 99 }, other, now)).toBeUndefined();
    expect(refusalOf({ id, at: 100 }, other, now)).toBe("line_swapped");
    expect(refusalOf({ id, at: 101 }, other, now)).toBe("line_swapped");
    // later, and signed by a key the chain doesn't trust now
    expect(refusalOf({ id, at: 99 }, { ...other, current: false }, now)).toBe("line_swapped");
    // the first statement 0 a device sees may be an old signer's: every line begins with one
    expect(refusalOf(undefined, { ...other, current: false }, now)).toBeUndefined();
    expect(refusalOf({ id, at: 99 }, { ...other, at: now + 120_001 }, now)).toBe("not_yet_valid");
    expect(refusalOf(undefined, { ...other, at: now + 120_001 }, now)).toBe("not_yet_valid");
  });
});

describe("taking a served line for a lock-out", () => {
  /** A device that remembers the vectors' true line. */
  async function remembering() {
    const b = backend({ line: LINE });
    const store = memoryStore();
    await takeLine({ device: reader, store, target: b.target, here: true });
    return { ...b, store };
  }

  test("a line that isn't the remembered one, which the core verifies, is signed on all the same, and remembered instead", async () => {
    // the vectors' residual: a line the core bears out, signed by a signer the chain has since replaced
    const other = list("verify-own-line-replaced-signer-own-head", "held");
    const { served, target, store } = await remembering();
    served.line = other;
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "line_swapped" });
    const kept = await readFirstKept(store, ACCOUNT);
    const taken = await takeLine({ device: reader, store, target, here: true, lockOut: true });
    expect(taken).toMatchObject({ ok: true, line: { statements: other, here: true }, mismatch: "line_swapped" });
    // Taking it wrote nothing: a lock-out begun and given up leaves what the device remembers as it was, so a thief who taps the
    // button and dismisses the check resets nothing that guards approvals, removals and commits.
    expect(await readFirstKept(store, ACCOUNT)).toEqual(kept);
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "line_swapped" });
    // the lock-out remembers it itself, once it has signed
    await (taken.ok ? taken.remember?.() : undefined);
    expect((await readFirstKept(store, ACCOUNT))?.id).toEqual(read(other[0] ?? new Uint8Array()).id);
    expect((await takeLine({ device: reader, store, target, here: true })).ok).toBe(true);
  });

  test("a first sight at a lock-out writes nothing either until it has signed", async () => {
    const { target } = backend({ line: LINE });
    const store = memoryStore();
    const taken = await takeLine({ device: reader, store, target, here: true, lockOut: true });
    expect(taken).not.toHaveProperty("mismatch");
    expect(await readFirstKept(store, ACCOUNT)).toBeUndefined();
    await (taken.ok ? taken.remember?.() : undefined);
    expect(await readFirstKept(store, ACCOUNT)).toBeDefined();
  });

  test("a statement 0 timed past the clock no longer blocks it", async () => {
    const { served, target, store } = await remembering();
    served.line = [OVER];
    clock.now = read(OVER).at - 120_001;
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "not_yet_valid" });
    expect(await takeLine({ device: reader, store, target, here: true, lockOut: true })).toMatchObject({ ok: true, mismatch: "not_yet_valid" });
  });

  test("no line served where one is remembered: the rotation is made as on an account with no line", async () => {
    const { served, target, store } = await remembering();
    served.line = [];
    expect(await takeLine({ device: reader, store, target, here: true })).toMatchObject({ ok: false, code: "stale_line" });
    expect(await takeLine({ device: reader, store, target, here: true, lockOut: true })).toEqual({
      ok: true,
      line: { statements: [], here: true },
      card: undefined,
      mismatch: "stale_line",
    });
  });

  test("the remembered line itself says nothing of a mismatch, and there is nothing new to remember", async () => {
    const { target, store } = await remembering();
    const taken = await takeLine({ device: reader, store, target, here: true, lockOut: true });
    expect(taken).not.toHaveProperty("mismatch");
    expect(taken).not.toHaveProperty("remember");
  });

  test.each([
    ["a line the core refuses", () => ({ line: [LINE[0], LINE[2]] as Uint8Array[] }), "line_broken"],
    ["a line that lags the chain", () => ({ line: LINE.slice(0, 4) }), "line_mismatch"],
  ])("%s still stops it", async (_name, serve, code) => {
    const { served, target, store } = await remembering();
    served.line = serve().line;
    expect(await takeLine({ device: reader, store, target, here: true, lockOut: true })).toMatchObject({ ok: false, code });
  });

  test("and so does a line that couldn't be read", async () => {
    const { served, target, store } = await remembering();
    served.fails.set("GET /v1/people", { status: 503, body: {} });
    expect(await takeLine({ device: reader, store, target, here: true, lockOut: true })).toMatchObject({ ok: false, code: "network" });
  });
});

describe("when the first statement may be published", () => {
  const [a, b] = [Uint8Array.of(1), Uint8Array.of(2)];
  test("only once every full device registered a core that knows peers", () => {
    expect(
      everyCoreKnowsPeers(
        [a, b],
        [
          { device: a, core: 3 },
          { device: b, core: 4 },
        ],
      ),
    ).toBe(true);
    expect(
      everyCoreKnowsPeers(
        [a, b],
        [
          { device: a, core: 3 },
          { device: b, core: 2 },
        ],
      ),
    ).toBe(false);
    // a device that said no version, or never registered, is one that doesn't know it
    expect(everyCoreKnowsPeers([a, b], [{ device: a, core: 3 }, { device: b }])).toBe(false);
    expect(everyCoreKnowsPeers([a, b], [{ device: a, core: 3 }])).toBe(false);
    // a device that left the chain, or a web device, holds nobody back
    expect(
      everyCoreKnowsPeers(
        [a],
        [
          { device: a, core: 3 },
          { device: b, core: 1 },
        ],
      ),
    ).toBe(true);
  });
});

/** A phone as publishing needs it, its core's own calls stood in for: it signs what it is asked, and says what it was asked. */
function phone(
  options: {
    epoch?: boolean;
    signer?: "biometric" | "identity" | "none";
    signs?: string;
    cores?: readonly (number | undefined)[] | "network";
    rotation?: boolean | "unread" | "later";
  } = {},
) {
  const calls: string[] = [];
  const state = { hasEpoch: options.epoch !== false, posts: [] as Uint8Array[], signs: options.signs, asked: 0 };
  const own = Uint8Array.of(1);
  const device: RecordDevice = {
    ...reader,
    listsEpoch: () => state.hasEpoch,
    rotationPending: async () => {
      if (options.rotation === "unread") {
        throw new Error("the kept key doesn't read");
      }
      state.asked += 1;
      // `later`: none when the look began, one by the time the statement is signed
      return options.rotation === "later" ? state.asked > 1 : options.rotation === true;
    },
    headAddingEpoch: (scope) => {
      calls.push(`head:${scope}`);
      return {
        head: Uint8Array.of(7),
        keep: async () => {
          state.hasEpoch = true;
        },
      };
    },
    adoptChain: async () => true,
    fullDevices: () => [own, Uint8Array.of(2)],
    lineSigner: () => options.signer ?? "biometric",
    firstStatement: async (input, prompt) => {
      calls.push(`first:${prompt}${input.replaces === undefined ? "" : ":replaces"}`);
      // a real first statement that states this chain's last head stands in for the one the phone's core would sign
      return state.signs === undefined ? { ok: true, statement: OVER } : { ok: false, code: state.signs };
    },
    peerCard: () => ({ ok: true, card: CARD, epoch: 2 }),
    cardEpoch: (card) => (card === CARD || encodeBase64url(card) === encodeBase64url(CARD) ? 2 : undefined),
    readStatement: (statement) => {
      const decoded = core.decodeObject("peer-line", statement);
      return decoded.ok ? { id: decoded.id, at: Number(decoded.object.at) } : undefined;
    },
    requestProof: () => Uint8Array.of(9),
  };
  const cores = options.cores ?? [3, 3];
  const routes: PublishInput["routes"] = {
    chain: async () => HEADS,
    postHead: async (head) => {
      state.posts.push(head);
      return "stored";
    },
    registrations: async () =>
      cores === "network" ? undefined : [own, Uint8Array.of(2)].map((id, at) => ({ device: id, ...(cores[at] === undefined ? {} : { core: cores[at] }) })),
  };
  return { device, routes, calls, state };
}

function publishing(p: ReturnType<typeof phone>, b: ReturnType<typeof backend>, store = memoryStore()): PublishInput {
  return { device: p.device, store, target: b.target, routes: p.routes, prompt: "Confirm" };
}

describe("the look at start", () => {
  test("an account with nothing: the peers epoch, then the first statement, then the card, each once", async () => {
    const p = phone({ epoch: false });
    const b = backend();
    const store = memoryStore();
    expect(await publishRecord(publishing(p, b, store))).toEqual({ state: "published" });
    expect(p.calls).toEqual(["head:peers", "first:Confirm"]);
    expect(p.state.posts).toEqual([Uint8Array.of(7)]);
    expect(b.served.asked.filter((each) => each.startsWith("PUT"))).toEqual(["PUT /v1/people/line", "PUT /v1/people/card"]);
    expect(b.served.bodies).toEqual([
      { path: "/v1/people/line", body: { statement: encodeBase64url(OVER) } },
      { path: "/v1/people/card", body: { card: encodeBase64url(CARD) } },
    ]);
    // the statement it made is the one it remembers
    expect(await readFirstKept(store, ACCOUNT)).toBeDefined();
  });

  test("an account that has its line and its card asks for nothing and sends nothing", async () => {
    const p = phone();
    const b = backend({ line: LINE, card: CARD });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "published" });
    expect(p.calls).toEqual([]);
    expect(b.served.asked.every((each) => each.startsWith("GET"))).toBe(true);
  });

  test("a line with no card, or a card of an older epoch, gets the card and nothing else", async () => {
    const p = phone();
    const b = backend({ line: LINE });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "published" });
    expect(b.served.asked.filter((each) => each.startsWith("PUT"))).toEqual(["PUT /v1/people/card"]);
    // a served card this device's chain doesn't bear out counts as none
    const stale = backend({ line: LINE, card: Uint8Array.of(1, 2, 3) });
    expect(await publishRecord(publishing(phone(), stale))).toEqual({ state: "published" });
    expect(stale.served.asked.filter((each) => each.startsWith("PUT"))).toEqual(["PUT /v1/people/card"]);
  });

  test.each([
    [[3, 2], "cores"],
    [[3, undefined], "cores"],
    ["network" as const, "network"],
  ])("while a full device's core doesn't know peers (%j), no epoch is added and nothing is published", async (cores, why) => {
    const p = phone({ epoch: false, cores });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why });
    expect(p.calls).toEqual([]);
    expect(p.state.posts).toEqual([]);
    expect(b.served.asked).toEqual([]);
  });

  test("the first statement waits too, on an account that already lists a peers epoch", async () => {
    const p = phone({ cores: [3, 1] });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "cores" });
    expect(p.calls).toEqual([]);
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test("a check the person dismissed publishes nothing, and isn't asked again for a day", async () => {
    const p = phone({ signs: "cancelled" });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "cancelled", again: CANCELLED_WAIT_MS });
    expect(CANCELLED_WAIT_MS).toBe(86_400_000);
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test("a chain that trusts a signer this device doesn't hold publishes nothing here, and no card goes before a line", async () => {
    const p = phone({ signer: "none" });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "no_signer" });
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test("the person is asked once: a statement that didn't land is sent again as the same bytes, with no new check", async () => {
    const p = phone();
    const b = backend();
    b.served.fails.set("PUT /v1/people/line", { status: 503, body: {} });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "network" });
    b.served.fails.set("PUT /v1/people/line", { status: 429, body: { error: "rate_limited" }, retryAfter: 7200 });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "rate_limited", again: 7_200_000 });
    b.served.fails.set("PUT /v1/people/line", { status: 400, body: { error: "line_refused", detail: "not_yet_valid" } });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "not_yet_valid", again: REFUSED_WAIT_MS });
    b.served.fails.clear();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "published" });
    // four looks, one check
    expect(p.calls.filter((each) => each.startsWith("first:"))).toEqual(["first:Confirm"]);
    const sent = b.served.bodies.filter((each) => each.path === "/v1/people/line");
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((each) => JSON.stringify(each.body))).size).toBe(1);
  });

  test.each(["line_mismatch", "stale_line", "bad_signature"])(
    "a statement the backend refuses for good (%s) waits an hour, and only then is a new one signed",
    async (detail) => {
      const p = phone();
      const b = backend();
      b.served.fails.set("PUT /v1/people/line", { status: 400, body: { error: "line_refused", detail } });
      expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: detail, again: REFUSED_WAIT_MS });
      expect(REFUSED_WAIT_MS).toBe(3_600_000);
      expect(b.served.asked).not.toContain("PUT /v1/people/card");
      b.served.fails.clear();
      expect(await publishRecord(publishing(p, b))).toEqual({ state: "published" });
      expect(p.calls.filter((each) => each.startsWith("first:"))).toHaveLength(2);
    },
  );

  test("nobody is shown a check while the app is in the background; a statement already signed still goes", async () => {
    const p = phone();
    const b = backend();
    const input = { ...publishing(p, b), mayAsk: () => false };
    expect(await publishRecord(input)).toEqual({ state: "waiting", why: "background" });
    expect(p.calls).toEqual([]);
    // the identity key asks nobody, so it signs wherever the app is
    const quiet = phone({ signer: "identity" });
    expect(await publishRecord({ ...publishing(quiet, backend()), mayAsk: () => false })).toEqual({ state: "published" });
  });

  test("a read the backend rate-limits waits as long as it asks", async () => {
    const p = phone();
    const b = backend({ line: LINE });
    b.served.fails.set("GET /v1/people", { status: 429, body: { error: "rate_limited" }, retryAfter: 5400 });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "rate_limited", again: 5_400_000 });
  });

  test.each([true, "unread" as const])("while this device keeps a rotation it hasn't seen through (%s), nothing is read, added or signed", async (rotation) => {
    const p = phone({ epoch: false, rotation });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "rotation" });
    expect(p.calls).toEqual([]);
    expect(p.state.posts).toEqual([]);
    expect(b.served.asked).toEqual([]);
  });

  test("a rotation this device made between the look's start and the post: the first statement isn't sent in front of it", async () => {
    const p = phone({ rotation: "later" });
    const b = backend();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "rotation" });
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test.each(["failed", "invalidated"])("a check that %s waits an hour, not five minutes", async (signs) => {
    const p = phone({ signs });
    expect(await publishRecord(publishing(p, backend()))).toEqual({ state: "waiting", why: signs, again: REFUSED_WAIT_MS });
  });

  test("the backend's Retry-After is used as given, and kept on an answer that isn't a refusal", async () => {
    const p = phone();
    const b = backend();
    b.served.fails.set("PUT /v1/people/line", { status: 429, body: { error: "rate_limited" }, retryAfter: 90 });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "rate_limited", again: 90_000 });
    b.served.fails.set("PUT /v1/people/line", { status: 503, body: {}, retryAfter: 600 });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "network", again: 600_000 });
  });

  test.each([
    [
      { status: 429, body: { error: "rate_limited" } },
      { why: "rate_limited", again: REFUSED_WAIT_MS },
    ],
    [{ status: 400, body: { error: "card_refused", detail: "no_line" } }, { why: "no_line" }],
    [{ status: 400, body: { error: "card_refused", detail: "not_writable" } }, { why: "not_writable" }],
  ])("a card answered %j waits, and nothing else waits on it", async (fails, waits) => {
    const p = phone();
    const b = backend({ line: LINE });
    b.served.fails.set("PUT /v1/people/card", fails);
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", ...waits });
    b.served.fails.clear();
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "published" });
  });

  test.each([
    ["line_broken", [LINE[0], LINE[2]]],
    ["line_mismatch", LINE.slice(0, 2)],
  ])("a served line that doesn't pass (%s) is reported and left: nothing is signed, published or started over", async (why, line) => {
    const p = phone();
    const b = backend({ line: line as Uint8Array[] });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "broken", why });
    expect(p.calls).toEqual([]);
    expect(b.served.asked.some((each) => each.startsWith("PUT"))).toBe(false);
  });

  test("a swapped line is broken too: the device remembers another statement 0, signed later", async () => {
    const p = phone();
    const b = backend({ line: [OVER] });
    const store = memoryStore();
    await publishRecord(publishing(p, b, store));
    b.served.line = LINE;
    expect(await publishRecord(publishing(p, b, store))).toEqual({ state: "broken", why: "line_swapped" });
  });
});

describe("a backend whose chain isn't this device's", () => {
  test("is judged on nothing: no epoch, no statement, no card, and its line isn't called broken", async () => {
    const p = phone({ epoch: false });
    p.device.adoptChain = async () => false;
    const b = backend({ line: LINE.slice(0, 2) });
    expect(await publishRecord(publishing(p, b))).toEqual({ state: "waiting", why: "chain" });
    expect(p.calls).toEqual([]);
    expect(b.served.asked).toEqual([]);
  });
});
