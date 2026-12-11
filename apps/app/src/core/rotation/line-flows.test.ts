// "Remove and lock out" and putting recovery words on record, on an account that has a line (crypto objects spec, rules 340 and 357;
// backend API spec, rules 22 and 209), with a device and a backend that stand in, as lock-out.test.ts and commit.test.ts have them. What
// is checked is the order and the company a head keeps: the served line is taken after the chain and before anything is signed; the
// rotation head goes with its wrap, its handoff and the new card in one request, and the committing head with its wrap and its `set`
// statement; a stop between the signature and the post loses nothing and sends the same bytes again; and no head is ever sent alone.
import { describe, expect, test } from "vitest";
import type { DevicesRoutes, PushAnswer } from "../devices/backend.ts";
import type { DevicesDevice } from "../devices/device.ts";
import { type OnLine, type TakenLine, untakenLine } from "../people/own-line.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type HeadCompany, type HeadPosted, type RotationRoutes, rotationRoutes } from "./backend.ts";
import { type CommittingDevice, commitWords } from "./commit.ts";
import type { PendingRotation, RotatingDevice, RotationPlan } from "./device.ts";
import { type LockOutInput, lockOut, resumeLockOut } from "./lock-out.ts";

const GENESIS = Uint8Array.of(1);
const ROTATION = Uint8Array.of(9, 9);
const AGAIN = Uint8Array.of(8, 8);
const WRAP = Uint8Array.of(7);
const HANDOFF = Uint8Array.of(0x52);
const CARD = Uint8Array.of(0x53);
const STATEMENT = Uint8Array.of(0x51);
const LINE: OnLine = { statements: [Uint8Array.of(0x50)], here: true };
const TAKEN: TakenLine = { ok: true, line: LINE, card: undefined };

interface Posted {
  readonly head: Uint8Array;
  readonly wrap: Uint8Array | undefined;
  readonly company: HeadCompany | undefined;
}

/** A backend whose chain is `served`, answering each post with the next of `says` (stored when they run out). */
function backend(says: (HeadPosted | { readonly lost: true })[] = [], card: string | null = "stored") {
  const served: Uint8Array[] = [GENESIS];
  const posted: Posted[] = [];
  const log: string[] = [];
  const rotation: RotationRoutes = {
    postHead: async (head, wrap, company) => {
      log.push("post");
      posted.push({ head, wrap, company });
      const answer = says.shift() ?? "stored";
      if (typeof answer === "object" && "lost" in answer) {
        // stored, and the answer lost
        served.push(head);
        return "network";
      }
      if (answer === "stored") {
        served.push(head);
        // rule 22: the answer says what became of a card that came with the head
        company?.cardAnswered?.(card ?? undefined);
      }
      return answer;
    },
    wrap: async () => WRAP,
  };
  return { served, posted, log, rotation, says };
}

