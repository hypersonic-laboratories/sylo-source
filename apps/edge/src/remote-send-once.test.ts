// One send, one key (device-host change `host-send-once`; client protocol capability `remote_send_once`): the desk gives the computer one key for a request, whatever the
// number of asks, so the computer's keyed write is what keeps the words from going twice; an ask again (`again`) is a `send` under that same key or a `check` that
// never sends, a call that left and was never answered is `unconfirmed`, and a computer that cannot be asked is not given a key at all.
import { REMOTE_ASK_WAIT_MS, REMOTE_CALL_MS } from "@sylo/protocol/client/remote-budget";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteAttachments } from "./remote.ts";
import { CODE_FORK_OP, CODE_ONCE_OP, CODE_OPS, CODE_SESSION_ATTACH_OP } from "./remote-fake-host.ts";
import { FOLDER, HOST, type Rig, rig, SESSION, start } from "./test-remote.ts";

const WORDS = "also run the linter";
const sessions = [{ session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1 }];
const typed = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_session_type");
const sent = (r: Rig, again?: "send" | "check", requestId = "rq-once-1") =>
  r.ask({ type: "remote_send", requestId, hostId: HOST, session: SESSION, text: WORDS, ...(again === undefined ? {} : { again }) } as never);
const keyOf = async (requestId: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`remote-send:${requestId}`))), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** The computer answers a call of `op` with `answer` (a `refused` frame's code and detail), as the host does for a key it has no record of. */
function refusing(r: Rig, op: string, code: string, detail?: string, outcome: "refused" | "failed" = "refused"): void {
  const real = r.fake.receive.bind(r.fake);
  r.fake.receive = async (call) => {
    if (call.op !== op) {
      return real(call);
    }
    r.fake.calls.push({ op: call.op, args: call.args, origin: call.origin, work: call.work });
    return {
      result: { type: "host_result", callId: call.callId, outcome, code, ...(detail === undefined ? {} : { detail }) },
      reports: [],
    };
  };
}

describe("the key of a send", () => {
  it("is the request's digest, the same for every ask of it, and another request has another", async () => {
    const r = await rig({ sessions });
    expect(await sent(r)).toMatchObject({ outcome: "ok" });
    expect(await sent(r, "send")).toMatchObject({ outcome: "ok" });
    expect(await sent(r, undefined, "rq-once-2")).toMatchObject({ outcome: "ok" });
    const keys = typed(r).map((call) => call.args.key);
    expect(keys).toEqual([await keyOf("rq-once-1"), await keyOf("rq-once-1"), await keyOf("rq-once-2")]);
    expect(keys[0]).not.toBe(keys[2]);
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/u);
    // the words and the key are all it says: nothing of the request id itself
    expect(JSON.stringify(typed(r).map((call) => call.args))).not.toContain("rq-once");
  });

  it("goes to a run's words too", async () => {
    const r = await rig({});
    const run = await start(r);
    expect(await r.ask({ type: "remote_send", requestId: "rq-once-run", hostId: HOST, run, text: WORDS } as never)).toMatchObject({ outcome: "ok" });
    const call = r.fake.calls.filter((each) => each.op === "code_send").at(-1);
    expect(call?.args).toMatchObject({ run, text: WORDS, key: await keyOf("rq-once-run") });
    expect(call?.args).not.toHaveProperty("check");
  });

  it("is a check, with the same key and no other change, when the ask is a check", async () => {
    const r = await rig({ sessions });
    expect(await sent(r, "check")).toMatchObject({ outcome: "ok" });
    expect(typed(r).map((call) => call.args)).toEqual([
      { session: SESSION, folder: FOLDER, text: WORDS, key: await keyOf("rq-once-1"), check: true, person: true },
    ]);
  });

  it("is not given to a computer that does not list code_session_once, which is asked as it always was", async () => {
    const r = await rig({ sessions, ops: CODE_OPS });
    expect(await sent(r)).toMatchObject({ outcome: "ok" });
    expect(typed(r).map((call) => call.args)).toEqual([{ session: SESSION, folder: FOLDER, text: WORDS, person: true }]);
  });
});

describe("an ask again of a computer that cannot be asked", () => {
  it("is unconfirmed, with no call at all: whether the words went is for the person to see on the computer", async () => {
    const r = await rig({ sessions, ops: CODE_OPS });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const before = r.fake.calls.length;
    for (const again of ["send", "check"] as const) {
      expect(await sent(r, again), again).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
    }
    expect(r.fake.calls).toHaveLength(before);
    expect(typed(r)).toEqual([]);
  });
});

