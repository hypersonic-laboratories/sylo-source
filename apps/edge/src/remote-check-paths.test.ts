// Every path a `remote_send` takes, under every fault, with a check put at every moment (client protocol rules 80 and 81). One rule is held at the
// edge for all of them: a key has one ask at a time, so a check is asked only of a key whose send has ended, and an answer comes only on the connection the ask went on, else
// the ask ends as one that may have run. What is asserted of every row:
//   - the words or the run are made at most once, counting the Retry that follows a check answered "not sent" under a fresh request;
//   - no check is answered before its send has ended;
//   - a check that says the words went finds them (or a run) made;
//   - when a Mac restarts with words out, the send is answered within a second of the relink.
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMac } from "./remote-key-mac.ts";
import { FOLDER, HOST, rig, SESSION, start } from "./test-remote.ts";

type Path = "session" | "run" | "chosen_model" | "ended" | "slow_write";
type Fault = "none" | "restart_written" | "restart_unwritten" | "device_closed";
type Moment = "waits" | "out" | "closed" | "relinked" | "settled";

const PATHS: readonly Path[] = ["session", "run", "chosen_model", "ended", "slow_write"];
const FAULTS: readonly Fault[] = ["none", "restart_written", "restart_unwritten", "device_closed"];
const MOMENTS: readonly Moment[] = ["waits", "out", "closed", "relinked", "settled"];

const WORDS = "also run the linter";
const REQUEST = "rq-paths-1";
const RETRY = "rq-paths-2";
const STEP = 100;
const LIMIT = 150_000;

afterEach(() => {
  vi.useRealTimers();
});

const targetOps = (path: Path): string[] => {
  if (path === "ended") {
    return ["code_session_resume"];
  }
  if (path === "chosen_model") {
    return ["code_session_fork"];
  }
  return path === "run" ? ["code_send"] : ["code_session_type"];
};

const lostFate = (fault: Fault): "lost_written" | "lost_unwritten" | undefined => {
  if (fault === "restart_unwritten") {
    return "lost_unwritten";
  }
  return fault === "restart_written" ? "lost_written" : undefined;
};