/** A phone whose rotation is made with what the plan's line asks: a handoff and a card on a line, neither without. */
function lockingOut(b: ReturnType<typeof backend>, line: (() => Promise<TakenLine>) | undefined, begins?: string) {
  const mismatches: string[] = [];
  const modes: (boolean | undefined)[] = [];
  const state = { adopted: [GENESIS] as Uint8Array[], pending: undefined as PendingRotation | undefined, plans: [] as RotationPlan[], lines: 0, owed: 0 };
  const turning: RotatingDevice = {
    signers: () => ({ committed: true, biometric: true, homeElsewhere: false, wrapNamed: true }),
    begin: async (plan) => {
      b.log.push("begin");
      state.plans.push(plan);
      if (begins !== undefined) {
        // the check dismissed, or words that aren't the account's: nothing signed, nothing kept
        return { ok: false, code: begins };
      }
      const onLine = plan.line !== undefined && plan.line.statements.length > 0;
      // a rotation made again, on top of a head that took the first one's place, is another head, one place on
      const head = state.plans.length === 1 ? ROTATION : AGAIN;
      state.pending = { head, wrap: WRAP, stage: "made", ...(onLine ? { handoff: HANDOFF, card: CARD } : {}) };
      return { ok: true, head, wrap: WRAP, words: undefined, ...(onLine ? { handoff: HANDOFF, card: CARD } : {}) };
    },
    pending: async () => state.pending,
    complete: async () => {
      b.log.push("complete");
      state.pending = undefined;
      return true;
    },
    abandon: async () => {
      b.log.push("abandon");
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
    headOf: (head: Uint8Array) => ({ seq: head[0] === 8 ? 2 : 1, id: head }),
    rotation: () => turning,
    lockedOut: () => false,
  } as unknown as DevicesDevice;
  const routes = {
    chain: async () => {
      b.log.push("chain");
      return { ok: true, value: [...b.served] };
    },
    pushHead: async (_account: Uint8Array, head: Uint8Array): Promise<{ ok: true; value: PushAnswer }> => {
      b.log.push("push");
      const pin = { seq: head[0] === 8 ? 2 : 1, id: head };
      return { ok: true, value: { sylo: pin, keyrelease: pin, syloHead: "taken", keyreleaseHead: "taken" } };
    },
  } as unknown as DevicesRoutes;
  const input: LockOutInput = {
    device,
    routes,
    rotation: b.rotation,
    store: memoryStore(),
    reopen: async () => device,
    now: () => 1000,
    cardOwed: () => {
      state.owed += 1;
    },
    ...(line === undefined
      ? {}
      : {
          line: async (forLockOut?: boolean) => {
            b.log.push("line");
            state.lines += 1;
            modes.push(forLockOut);
            return line();
          },
          lineMismatch: (code: string) => {
            mismatches.push(code);
          },
        }),
  };
  return { input, state, mismatches, modes };
}

const CHOICE = { way: "biometric", words: "typed words" } as const;

describe("a rotation of an account that has a line", () => {
  test("takes the line after the chain and before it signs, and posts the head with its wrap, its handoff and the new card in one request", async () => {
    const b = backend();
    const { input, state } = lockingOut(b, async () => TAKEN);
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.log.slice(0, 5)).toEqual(["chain", "line", "begin", "chain", "post"]);
    expect(state.plans[0]?.line).toBe(LINE);
    expect(b.posted).toMatchObject([{ head: ROTATION, wrap: WRAP, company: { line: HANDOFF, card: CARD } }]);
    // the card was stored with the head: nothing is owed
    expect(state.owed).toBe(0);
  });

  test.each(["rate_limited", "no_line", "not_writable", null])(
    "the head stored and its card answered %s: the rotation is done all the same, and the card is owed to the next look",
    async (card) => {
      const b = backend([], card);
      const { input, state } = lockingOut(b, async () => TAKEN);
      expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
      expect(state.owed).toBe(1);
    },
  );

  test.each(["network", "rate_limited", "line_broken", "line_refused"])(
    "a line that couldn't be read, or that the core refuses (%s), signs nothing and keeps nothing",
    async (code) => {
      const b = backend();
      const { input, state, modes } = lockingOut(b, async () => untakenLine(code));
      expect(await lockOut(input, CHOICE, "prompt")).toEqual({ ok: false, code });
      // the line was asked for as a lock-out asks: not held to what this device remembers
      expect(modes).toEqual([true]);
      expect(b.log).not.toContain("begin");
      expect(b.posted).toEqual([]);
      expect(state.pending).toBeUndefined();
      expect(state.lines).toBe(1);
    },
  );

  test("a line that doesn't state the chain is read again, in case a head landed between the two reads, then said as it is", async () => {
    const b = backend();
    const answers: TakenLine[] = [untakenLine("line_mismatch"), TAKEN];
    const { input, state } = lockingOut(b, async () => answers.shift() ?? TAKEN);
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true });
    expect(state.lines).toBe(2);
    const stuck = backend();
    const never = lockingOut(stuck, async () => untakenLine("line_mismatch"));
    expect(await lockOut(never.input, CHOICE, "prompt")).toEqual({ ok: false, code: "line_mismatch" });
    expect(never.state.lines).toBe(3);
    expect(stuck.posted).toEqual([]);
  });

  test.each(["line_swapped", "stale_line", "not_yet_valid"])(
    "a served line the core verifies that isn't the remembered one (%s) no longer blocks it: signed on, and the mismatch recorded",
    async (mismatch) => {
      const b = backend();
      const remembered: string[] = [];
      const remember = async (): Promise<void> => {
        remembered.push(b.log.join(","));
      };
      const { input, state, mismatches } = lockingOut(b, async () => ({ ...TAKEN, mismatch, remember }));
      expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
      // the served line is remembered once, after the rotation was signed and kept and before anything was posted
      expect(remembered).toEqual(["chain,line,begin"]);
      expect(state.plans[0]?.line).toBe(LINE);
      expect(b.posted).toMatchObject([{ head: ROTATION, company: { line: HANDOFF, card: CARD } }]);
      expect(mismatches).toEqual([mismatch]);
    },
  );

  test.each([
    ["the check dismissed", "cancelled", "cancelled"],
    ["words that aren't the account's", "key_mismatch", "words_mismatch"],
    ["a key that stopped opening", "invalidated", "invalidated"],
  ])("%s: nothing was signed, so what the device remembers of its line is untouched and no mismatch is reported", async (_name, begins, code) => {
    const b = backend();
    let remembered = 0;
    const taken: TakenLine = {
      ...TAKEN,
      mismatch: "line_swapped",
      remember: async () => {
        remembered += 1;
      },
    };
    const { input, mismatches } = lockingOut(b, async () => taken, begins);
    expect(await lockOut(input, CHOICE, "prompt")).toEqual({ ok: false, code });
    expect(remembered).toBe(0);
    expect(mismatches).toEqual([]);
    expect(b.posted).toEqual([]);
  });

  test("the store failing to remember the served line stops nothing: the rotation is done, its head posted with its handoff, and the mismatch reported", async () => {
    const b = backend();
    const taken: TakenLine = {
      ...TAKEN,
      mismatch: "line_swapped",
      remember: async () => {
        throw new Error("the store didn't take it");
      },
    };
    const { input, mismatches } = lockingOut(b, async () => taken);
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.posted).toMatchObject([{ head: ROTATION, wrap: WRAP, company: { line: HANDOFF, card: CARD } }]);
    expect(mismatches).toEqual(["line_swapped"]);
  });

  test("no line served where one is remembered: the rotation is made with no handoff, and an honest backend that holds a line says line_missing", async () => {
    const b = backend([{ refused: "bundle_refused", detail: "line_missing" }]);
    const { input, state, mismatches } = lockingOut(b, async () => ({
      ok: true,
      line: { statements: [], here: true },
      card: undefined,
      mismatch: "stale_line",
    }));
    expect(await lockOut(input, CHOICE, "prompt")).toEqual({ ok: false, code: "line_missing", kept: true });
    expect(b.posted).toEqual([{ head: ROTATION, wrap: WRAP, company: undefined }]);
    expect(mismatches).toEqual(["stale_line"]);
    expect(state.pending).toBeDefined();
  });

  test("a post that didn't land keeps the new key, and the next try sends the same head, handoff and card with no new signature", async () => {
    const b = backend(["network"]);
    const { input, state } = lockingOut(b, async () => TAKEN);
    expect(await lockOut(input, CHOICE, "prompt")).toEqual({ ok: false, code: "network", kept: true });
    expect(state.pending).toBeDefined();
    expect(b.log).not.toContain("abandon");
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.log.filter((step) => step === "begin")).toHaveLength(1);
    expect(b.posted).toHaveLength(2);
    expect(b.posted[1]).toMatchObject({ head: ROTATION, wrap: WRAP, company: { line: HANDOFF, card: CARD } });
    expect(b.posted[0]).toMatchObject({ head: ROTATION, wrap: WRAP, company: { line: HANDOFF, card: CARD } });
    // the line is not read again for a rotation already signed: its handoff is the one kept with it
    expect(state.lines).toBe(1);
  });

  test("a stop right after the signature: the kept rotation is taken up with its handoff, never the head alone", async () => {
    const b = backend();
    const { input, state } = lockingOut(b, async () => TAKEN);
    // made and kept, and the app stopped before anything was sent
    state.pending = { head: ROTATION, wrap: WRAP, stage: "made", handoff: HANDOFF, card: CARD };
    expect(await resumeLockOut(input)).toMatchObject({ ok: true, state: "done" });
    expect(b.posted).toMatchObject([{ head: ROTATION, wrap: WRAP, company: { line: HANDOFF, card: CARD } }]);
    expect(b.log).not.toContain("begin");
  });

  test("a post stored whose answer was lost is found in the chain, and the rotation finishes", async () => {
    const b = backend([{ lost: true }]);
    const { input } = lockingOut(b, async () => TAKEN);
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.posted).toHaveLength(1);
  });

  test.each(["stale_line", "line_broken", "line_mismatch", "line_missing"])(
    "the backend's %s for the handoff is said as it is, and the new key is kept: only the chain says a rotation can't land",
    async (detail) => {
      const b = backend([{ refused: "bundle_refused", detail }]);
      const { input, state } = lockingOut(b, async () => TAKEN);
      expect(await lockOut(input, CHOICE, "prompt")).toEqual({ ok: false, code: detail, kept: true });
      expect(state.pending).toBeDefined();
      expect(b.log).not.toContain("abandon");
      expect(b.log).not.toContain("complete");
    },
  );

  test("a conflict drops the handoff with the head it named, and both are signed again on the new chain and line", async () => {
    const b = backend(["conflict"]);
    const { input, state } = lockingOut(b, async () => TAKEN);
    // another device's plain head took the rotation head's place
    const other = Uint8Array.of(6, 6);
    const post = b.rotation.postHead;
    let first = true;
    b.rotation.postHead = async (head, wrap, company) => {
      if (first) {
        first = false;
        b.served.push(other);
      }
      return post(head, wrap, company);
    };
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.log.filter((step) => step === "abandon")).toHaveLength(1);
    expect(b.log.filter((step) => step === "begin")).toHaveLength(2);
    expect(state.lines).toBe(2);
    expect(b.posted.map((each) => each.head)).toEqual([ROTATION, AGAIN]);
    expect(b.posted.every((each) => each.company?.line !== undefined)).toBe(true);
  });
});

