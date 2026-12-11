// How long a call for the person waits (client protocol rule 844, `remote-budget.ts`): its turn in the computer's line for `REMOTE_LINE_WAIT_MS` and then
// `busy`; once it has gone out `REMOTE_CALL_MS` from that moment, not from when it queued, and then `budget`. Neither is silence.
import { REMOTE_CALL_MS, REMOTE_LINE_WAIT_MS } from "@sylo/protocol/client/remote-budget";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CODE_OPS } from "./remote-fake-host.ts";
import { HOST, rig, SESSION } from "./test-remote.ts";

const FOLDER = "~/Developer/app";
const sessions = [{ session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1, lines: ["a", "b"] }] as const;

type Rig = Awaited<ReturnType<typeof rig>>;
let asked = 0;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** The host takes `ms` to answer a call of `op` (it answers at once otherwise); `none` never answers it. */
function slow(r: Rig, op: string, ms: number | "none"): void {
  const real = r.fake.receive.bind(r.fake);
  r.fake.receive = async (call) => {
    if (call.op === op) {
      await (ms === "none" ? new Promise<never>(() => {}) : new Promise((resolve) => setTimeout(resolve, ms)));
    }
    return real(call);
  };
}

async function listed(): Promise<Rig> {
  const r = await rig({ ops: CODE_OPS, sessions: [...sessions] });
  await r.ask({ type: "remote_list", requestId: `rq-list-${asked++}` });
  return r;
}

const readOf = (r: Rig) => r.ask({ type: "remote_read", requestId: `rq-read-${asked++}`, hostId: HOST, session: SESSION });
const sendOf = (r: Rig) => r.ask({ type: "remote_send", requestId: `rq-send-${asked++}`, hostId: HOST, session: SESSION, text: "more" });

describe("a read behind a slow send", () => {
  it("is answered busy once it has waited its turn too long, and the send is not hurt", async () => {
    const r = await listed();
    slow(r, "code_session_type", REMOTE_LINE_WAIT_MS + 3000);
    const send = sendOf(r);
    await vi.advanceTimersByTimeAsync(10);
    const read = readOf(r);
    await vi.advanceTimersByTimeAsync(REMOTE_LINE_WAIT_MS);
    expect(await read).toMatchObject({ type: "remote_result", outcome: "refused", code: "busy" });
    await vi.advanceTimersByTimeAsync(4000);
    expect(await send).toMatchObject({ type: "remote_result", outcome: "ok" });
  });

  it("starts the computer's clock when the call goes out, not when it queued", async () => {
    const r = await listed();
    // the send holds the line for 6 s, then the read takes 20 s: 26 s after it queued, inside 25 s of when it went out
    slow(r, "code_session_type", 6000);
    slow(r, "code_session_read", REMOTE_CALL_MS - 5000);
    const send = sendOf(r);
    await vi.advanceTimersByTimeAsync(10);
    const read = readOf(r);
    await vi.advanceTimersByTimeAsync(6000 + REMOTE_CALL_MS - 5000 + 100);
    expect(await send).toMatchObject({ outcome: "ok" });
    expect(await read).toMatchObject({ type: "remote_lines", lines: ["a", "b"] });
  });
});

describe("a call the computer does not answer", () => {
  it("is cancelled and answered budget, 25 s after it went out", async () => {
    const r = await listed();
    slow(r, "code_session_read", "none");
    const read = readOf(r);
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS - 1);
    expect(r.frames.some((frame) => "requestId" in frame && frame.requestId.startsWith("rq-read-"))).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await read).toMatchObject({ type: "remote_result", outcome: "failed", code: "budget" });
  });
});

describe("a list the computer is too slow to answer", () => {
  const listOf = (r: Rig) => r.ask({ type: "remote_list", requestId: `rq-list-${asked++}` });

  it("is served from the last good list, and the computer is not named away", async () => {
    const r = await listed();
    await vi.advanceTimersByTimeAsync(10_000);
    r.now += 10_000;
    slow(r, "code_sessions", "none");
    const list = listOf(r);
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS + 100);
    const frame = await list;
    expect(frame).toMatchObject({ type: "remote_sessions", sessions: [{ session: SESSION }] });
    expect(frame).not.toHaveProperty("away");
  });

  it("is named away once the last good list is older than two minutes", async () => {
    const r = await listed();
    await vi.advanceTimersByTimeAsync(121_000);
    r.now += 121_000;
    slow(r, "code_sessions", "none");
    const list = listOf(r);
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS + 100);
    expect(await list).toMatchObject({ type: "remote_sessions", sessions: [], away: [{ hostId: HOST, why: "no_answer" }] });
  });
});