function scenario(path: Path, fault: Fault, moment: Moment) {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one driver for the whole table, a step at a time on the fake clock
  return async (): Promise<void> => {
    vi.useFakeTimers();
    const state = path === "ended" ? ("ended" as const) : ("waiting" as const);
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state, minutes: state === "ended" ? 90 : 1 }], remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list-0" });
    const runId = path === "run" ? await start(r) : undefined;
    const runsBefore = r.fake.runs.size;
    const target = targetOps(path);
    const restarts = fault === "restart_written" || fault === "restart_unwritten";
    const lost = lostFate(fault);
    // a slow write that is only dropped on its connection stays a slow write: the Mac does not forget it
    const slow = path === "slow_write" && fault !== "restart_unwritten";
    const mac = keyMac(r, {
      target,
      fate: slow ? "slow" : (lost ?? "answer"),
      slowMs: 20_000,
      ...(moment === "waits" ? { hold: { op: "code_folders", ms: 3000 } } : {}),
    });
    const carryOn = path === "chosen_model" || path === "ended";
    const frame = (requestId: string, again?: "check") =>
      ({
        type: "remote_send",
        requestId,
        hostId: HOST,
        ...(runId === undefined ? { session: SESSION } : { run: runId }),
        text: WORDS,
        ...(path === "chosen_model" ? { model: "opus" } : {}),
        ...(again === undefined ? {} : { again }),
      }) as never;

    // each device is a socket of its own; the frames it was sent, in order, say who was answered when
    const open = () => ({ readyState: WebSocket.OPEN }) as WebSocket;
    const deviceA = open();
    const deviceB = open();
    let order = 0;
    const ask = (socket: WebSocket, asked: unknown) => {
      const out: { done: boolean; at: number; seq: number; frame?: unknown } = { done: false, at: 0, seq: 0 };
      const before = r.sent.length;
      void r.remote.handle(socket, asked as never).then(() => {
        out.done = true;
        out.at = Date.now();
        out.seq = ++order;
        out.frame = r.sent
          .slice(before)
          .find((each) => each.socket === socket && "requestId" in each.frame && each.frame.requestId === (asked as { requestId: string }).requestId)?.frame;
      });
      return out;
    };

    const t0 = Date.now();
    if (moment === "waits") {
      void r.remote.handle(deviceB, { type: "remote_folders", requestId: "rq-fold", hostId: HOST });
    }
    const sending = ask(deviceA, frame(REQUEST));
    let check: ReturnType<typeof ask> | undefined;
    let retry: ReturnType<typeof ask> | undefined;
    let askedAgain = false;
    let closedAt: number | undefined;
    let relinkAt: number | undefined;
    const arrivedAt = (): number | undefined => mac.state.arrivedAt;
    const due = (offset: number): boolean => {
      const at = arrivedAt();
      return at !== undefined && Date.now() >= at + offset;
    };

    for (let waited = 0; waited < LIMIT; waited += STEP) {
      await vi.advanceTimersByTimeAsync(STEP);
      if (fault === "device_closed" && due(300)) {
        (deviceA as unknown as { readyState: number }).readyState = WebSocket.CLOSED;
      }
      if (restarts && closedAt === undefined && due(1000)) {
        closedAt = Date.now();
        r.hosts.closed(HOST);
      }
      if (restarts && closedAt !== undefined && relinkAt === undefined && Date.now() >= closedAt + 4000) {
        relinkAt = Date.now();
        // a Mac that lost the call also lost its queue and what it kept by call id; one still writing is only a connection that came back
        if (lost !== undefined && !slow) {
          mac.restart();
        }
        r.hosts.connected(HOST, {
          state: "ready",
          ops: deviceHostOps.filter((op) => op !== "code_session_first" && op !== "code_peer_allow"),
          label: "Test Mac",
        });
      }
      const wanted =
        (moment === "waits" && Date.now() >= t0 + STEP) ||
        (moment === "out" && due(500)) ||
        (moment === "closed" && due(2000)) ||
        (moment === "relinked" && due(6000)) ||
        (moment === "settled" && sending.done && Date.now() >= sending.at + 1000);
      if (check === undefined && wanted) {
        check = ask(deviceB, frame(REQUEST, "check"));
      }
      // a keyed send ends at once when the link drops, so a check made while the Mac is away is told offline (it cannot look); the app asks again, and so does this, once the Mac is back
      if (check?.done && !askedAgain && (check.frame as { code?: string } | undefined)?.code === "offline" && relinkAt !== undefined) {
        askedAgain = true;
        check = ask(deviceB, frame(REQUEST, "check"));
        continue;
      }
      if (check?.done && retry === undefined && (check.frame as { code?: string } | undefined)?.code === "not_sent") {
        retry = ask(deviceB, frame(RETRY));
      }
      const awaitingRelink = (check?.frame as { code?: string } | undefined)?.code === "offline" && !askedAgain;
      if (
        !awaitingRelink &&
        sending.done &&
        check?.done &&
        (retry === undefined ? (check.frame as { code?: string } | undefined)?.code !== "not_sent" : retry.done)
      ) {
        break;
      }
    }
    await vi.advanceTimersByTimeAsync(2000);

    expect(sending.done, "the send was answered").toBe(true);
    expect(check?.done, "the check was answered").toBe(true);
    const made = r.fake.said.length + (r.fake.runs.size - runsBefore);
    // at most one write or run, however the answers were lost and whatever a Retry did
    expect(made).toBeLessThanOrEqual(1);
    // no check before its send ended
    expect(check?.seq ?? 0).toBeGreaterThan(sending.seq);
    // a check that says they went finds them made
    if ((check?.frame as { outcome?: string } | undefined)?.outcome === "ok") {
      expect(made).toBe(1);
    }
    // a check never answers for its turn in the line
    expect((check?.frame as { code?: string } | undefined)?.code).not.toBe("busy");
    // a check answers from a record: the words' key record says ok or not sent; a carry-on's kept run says ok, and with none kept it cannot tell
    const answered = check?.frame as { outcome?: string; code?: string; detail?: string } | undefined;
    if (carryOn) {
      expect(answered?.outcome === "ok" || answered?.detail === "unconfirmed" || answered?.code === "not_sent").toBe(true);
    } else {
      expect(answered?.outcome === "ok" || answered?.code === "not_sent", JSON.stringify(answered)).toBe(true);
    }
    // a carry-on start that was not answered is never told as not sent
    if (carryOn && (check?.frame as { code?: string } | undefined)?.code === "not_sent") {
      expect(made).toBe(0);
    }
    // words out as a Mac restarts: answered within a second of the relink
    if (restarts && !carryOn && relinkAt !== undefined) {
      expect(sending.at - relinkAt).toBeLessThanOrEqual(1100);
      expect(sending.frame).toMatchObject({ outcome: "failed", detail: "unconfirmed" });
    }
  };
}