describe("a rotation where the build reads no line", () => {
  test("is made and posted exactly as before: no line taken, no handoff, no card, the request as it always was", async () => {
    const b = backend();
    const { input, state } = lockingOut(b, undefined);
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(state.plans[0]).not.toHaveProperty("line");
    expect(b.posted).toEqual([{ head: ROTATION, wrap: WRAP, company: undefined }]);
  });

  test("and an account with no line the same, whoever reads it", async () => {
    const b = backend();
    const { input } = lockingOut(b, async () => ({ ok: true, line: { statements: [], here: true }, card: undefined }));
    expect(await lockOut(input, CHOICE, "prompt")).toMatchObject({ ok: true, state: "done" });
    expect(b.posted).toEqual([{ head: ROTATION, wrap: WRAP, company: undefined }]);
  });
});

describe("putting recovery words on record", () => {
  const Head = Uint8Array.of(4, 4);

  /** A phone that signs the committing head with the line it is given: with its `set` statement on a line, alone without. */
  function committing(b: ReturnType<typeof backend>, signs: ({ readonly code: string } | "ok")[] = []) {
    const state = { lines: [] as (OnLine | undefined)[], kept: 0 };
    const device: CommittingDevice = {
      commitsRecovery: () => false,
      adoptChain: async () => true,
      signRecoveryCommit: async (_input, _prompt, line) => {
        b.log.push("sign");
        state.lines.push(line);
        const next = signs.shift() ?? "ok";
        if (next !== "ok") {
          return { ok: false, code: next.code };
        }
        const onLine = line !== undefined && line.statements.length > 0;
        return {
          ok: true,
          head: Head,
          ...(onLine ? { line: STATEMENT } : {}),
          keep: async () => {
            state.kept += 1;
          },
        };
      },
    };
    const chain = async (): Promise<readonly Uint8Array[]> => {
      b.log.push("chain");
      return [...b.served];
    };
    return { state, input: { device, routes: b.rotation, chain, words: "the words", wrap: WRAP, prompt: "prompt" } };
  }
  const reading =
    (b: ReturnType<typeof backend>, answers: TakenLine[] = []) =>
    async (): Promise<TakenLine> => {
      b.log.push("line");
      return answers.shift() ?? TAKEN;
    };

  test("on a line: the line is taken after the chain, and the head goes with its wrap and its statement in one request", async () => {
    const b = backend();
    const c = committing(b);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: true });
    expect(b.log).toEqual(["chain", "line", "sign", "post"]);
    expect(c.state.lines).toEqual([LINE]);
    expect(b.posted).toEqual([{ head: Head, wrap: WRAP, company: { line: STATEMENT } }]);
    expect(c.state.kept).toBe(1);
  });

  test.each(["network", "stale_line", "line_broken", "line_swapped"])("a line that wasn't taken (%s) signs nothing", async (code) => {
    const b = backend();
    const c = committing(b);
    expect(await commitWords({ ...c.input, line: reading(b, [untakenLine(code)]) })).toEqual({ ok: false, code });
    expect(b.log).not.toContain("sign");
    expect(b.posted).toEqual([]);
  });

  test("the check dismissed at the statement posts nothing, and trying again completes", async () => {
    const b = backend();
    const c = committing(b, [{ code: "cancelled" }]);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: false, code: "cancelled" });
    expect(b.posted).toEqual([]);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: true });
    expect(b.posted).toEqual([{ head: Head, wrap: WRAP, company: { line: STATEMENT } }]);
  });

  test("a post that didn't land keeps nothing: the head was never stored without its statement, and the next try signs and sends both again", async () => {
    const b = backend(["network"]);
    const c = committing(b);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: false, code: "network" });
    expect(c.state.kept).toBe(0);
    expect(b.served).toEqual([GENESIS]);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: true });
    expect(b.posted.every((each) => each.company?.line !== undefined)).toBe(true);
    expect(c.state.kept).toBe(1);
  });

  test.each(["line_missing", "stale_line", "line_broken", "line_mismatch"])("the backend's %s is said as it is, and nothing is kept", async (detail) => {
    const b = backend([{ refused: "bundle_refused", detail }]);
    const c = committing(b);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: false, code: detail });
    expect(c.state.kept).toBe(0);
  });

  test("another head first: the chain and the line are both read again, and both are signed again", async () => {
    const b = backend(["conflict"]);
    const c = committing(b);
    expect(await commitWords({ ...c.input, line: reading(b) })).toEqual({ ok: true });
    expect(b.log).toEqual(["chain", "line", "sign", "post", "chain", "chain", "line", "sign", "post"]);
  });

  test("where the build reads no line, the head is signed and posted exactly as before", async () => {
    const b = backend();
    const c = committing(b);
    expect(await commitWords(c.input)).toEqual({ ok: true });
    expect(c.state.lines).toEqual([undefined]);
    expect(b.posted).toEqual([{ head: Head, wrap: WRAP, company: undefined }]);
    expect(b.log).toEqual(["chain", "sign", "post"]);
  });
});

