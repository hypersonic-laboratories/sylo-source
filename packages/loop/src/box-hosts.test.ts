// A second `Hosts` under the browser box's policy beside the Macs': its own records, the box's frames and ops, answers with no grant, a call
// sent again after a reconnect, and never a host `hosts` lists.
import { CommandError } from "@sylo/cli/command";
import { decodeFromSylo, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { boxOps } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOX_HOSTS, BUDGET_GRACE_MS, Hosts, type HostsHost, MAC_HOSTS, NO_RESULT, type Work } from "./hosts.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";

/** The object's side as the box's `Hosts` sees it: storage it records the keys of, and one connection that keeps what it's sent, decoded. */
class FakeHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
  readonly sent: FromSyloFrame[] = [];
  open: boolean = true;

  keys(): string[] {
    return [...this.#kv.keys()];
  }

  now(): number {
    return Date.now();
  }

  /** A stand-in digest that keeps its input: it settles without a turn of the event loop, under fake timers too. */
  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return bytes;
  }

  randomBytes(count: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(count));
  }

  send(_hostId: string, text: string): boolean {
    if (!this.open) {
      return false;
    }
    const decoded = decodeFromSylo(text);
    if (!decoded.ok) {
      throw new Error(`the box would refuse what it was sent: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    return true;
  }

  close(): void {
    this.open = false;
  }

  remember(): void {}
  changed(): void {}
  connected(): void {}

  keysHeld(): boolean {
    return true;
  }

  log(): void {}

  calls(): Extract<FromSyloFrame, { type: "host_call" }>[] {
    return this.sent.flatMap((frame) => (frame.type === "host_call" ? [frame] : []));
  }
}

function task(id = "run-1"): Work {
  return { id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve();
  }
}

function boxed(lines = true, stillLine = false, windowLines = false): { host: FakeHost; hosts: Hosts } {
  const host = new FakeHost();
  const hosts = new Hosts(host, [], BOX_HOSTS);
  hosts.connected(START, {
    state: "ready",
    ops: [...boxOps, "not_an_op"],
    label: "box",
    lines,
    ...(stillLine ? { stillLine } : {}),
    ...(windowLines ? { windowLines } : {}),
  });
  return { host, hosts };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the box's Hosts", () => {
  it("sends the box's ops as the box's frames, its budget a wait's seconds more, and takes a result with no grant as done", async () => {
    const { host, hosts } = boxed();
    const answered = hosts.call(task(), { op: "wait", args: { seconds: 3 } }, { signal: new AbortController().signal });
    await settle();
    const [sent] = host.calls();
    expect(sent).toMatchObject({ op: "wait", args: { seconds: 3 }, budgetMs: 13_000, origin: "task", work: "run-1" });
    hosts.result(START, { type: "host_result", callId: sent?.callId ?? "", outcome: "done", text: "Waited 3 s." });
    expect(await answered).toEqual({ outcome: "done", text: "Waited 3 s." });
  });

  it("writes no record for a call and never lists the box in hosts", async () => {
    const { host, hosts } = boxed();
    const answered = hosts.call(task(), { op: "observe", args: {} }, { signal: new AbortController().signal });
    await settle();
    hosts.result(START, { type: "host_result", callId: host.calls()[0]?.callId ?? "", outcome: "refused", code: "person_active" });
    expect(await answered).toEqual({ outcome: "refused", code: "person_active" });
    // the call count is in memory: nothing is written under the box's prefix (or any other) for a call
    expect(host.keys()).toEqual([]);
    expect(hosts.listed()).toEqual([]);
    expect(MAC_HOSTS.keyPrefix).toBe("");
  });

  it("refuses an op the box didn't list and arguments that fail, sending nothing", async () => {
    const { host, hosts } = boxed();
    const signal = new AbortController().signal;
    expect(await hosts.call(task(), { op: "notes_search", args: { query: "milk" } }, { signal })).toEqual({ outcome: "refused", code: "unsupported" });
    expect(await hosts.call(task(), { op: "open", args: { url: "http://example.com/" } }, { signal })).toEqual({ outcome: "refused", code: "invalid_args" });
    expect(host.sent).toEqual([]);
  });

  it("sends a call that was out again after a reconnect, with its id and what's left of its budget, and takes the first result", async () => {
    vi.useFakeTimers();
    const { host, hosts } = boxed();
    const key = "run-1:step-4";
    const answered = hosts.call(task(), { op: "click", args: { ref: "e1", role: "button", name: "Next" } }, { signal: new AbortController().signal, key });
    await vi.advanceTimersByTimeAsync(0);
    const [first] = host.calls();
    hosts.closed(START);
    await vi.advanceTimersByTimeAsync(4000);
    hosts.connected(START, { state: "ready", ops: [...boxOps], label: "box" });
    const [, again] = host.calls();
    expect(again).toMatchObject({ callId: first?.callId, op: "click", budgetMs: 11_000 });
    hosts.result(START, { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "Clicked e1." });
    hosts.result(START, { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "Clicked e1." });
    expect(await answered).toEqual({ outcome: "done", text: "Clicked e1." });
  });

  it("sends the views' calls beside a task's call, one at a time among themselves, and both lines again after a reconnect (rule 17)", async () => {
    vi.useFakeTimers();
    const { host, hosts } = boxed();
    const signal = new AbortController().signal;
    const view = (): Work => ({ id: "box-view-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined });
    const waited = hosts.call(task(), { op: "wait", args: { seconds: 10 } }, { signal });
    const opened = hosts.call(view(), { op: "view_open", args: { view: "v1" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "view_open"]);
    hosts.closed(START);
    await vi.advanceTimersByTimeAsync(1000);
    hosts.connected(START, { state: "ready", ops: [...boxOps], label: "box", lines: true });
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "view_open", "wait", "view_open"]);
    const clicked = hosts.call(task(), { op: "click", args: { ref: "e1", role: "button", name: "Next" } }, { signal });
    const closed = hosts.call(view(), { op: "view_close", args: { view: "v1" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls()).toHaveLength(4);
    const [wait, open] = host.calls();
    hosts.result(START, { type: "host_result", callId: open?.callId ?? "", outcome: "done", text: '{"view":"v1"}' });
    expect(await opened).toEqual({ outcome: "done", text: '{"view":"v1"}' });
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "view_open", "wait", "view_open", "view_close"]);
    hosts.result(START, { type: "host_result", callId: host.calls()[4]?.callId ?? "", outcome: "done", text: '{"view":"v1","closed":true}' });
    expect(await closed).toMatchObject({ outcome: "done" });
    hosts.result(START, { type: "host_result", callId: wait?.callId ?? "", outcome: "done", text: "Waited 10 s." });
    expect(await waited).toEqual({ outcome: "done", text: "Waited 10 s." });
    expect(host.calls().at(-1)?.op).toBe("click");
    hosts.result(START, { type: "host_result", callId: host.calls().at(-1)?.callId ?? "", outcome: "done", text: "Clicked e1." });
    expect(await clicked).toMatchObject({ outcome: "done" });
  });

  it("sends a window's pictures beside a task's call to a box of minor 23, and behind it to one that has the views' line but not the pictures' (rule 17)", async () => {
    vi.useFakeTimers();
    const signal = new AbortController().signal;
    const picture: Work = { id: "box-thumb-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
    for (const [stillLine, beside] of [
      [true, true],
      [false, false],
    ] as const) {
      const { host, hosts } = boxed(true, stillLine);
      const waited = hosts.call(task(), { op: "open", args: { url: "https://slow.example.com/" } }, { signal });
      const thumb = hosts.call(picture, { op: "window_thumb", args: { window: "w2" } }, { signal });
      const still = hosts.call(picture, { op: "window_still", args: { window: "w2" } }, { signal });
      await vi.advanceTimersByTimeAsync(0);
      // The two pictures keep to one line, one at a time, beside the task's call or behind it.
      expect(
        host.calls().map((call) => call.op),
        String(stillLine),
      ).toEqual(beside ? ["open", "window_thumb"] : ["open"]);
      const [open] = host.calls();
      hosts.result(START, { type: "host_result", callId: open?.callId ?? "", outcome: "done", text: "Opened." });
      await waited;
      if (!beside) {
        await vi.advanceTimersByTimeAsync(0);
      }
      const thumbCall = host.calls().find((call) => call.op === "window_thumb");
      hosts.result(START, { type: "host_result", callId: thumbCall?.callId ?? "", outcome: "done", text: "{}" });
      await thumb;
      await vi.advanceTimersByTimeAsync(0);
      expect(
        host.calls().map((call) => call.op),
        String(stillLine),
      ).toContain("window_still");
      const stillCall = host.calls().find((call) => call.op === "window_still");
      hosts.result(START, { type: "host_result", callId: stillCall?.callId ?? "", outcome: "done", text: "{}" });
      await still;
    }
  });

  it("sends calls that name different windows at once from minor 28, each window's calls one at a time, and a window opening or closing beside another window's wait (rule 17)", async () => {
    vi.useFakeTimers();
    const signal = new AbortController().signal;
    const { host, hosts } = boxed(true, true, true);
    const w2 = hosts.call(task("run-2"), { op: "wait", args: { seconds: 30, window: "w2" } }, { signal });
    const w2next = hosts.call(task("run-2"), { op: "observe", args: { window: "w2" } }, { signal });
    const w3 = hosts.call(task("run-3"), { op: "wait", args: { seconds: 30, window: "w3" } }, { signal });
    const first = hosts.call(task("run-1"), { op: "observe", args: {} }, { signal });
    const opened = hosts.call(task("run-4"), { op: "window_new", args: {} }, { signal });
    const closed = hosts.call(task("run-5"), { op: "window_close", args: { window: "w5" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    // one call out in each window's line, and none behind a wait of another window
    expect(host.calls().map((call) => `${call.op}:${String(call.args.window ?? "")}`)).toEqual([
      "wait:w2",
      "wait:w3",
      "observe:",
      "window_new:",
      "window_close:w5",
    ]);
    const w2wait = host.calls()[0];
    hosts.result(START, { type: "host_result", callId: w2wait?.callId ?? "", outcome: "done", text: "Waited." });
    await w2;
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => call.op)).toHaveLength(6);
    expect(host.calls()[5]).toMatchObject({ op: "observe", args: { window: "w2" } });
    for (const call of host.calls().slice(1, 5)) {
      hosts.result(START, { type: "host_result", callId: call.callId, outcome: "done", text: '{"window":"w6","tab":"t1"}' });
    }
    hosts.result(START, { type: "host_result", callId: host.calls()[5]?.callId ?? "", outcome: "done", text: "Observed." });
    await Promise.all([w2next, w3, first, opened, closed]);
  });

  it("keeps every call in one line to a box before minor 28, and a call that touches more than one window in the host's own line (rule 17)", async () => {
    vi.useFakeTimers();
    const signal = new AbortController().signal;
    const old = boxed(true, true, false);
    void old.hosts.call(task("run-2"), { op: "wait", args: { seconds: 30, window: "w2" } }, { signal });
    void old.hosts.call(task("run-3"), { op: "observe", args: { window: "w3" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(old.host.calls().map((call) => call.op)).toEqual(["wait"]);
    // a health check names no window: it takes the host's own line and runs alone, so it goes out first and a window's call waits for it, as one that was made after it (rule 17)
    const { host, hosts } = boxed(true, true, true);
    void hosts.call(task("run-2"), { op: "health", args: {} }, { signal });
    void hosts.call(task("run-3"), { op: "wait", args: { seconds: 30, window: "w3" } }, { signal });
    void hosts.call(task("run-2"), { op: "health", args: {} }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => call.op)).toEqual(["health"]);
  });

  it("sends a call that runs alone only when no window's call is out, and holds the window calls made after it, so no budget runs in the box's queue (rule 17)", async () => {
    vi.useFakeTimers();
    const signal = new AbortController().signal;
    const { host, hosts } = boxed(true, true, true);
    // a wait of 30 s in w3 (a budget of its own plus the wait), a wait of 25 s in w4, then a health check (its own budget, 10 s), then an observe in w5
    const wait = hosts.call(task("run-3"), { op: "wait", args: { seconds: 30, window: "w3" } }, { signal });
    const observe = hosts.call(task("run-4"), { op: "wait", args: { seconds: 25, window: "w4" } }, { signal });
    const health = hosts.call(task("run-2"), { op: "health", args: {} }, { signal });
    const beside = hosts.call(task("run-5"), { op: "observe", args: { window: "w5" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    // the two window calls made before the health check are out; the health check and the call made after it are held at the edge, no budget running
    expect(host.calls().map((call) => `${call.op}:${String(call.args.window ?? "")}`)).toEqual(["wait:w3", "wait:w4"]);
    await vi.advanceTimersByTimeAsync(30_000);
    for (const call of host.calls().slice(0, 2)) {
      hosts.result(START, { type: "host_result", callId: call.callId, outcome: "done", text: "Done." });
    }
    await Promise.all([wait, observe]);
    await vi.advanceTimersByTimeAsync(0);
    // the health check went out when the last window call ended, with the whole of its budget; the observe made after it waits for it
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "wait", "health"]);
    expect(host.calls()[2]?.budgetMs).toBeGreaterThanOrEqual(10_000);
    await vi.advanceTimersByTimeAsync(9000);
    expect(host.calls()).toHaveLength(3);
    hosts.result(START, { type: "host_result", callId: host.calls()[2]?.callId ?? "", outcome: "done", text: "ok" });
    await health;
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls()).toHaveLength(4);
    hosts.result(START, { type: "host_result", callId: host.calls()[3]?.callId ?? "", outcome: "done", text: "Observed." });
    await beside;
  });

  it("lets a window's call go when the call that held it, waiting behind window calls, is stopped (rule 17)", async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    const signal = new AbortController().signal;
    const { host, hosts } = boxed(true, true, true);
    void hosts.call(task("run-3"), { op: "wait", args: { seconds: 30, window: "w3" } }, { signal });
    void hosts.call(task("run-4"), { op: "observe", args: { window: "w4" } }, { signal });
    const health = hosts.call(task("run-2"), { op: "health", args: {} }, { signal: stop.signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "observe"]);
    const after = hosts.call(task("run-5"), { op: "observe", args: { window: "w5" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    // the health check waits for the window calls out, and the observe made after it for the health check
    expect(host.calls()).toHaveLength(2);
    stop.abort();
    await health.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => `${call.op}:${String(call.args.window ?? "")}`)).toEqual(["wait:w3", "observe:w4", "observe:w5"]);
    void after;
  });

  it("sends a box before minor 20 one call at a time, a view's call waiting behind the task's at your Sylo, its budget not yet running (rule 17)", async () => {
    vi.useFakeTimers();
    const { host, hosts } = boxed(false);
    const signal = new AbortController().signal;
    const view: Work = { id: "box-view-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
    const waited = hosts.call(task(), { op: "wait", args: { seconds: 10 } }, { signal });
    const controlled = hosts.call(view, { op: "view_control", args: { view: "v1", control: "sylo" } }, { signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls().map((call) => call.op)).toEqual(["wait"]);
    hosts.result(START, { type: "host_result", callId: host.calls()[0]?.callId ?? "", outcome: "done", text: "Waited 10 s." });
    expect(await waited).toEqual({ outcome: "done", text: "Waited 10 s." });
    expect(host.calls().map((call) => call.op)).toEqual(["wait", "view_control"]);
    hosts.result(START, { type: "host_result", callId: host.calls()[1]?.callId ?? "", outcome: "done", text: '{"view":"v1","control":"sylo"}' });
    expect(await controlled).toMatchObject({ outcome: "done" });
  });

  it("answers no_result for a call the box never answered, and cancels it", async () => {
    vi.useFakeTimers();
    const { host, hosts } = boxed();
    const answered = hosts.call(task(), { op: "observe", args: {} }, { signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(10_000 + BUDGET_GRACE_MS + 1);
    expect(await answered).toEqual({ outcome: "failed", code: NO_RESULT });
    expect(host.sent.at(-1)).toMatchObject({ type: "host_cancel", reason: "budget" });
  });

  it("says the browser couldn't be reached when no box is connected, and to try once more", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host, [], BOX_HOSTS);
    const refused = hosts.call(task(), { op: "observe", args: {} }, { signal: new AbortController().signal });
    await expect(refused).rejects.toThrow(CommandError);
    await expect(refused).rejects.toMatchObject({ error: { code: "browser_unreachable", hint: "Try once more; if it fails again, tell them." } });
  });
});
