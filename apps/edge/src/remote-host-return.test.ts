// A Mac that comes back with a send in flight (client protocol rules 80 and 81). A call that went out on a connection that has closed no
// longer holds the host's line, and a keyed words call ends at the Mac's next hello as one that may have run, so the list and the check after a relink go out at once rather
// than 25 seconds later. A check is asked only of a key whose send has ended: it never goes beside its send, and the Mac, which runs its calls one at a time and lets one call
// per key write, answers it from the record the write left.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keyMac } from "./remote-key-mac.ts";
import { FOLDER, HOST, type Rig, rig, SESSION } from "./test-remote.ts";

const waiting = [{ session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1 }];
const ended = [{ session: SESSION, folder: FOLDER, first: "x", state: "ended" as const, minutes: 90 }];
const WORDS = "also run the linter";
const REQUEST = "rq-return-1";
const UNCONFIRMED = { type: "remote_result", requestId: REQUEST, outcome: "failed", code: "failed", detail: "unconfirmed" };
const OK = { type: "remote_result", requestId: REQUEST, outcome: "ok" };
const asSend = (again?: "send" | "check", model?: string) =>
  ({
    type: "remote_send",
    requestId: REQUEST,
    hostId: HOST,
    session: SESSION,
    text: WORDS,
    ...(model === undefined ? {} : { model }),
    ...(again === undefined ? {} : { again }),
  }) as never;

afterEach(() => {
  vi.useRealTimers();
});

const tracked = <T>(promise: Promise<T>): { readonly done: () => boolean; readonly value: () => T | undefined } => {
  let value: T | undefined;
  let done = false;
  void promise.then((got) => {
    value = got;
    done = true;
  });
  return { done: () => done, value: () => value };
};

const reconnect = (r: Rig) => r.hosts.connected(HOST, { state: "ready", ops: [...deviceHostOps], label: "Test Mac" });
const answersTo = (r: Rig, requestId: string) => r.frames.filter((each) => "requestId" in each && each.requestId === requestId);

/** The Mac dies with the call out, one second in, and links again four seconds later. */
async function restartsAndRelinks(r: Rig, model: ReturnType<typeof keyMac>): Promise<void> {
  await vi.advanceTimersByTimeAsync(1000);
  r.hosts.closed(HOST);
  await vi.advanceTimersByTimeAsync(4000);
  model.restart();
  reconnect(r);
}

describe("a send whose Mac restarted before it answered", () => {
  it("ends within a second of the relink as unconfirmed, with the list answered at once and no computer away, and the check after it is answered from the key record", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: waiting, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list-0" });
    const model = keyMac(r, { target: ["code_session_type"], fate: "lost_written" });
    const sending = tracked(r.ask(asSend()));
    await vi.advanceTimersByTimeAsync(0);
    expect(model.events).toEqual(["write:start", "write:end"]);
    await restartsAndRelinks(r, model);
    const list = tracked(r.ask({ type: "remote_list", requestId: "rq-list-1" }));
    await vi.advanceTimersByTimeAsync(1000);
    // the send is answered as one that may have run, and nothing waits behind it
    expect(sending.value()).toEqual(UNCONFIRMED);
    expect(list.done()).toBe(true);
    const listing = list.value() as Extract<ServerFrame, { type: "remote_sessions" }>;
    expect(listing.away).toBeUndefined();
    expect(listing.sessions.map((each) => each.session)).toEqual([SESSION]);
    const check = tracked(r.ask(asSend("check")));
    await vi.advanceTimersByTimeAsync(1000);
    expect(check.value()).toEqual(OK);
    expect(model.events).toEqual(["write:start", "write:end", "check:written"]);
    expect(r.fake.said).toHaveLength(1);
    // the result the Mac sends again after its hello, for the call the edge already ended as one that may have run, is dropped: no second answer under the request
    const answered = answersTo(r, REQUEST).length;
    model.deliverLate();
    await vi.advanceTimersByTimeAsync(1000);
    expect(answersTo(r, REQUEST)).toHaveLength(answered);
    expect(answersTo(r, REQUEST)).toEqual([UNCONFIRMED, OK]);
  });

  it("is answered not sent by the check when the words were not written, and the Retry under a fresh request writes them once", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: waiting, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list-0" });
    const model = keyMac(r, { target: ["code_session_type"], fate: "lost_unwritten" });
    const sending = tracked(r.ask(asSend()));
    await vi.advanceTimersByTimeAsync(0);
    await restartsAndRelinks(r, model);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sending.value()).toEqual(UNCONFIRMED);
    const check = tracked(r.ask(asSend("check")));
    await vi.advanceTimersByTimeAsync(1000);
    expect(check.value()).toEqual({ type: "remote_result", requestId: REQUEST, outcome: "refused", code: "not_sent" });
    expect(r.fake.said).toHaveLength(0);
    const retry = tracked(r.ask({ ...(asSend() as object), requestId: "rq-return-2" } as never));
    await vi.advanceTimersByTimeAsync(1000);
    expect(retry.value()).toMatchObject({ outcome: "ok" });
    expect(r.fake.said).toHaveLength(1);
  });
});