describe("an ask again of a computer that is not there", () => {
  it("is refused as offline, which says nothing of the words, so they keep their key: it is not the unconfirmed of a computer that cannot be asked", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    r.hosts.closed(HOST);
    for (const again of ["send", "check"] as const) {
      expect(await sent(r, again), again).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "offline" });
    }
    expect(typed(r)).toEqual([]);
  });
});

describe("the ask of a key", () => {
  /** A computer that keeps the answer of a call's id for ten minutes and gives it again without running the call, as the Mac's connection does. */
  function remembering(r: Rig): void {
    const real = r.fake.receive.bind(r.fake);
    const kept = new Map<string, Awaited<ReturnType<typeof real>>>();
    r.fake.receive = async (call) => {
      const same = kept.get(call.callId);
      if (same !== undefined) {
        return same;
      }
      const answer = await real(call);
      kept.set(call.callId, answer);
      return answer;
    };
  }

  it("is a call of its own each time, so a Retry after a check that found nothing is not given the check's answer: the words are written once", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    // the computer has no record of the key: a check says so, and the words are not written
    const real = r.fake.receive.bind(r.fake);
    let wrote = false;
    r.fake.receive = async (call) => {
      if (call.op === "code_session_type" && call.args.check === true) {
        r.fake.calls.push({ op: call.op, args: call.args, origin: call.origin, work: call.work });
        return { result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_found", detail: "not_sent" }, reports: [] };
      }
      if (call.op === "code_session_type") {
        wrote = true;
      }
      return real(call);
    };
    remembering(r);
    expect(await sent(r, "check")).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "not_sent" });
    expect(wrote).toBe(false);
    expect(await sent(r, "send")).toMatchObject({ outcome: "ok" });
    expect(wrote).toBe(true);
    expect(typed(r).filter((call) => call.args.check !== true)).toHaveLength(1);
  });

  it("does not give a try that could not tell its answer again to a Retry of it", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.fake.receive.bind(r.fake);
    let first = true;
    r.fake.receive = async (call) => {
      if (call.op === "code_session_type" && first) {
        first = false;
        return { result: { type: "host_result", callId: call.callId, outcome: "failed", code: "failed", detail: "unconfirmed" }, reports: [] };
      }
      return real(call);
    };
    remembering(r);
    expect(await sent(r)).toMatchObject({ outcome: "failed", detail: "unconfirmed" });
    expect(await sent(r, "send")).toMatchObject({ outcome: "ok" });
  });
});

