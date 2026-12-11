// A computer that does not list `code_session_once` (an older Mac) cannot write words once for a key, so the edge can never call a send of its "not sent" once the
// frame has left: a Mac that restarts between taking the words and answering has written them and lost its per-call answer cache (memory only). The send is
// `unconfirmed` (failed, detail `unconfirmed`), never a plain failure a client could answer with a fresh key, and an ask again of it calls nothing and writes nothing.
import { describe, expect, it, vi } from "vitest";
import { CODE_OPS } from "./remote-fake-host.ts";
import { FOLDER, HOST, type Rig, rig, SESSION, start } from "./test-remote.ts";

const WORDS = "also run the linter";
const UNCONFIRMED = { type: "remote_result", requestId: "rq-old-1", outcome: "failed", code: "failed", detail: "unconfirmed" };
const sessions = [{ session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1 }];
const typed = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_session_type");
const sent = (r: Rig, again?: "send" | "check") =>
  r.ask({ type: "remote_send", requestId: "rq-old-1", hostId: HOST, session: SESSION, text: WORDS, ...(again === undefined ? {} : { again }) } as never);

/**
 * The next words call reaches the computer, which writes them, and then the Mac restarts before its answer comes back: the call left (`sent`), the computer's per-call
 * answer cache is gone, and the edge is told nothing.
 */
function restartsAfterWriting(r: Rig, ops: readonly string[]): void {
  const real = r.hosts.callOn.bind(r.hosts);
  let lost = true;
  vi.spyOn(r.hosts, "callOn").mockImplementation(async (hostId, work, call, options, first) => {
    if (lost && ops.includes(call.op)) {
      lost = false;
      await real(hostId, work, call, options, first);
      r.fake.restart();
      throw new Error("the Mac restarted");
    }
    return real(hostId, work, call, options, first);
  });
}

describe("words to a computer that cannot be asked again, lost to a restart after the call left", () => {
  it("are unconfirmed and written once, and a Retry under the same request asks nothing and writes nothing", async () => {
    const r = await rig({ sessions, ops: CODE_OPS, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    restartsAfterWriting(r, ["code_session_type"]);
    expect(await sent(r)).toEqual(UNCONFIRMED);
    expect(r.fake.writesTo(SESSION)).toBe(1);
    const calls = r.fake.calls.length;
    for (const again of ["send", "check"] as const) {
      expect(await sent(r, again), again).toEqual(UNCONFIRMED);
    }
    expect(r.fake.writesTo(SESSION)).toBe(1);
    expect(r.fake.calls).toHaveLength(calls);
    // the computer was never given a key, as it has no use for one
    expect(typed(r).every((call) => call.args.key === undefined)).toBe(true);
  });

  it("are unconfirmed for a run's words too", async () => {
    const r = await rig({ ops: CODE_OPS, remembers: true });
    const run = await start(r);
    restartsAfterWriting(r, ["code_send"]);
    expect(await r.ask({ type: "remote_send", requestId: "rq-old-1", hostId: HOST, run, text: WORDS } as never)).toEqual(UNCONFIRMED);
    expect(r.fake.calls.filter((call) => call.op === "code_send")).toHaveLength(1);
    expect(await r.ask({ type: "remote_send", requestId: "rq-old-1", hostId: HOST, run, text: WORDS, again: "send" } as never)).toEqual(UNCONFIRMED);
    expect(r.fake.calls.filter((call) => call.op === "code_send")).toHaveLength(1);
  });

  it("are not called unconfirmed by a computer's own refusal, which says nothing went", async () => {
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "ended" as const, minutes: 90 }], ops: CODE_OPS, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    const answer = await sent(r);
    expect(answer).not.toMatchObject({ detail: "unconfirmed" });
    expect(r.fake.writesTo(SESSION)).toBe(0);
  });
});

describe("words that never left", () => {
  it("are refused before any call when the computer is not there: nothing went, and it says so", async () => {
    const r = await rig({ sessions, ops: CODE_OPS, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    r.hosts.closed(HOST);
    expect(await sent(r)).toEqual({ type: "remote_result", requestId: "rq-old-1", outcome: "refused", code: "offline" });
    expect(r.fake.writesTo(SESSION)).toBe(0);
  });
});

describe("the same loss to a computer that does list code_session_once", () => {
  it("is unconfirmed as well, and the check under the key is what settles it", async () => {
    const r = await rig({ sessions, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list" });
    restartsAfterWriting(r, ["code_session_type"]);
    expect(await sent(r)).toEqual(UNCONFIRMED);
    expect(r.fake.writesTo(SESSION)).toBe(1);
  });
});