describe("the rotation's route", () => {
  /** The backend's answer to a head, as rule 22 gives it. */
  const routes = (answer: unknown) => {
    const bodies: unknown[] = [];
    return {
      bodies,
      routes: rotationRoutes({
        origin: "https://api.example.com",
        backendToken: async () => "token",
        fetch: async (_url, init) => {
          bodies.push(JSON.parse(String(init.body)));
          return Response.json(answer);
        },
      }),
    };
  };

  test.each([
    ["stored", "stored"],
    ["rate_limited", "rate_limited"],
    [undefined, undefined],
  ])("reads what the answer says of the card (%s): the head is stored either way", async (card, told) => {
    const answered: (string | undefined)[] = [];
    const r = routes({ seq: 1, id: "A".repeat(43), ...(card === undefined ? {} : { card }) });
    const posted = await r.routes.postHead(ROTATION, WRAP, { line: HANDOFF, card: CARD, cardAnswered: (answer) => answered.push(answer) });
    expect(posted).toBe("stored");
    expect(answered).toEqual([told]);
    expect(Object.keys(r.bodies[0] as object).sort()).toEqual(["card", "head", "line", "wrap"]);
  });

  test("with no card sent nothing is told, and the request is the one it always was", async () => {
    const answered: (string | undefined)[] = [];
    const r = routes({ seq: 1, id: "A".repeat(43) });
    expect(await r.routes.postHead(ROTATION, WRAP)).toBe("stored");
    expect(await r.routes.postHead(ROTATION, undefined, { cardAnswered: (answer) => answered.push(answer) })).toBe("stored");
    expect(answered).toEqual([]);
    expect(r.bodies.map((body) => Object.keys(body as object).sort())).toEqual([["head", "wrap"], ["head"]]);
  });
});