describe("an ask again of words with a mode or a model", () => {
  const ended = { session: SESSION, folder: FOLDER, first: "x", state: "ended" as const, minutes: 90 };
  const withModel = (r: Rig, again?: "send" | "check") =>
    r.ask({
      type: "remote_send",
      requestId: "rq-once-1",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      model: "haiku",
      ...(again === undefined ? {} : { again }),
    } as never);
  const starts = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_run" || call.op === "code_session_fork" || call.op === "code_session_resume");

  for (const [name, session] of [
    ["a running session", { session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1 }],
    ["an ended session", ended],
  ] as const) {
    it(`is a check that never starts a run nor writes words, for ${name}, and the send after it makes the run once`, async () => {
      const r = await rig({ sessions: [session] });
      await r.ask({ type: "remote_list", requestId: "rq-list" });
      // a check answers only from a record: with no run kept for the request it cannot tell, and never says "not sent" (a start that went out may have made one)
      expect(await withModel(r, "check")).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
      expect(starts(r)).toEqual([]);
      expect(typed(r)).toEqual([]);
      expect(await withModel(r, "send")).toMatchObject({ outcome: "ok", runId: expect.any(String) });
      expect(starts(r)).toHaveLength(1);
      // once the run is made, a check is given it and still starts nothing
      expect(await withModel(r, "check")).toMatchObject({ outcome: "ok" });
      expect(starts(r)).toHaveLength(1);
    });
  }

  it("is a check that cannot tell for a running session with a mode too, which a send would refuse: the check is answered by the edge, before any look at the session", async () => {
    const r = await rig({ sessions });
    const before = r.fake.calls.length;
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-once-1",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      mode: "acceptEdits",
      again: "check",
    } as never);
    expect(answer).toMatchObject({ outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(r.fake.calls).toHaveLength(before);
  });

  it("is a check of an ended session's pictures, with no mode or model, that forks and attaches nothing", async () => {
    const r = await rig({
      sessions: [ended],
      ops: [...CODE_OPS, CODE_ONCE_OP, CODE_SESSION_ATTACH_OP, CODE_FORK_OP],
      attachments: { parts: async () => ({ ref: { kind: "image", mime: "image/png", name: "a.png" }, main: new Uint8Array([1, 2, 3]) }) },
    });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const before = r.fake.calls.length;
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-once-1",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      attachments: ["pic-1"],
      again: "check",
    } as never);
    expect(answer).toMatchObject({ outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(r.fake.calls.slice(before).filter((call) => call.op !== "code_sessions")).toEqual([]);
  });

  it("is unconfirmed, not a failure, when the start went out and its answer was lost: the Retry asks under the same start key and is given one run", async () => {
    const r = await rig({ sessions: [ended] });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.hosts.callOn.bind(r.hosts);
    const keys: unknown[] = [];
    let lost = true;
    vi.spyOn(r.hosts, "callOn").mockImplementation(async (hostId, work, call, options, first) => {
      if (call.op === "code_session_fork" || call.op === "code_session_resume" || call.op === "code_run") {
        keys.push(call.args.key);
        if (lost) {
          lost = false;
          options.sent?.();
          throw new Error("link broke");
        }
      }
      return real(hostId, work, call, options, first);
    });
    expect(await withModel(r)).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(await withModel(r, "send")).toMatchObject({ outcome: "ok", runId: expect.any(String) });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("is a check that never starts a run when the session has ended and no model is chosen, only a mode", async () => {
    const r = await rig({ sessions: [ended] });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-once-1",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      mode: "acceptEdits",
      again: "check",
    } as never);
    expect(answer).toMatchObject({ outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(starts(r)).toEqual([]);
  });
});

describe("a Retry that lands while a check of the same request is out", () => {
  it("waits for the check and then asks under the key itself, so one press delivers the words once", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.fake.receive.bind(r.fake);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    r.fake.receive = async (call) => {
      if (call.op === "code_session_type" && call.args.check === true) {
        r.fake.calls.push({ op: call.op, args: call.args, origin: call.origin, work: call.work });
        await held;
        return { result: { type: "host_result", callId: call.callId, outcome: "refused", code: "not_found", detail: "not_sent" }, reports: [] };
      }
      return real(call);
    };
    const checking = sent(r, "check");
    await vi.waitFor(() => expect(typed(r)).toHaveLength(1));
    const retry = sent(r, "send");
    release();
    expect(await checking).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "not_sent" });
    expect(await retry).toMatchObject({ outcome: "ok" });
    expect(typed(r).filter((call) => call.args.check !== true)).toHaveLength(1);
  });

  it("is joined to a send that is out, as it always was: one call, one answer", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const [first, second] = await Promise.all([sent(r), sent(r, "send")]);
    expect(first).toMatchObject({ outcome: "ok" });
    expect(second).toEqual(first);
    expect(typed(r)).toHaveLength(1);
  });
});

describe("an ask again of words whose files are no longer kept", () => {
  const withFiles = (r: Rig, again?: "send" | "check") =>
    r.ask({
      type: "remote_send",
      requestId: "rq-once-1",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      attachments: ["pic-gone-1"],
      ...(again === undefined ? {} : { again }),
    } as never);
  const rigGone = () => rig({ sessions, ops: [...CODE_OPS, CODE_ONCE_OP, CODE_SESSION_ATTACH_OP], attachments: { parts: async () => undefined } });

  it("is unconfirmed, not a refusal and not the words without their files: the first try may have written them", async () => {
    const r = await rigGone();
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(await withFiles(r, "send")).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(typed(r)).toEqual([]);
  });

  it("is a refusal still for a first try, which wrote nothing", async () => {
    const r = await rigGone();
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    expect(await withFiles(r)).toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("what the computer says of a key", () => {
  it("is said as it is: its own unconfirmed stays failed, unconfirmed", async () => {
    const r = await rig({ sessions });
    refusing(r, "code_session_type", "failed", "unconfirmed");
    expect(await sent(r)).toMatchObject({ outcome: "refused", code: "failed", detail: "unconfirmed" });
  });

  it("makes not_found, not_sent a refusal of its own (not_sent), so the client can tell a send that never was", async () => {
    const r = await rig({ sessions });
    refusing(r, "code_session_type", "not_found", "not_sent");
    expect(await sent(r, "check")).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "not_sent" });
  });

  // The real computer is past its commit point when it looks at the words' key, so it answers every refusal there as `failed`.
  it("makes a failed not_found, not_sent the same refusal: a send behind a start asks first and goes only on this", async () => {
    const r = await rig({ sessions });
    refusing(r, "code_session_type", "not_found", "not_sent", "failed");
    expect(await sent(r, "check")).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "not_sent" });
  });

  it("tells words the session holds for the person's approval as a refusal, whichever outcome the computer gave it", async () => {
    for (const detail of ["held", "held_inbound"]) {
      const r = await rig({ sessions });
      refusing(r, "code_session_type", "not_allowed", detail, "failed");
      expect(await sent(r)).toMatchObject({ outcome: "refused", code: "not_allowed", detail });
    }
  });

  it("leaves another not_found a not_found", async () => {
    const r = await rig({ sessions });
    refusing(r, "code_session_type", "not_found");
    expect(await sent(r, "check")).toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("a call that left and was never answered", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is unconfirmed, not a plain failure: the words may have gone, and only the computer's key can say", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) => (call.op === "code_session_type" ? new Promise<never>(() => {}) : real(call));
    const asked = sent(r);
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS + 100);
    expect(await asked).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
  });

  it("is unconfirmed too when the link breaks after the call went out, with no answer to read", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.hosts.callOn.bind(r.hosts);
    vi.spyOn(r.hosts, "callOn").mockImplementation(async (hostId, work, call, options, first) => {
      if (call.op !== "code_session_type") {
        return real(hostId, work, call, options, first);
      }
      options.sent?.();
      throw new Error("link broke");
    });
    expect(await sent(r)).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
  });

  it("is unconfirmed for a computer that was not given a key too: the call left, and no host's lost answer reads as words that did not go", async () => {
    const r = await rig({ sessions, ops: CODE_OPS });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.fake.receive.bind(r.fake);
    r.fake.receive = async (call) => (call.op === "code_session_type" ? new Promise<never>(() => {}) : real(call));
    const asked = sent(r);
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS + 100);
    expect(await asked).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
  });
});