describe("a check at every moment of every path under every fault", () => {
  for (const path of PATHS) {
    for (const fault of FAULTS) {
      for (const moment of MOMENTS) {
        it(`${path} / ${fault} / check ${moment}`, scenario(path, fault, moment), 30_000);
      }
    }
  }
});

// A freshly woken edge has no listing (`#sessions` is memory only): a check that arrives before any `remote_list` is routed by the listing it makes itself, so the key record, which says
// "not sent" for a key it does not hold before it looks at the session, is never asked about words that an ended session was carried on by.
describe("a check on a cold edge, with no remote_list before it", () => {
  const check = (requestId: string) => ({ type: "remote_send", requestId, hostId: HOST, session: SESSION, text: WORDS, again: "check" }) as never;

  it("of an ended session is never put to the key record, and cannot tell", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "ended", minutes: 90 }], remembers: true });
    const mac = keyMac(r, { target: ["code_session_fork"], fate: "answer" });
    const answer = r.ask(check("rq-cold-1"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toEqual({ type: "remote_result", requestId: "rq-cold-1", outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(mac.arrived.filter((each) => each === "check" || each === "write")).toEqual([]);
    expect(r.fake.said).toHaveLength(0);
    expect(r.fake.runs.size).toBe(0);
  });

  it("of an ended session whose first listing fails and second does not is never put to the key record either", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "ended", minutes: 90 }], remembers: true });
    const mac = keyMac(r, { target: ["code_session_fork"], fate: "answer" });
    const mine = r.fake.receive.bind(r.fake);
    const listed: number[] = [];
    r.fake.receive = (call) => {
      if (call.op === "code_sessions" && listed.push(listed.length) === 1) {
        return Promise.resolve({ result: { type: "host_result", callId: call.callId, outcome: "refused", code: "failed" }, reports: [] });
      }
      return mine(call);
    };
    const answer = r.ask(check("rq-cold-3"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toEqual({ type: "remote_result", requestId: "rq-cold-3", outcome: "failed", code: "failed", detail: "unconfirmed" });
    expect(listed.length, "the listing was asked for twice").toBeGreaterThanOrEqual(2);
    expect(mac.arrived.filter((each) => each === "check" || each === "write")).toEqual([]);
    expect(r.fake.said).toHaveLength(0);
    expect(r.fake.runs.size).toBe(0);
  });

  it("of a running session still reads the key record", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: [{ session: SESSION, folder: FOLDER, first: "x", state: "waiting", minutes: 1 }], remembers: true });
    const mac = keyMac(r, { target: ["code_session_type"], fate: "answer" });
    const answer = r.ask(check("rq-cold-2"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await answer).toMatchObject({ requestId: "rq-cold-2", outcome: "refused", code: "not_sent" });
    expect(mac.arrived.filter((each) => each === "check")).toHaveLength(1);
    expect(r.fake.said).toHaveLength(0);
  });
});