describe("a send whose Mac only dropped its connection and is still writing", () => {
  it("ends at the hello as unconfirmed, and the check after it waits behind the write in the Mac's line: it cannot overtake the write", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: waiting, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list-0" });
    const model = keyMac(r, { target: ["code_session_type"], fate: "slow", slowMs: 20_000 });
    const sending = tracked(r.ask(asSend()));
    await vi.advanceTimersByTimeAsync(0);
    r.hosts.closed(HOST);
    await vi.advanceTimersByTimeAsync(4000);
    reconnect(r);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sending.value()).toEqual(UNCONFIRMED);
    const check = tracked(r.ask(asSend("check")));
    await vi.advanceTimersByTimeAsync(1000);
    // the check reached the Mac behind the write and has no answer yet
    expect(model.arrived).toEqual(["write", "check"]);
    expect(model.events).toEqual([]);
    expect(check.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(model.events).toEqual(["write:start", "write:end", "check:written"]);
    expect(check.value()).toEqual(OK);
    expect(r.fake.said).toHaveLength(1);
  });
});

describe("a check that lands while its send is out", () => {
  it("waits for the send to end and then asks, so nothing is asked of the Mac beside the write", async () => {
    vi.useFakeTimers();
    const r = await rig({ sessions: waiting, remembers: true });
    await r.ask({ type: "remote_list", requestId: "rq-list-0" });
    const model = keyMac(r, { target: ["code_session_type"], fate: "slow", slowMs: 5000 });
    const sending = tracked(r.ask(asSend()));
    await vi.advanceTimersByTimeAsync(0);
    const check = tracked(r.ask(asSend("check"), "b"));
    const retry = tracked(r.ask(asSend("send"), "c"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(model.arrived).toEqual(["write"]);
    expect(check.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    // the send ended first; the check asked after it, and the Retry joined the send
    expect(sending.value()).toMatchObject({ outcome: "ok" });
    expect(retry.value()).toMatchObject({ outcome: "ok" });
    expect(model.arrived).toEqual(["write", "check"]);
    expect(model.events).toEqual(["write:start", "write:end", "check:written"]);
    expect(check.value()).toEqual(OK);
    expect(r.fake.said).toHaveLength(1);
    // the send's answer went out before the check's
    const frames = answersTo(r, REQUEST);
    expect(frames).toHaveLength(3);
  });
});

describe("a check for a carry-on start that is still going out", () => {
  for (const [name, session, model, startOp] of [
    ["a chosen model", waiting, "opus", "code_session_fork"],
    ["an ended session", ended, undefined, "code_session_resume"],
  ] as const) {
    it(`for ${name} waits for the start, is given its run, and one run is made`, async () => {
      vi.useFakeTimers();
      const r = await rig({ sessions: session, remembers: true });
      await r.ask({ type: "remote_list", requestId: "rq-list-0" });
      keyMac(r, { target: [startOp], fate: "slow", slowMs: 3000 });
      const sending = tracked(r.ask(asSend(undefined, model)));
      await vi.advanceTimersByTimeAsync(1000);
      const check = tracked(r.ask(asSend("check", model), "b"));
      await vi.advanceTimersByTimeAsync(1000);
      expect(sending.done()).toBe(false);
      expect(check.done()).toBe(false);
      await vi.advanceTimersByTimeAsync(3000);
      expect(sending.value()).toMatchObject({ outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/) });
      expect(check.value()).toEqual(sending.value());
      expect(r.fake.runs.size).toBe(1);
      expect(r.fake.calls.filter((call) => call.op === startOp)).toHaveLength(1);
    });
  }
});