describe("a check of words that carried pictures", () => {
  const held: RemoteAttachments & { readonly read: string[] } = {
    read: [],
    parts: async (id) => {
      held.read.push(id);
      return { ref: { kind: "image", mime: "image/webp", name: "shot.png" }, main: Uint8Array.from([1, 2, 3]) };
    },
  };

  it("hands nothing over and reads nothing of the store: it asks the key alone, naming the files as the send did", async () => {
    const r = await rig({ sessions, attachments: held });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const before = r.fake.calls.length;
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-once-pic",
      hostId: HOST,
      session: SESSION,
      text: WORDS,
      attachments: ["pic-1"],
      again: "check",
    } as never);
    expect(answer).toMatchObject({ outcome: "ok" });
    expect(held.read).toEqual([]);
    const calls = r.fake.calls.slice(before).filter((call) => call.op !== "code_sessions");
    expect(calls.map((call) => call.op)).toEqual(["code_session_type"]);
    expect(calls[0]?.args).toMatchObject({ key: await keyOf("rq-once-pic"), check: true, attached: "pic-1" });
  });

  it("to a run too", async () => {
    const r = await rig({ attachments: held });
    const run = await start(r);
    const before = r.fake.calls.length;
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-once-pic2",
      hostId: HOST,
      run,
      text: WORDS,
      attachments: ["pic-1"],
      again: "check",
    } as never);
    expect(answer).toMatchObject({ outcome: "ok" });
    expect(held.read).toEqual([]);
    expect(r.fake.calls.slice(before).map((call) => call.op)).toEqual(["code_send"]);
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ run, key: await keyOf("rq-once-pic2"), check: true, attached: "pic-1" });
  });
});

describe("a check behind a send that never settles", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("is answered busy within the ask wait, not held for as long as the send hangs", async () => {
    const r = await rig({ sessions });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const real = r.hosts.callOn.bind(r.hosts);
    // a send whose call neither answers nor ends by its budget (a stuck host link)
    vi.spyOn(r.hosts, "callOn").mockImplementation((hostId, work, call, options, first) =>
      call.op === "code_session_type" && call.args.check !== true ? new Promise<never>(() => {}) : real(hostId, work, call, options, first),
    );
    void sent(r);
    await vi.advanceTimersByTimeAsync(10);
    const checked = sent(r, "check");
    await vi.advanceTimersByTimeAsync(REMOTE_ASK_WAIT_MS + 10);
    expect(await checked).toEqual({ type: "remote_result", requestId: "rq-once-1", outcome: "refused", code: "busy" });
  });

  it("logs one content-free line a send, with the key's first 8 hex digits", async () => {
    const logged: [string, Record<string, unknown>][] = [];
    const r = await rig({ sessions, logged: logged as never });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    await sent(r);
    const line = logged.find(([event]) => event === "remote.send");
    expect(line?.[1]).toMatchObject({ key: (await keyOf("rq-once-1")).slice(0, 8), ask: "first", outcome: "ok" });
    expect(JSON.stringify(line)).not.toContain(WORDS);
  });
});
