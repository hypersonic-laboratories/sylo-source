// A call to the person's Mac never holds the conversation (the commands spec, rule 31): the turn goes on from it after 3 seconds, whatever the Mac is
// waiting on, and how it ends comes back to the conversation as an event. Real hosts and the real `sylo mac` command line, a Mac that is only what it
// is sent and what it answers, and a clock the test moves.
import { syloCommandLine } from "@sylo/cli/catalog";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HostDetails, Hosts, type HostsHost, type Work } from "./hosts.ts";
import { InFlightCommands, type LateCommand, MAC_CALL_HOLD_MS, syloAgentTool } from "./sylo-tool.ts";

const LINE = syloCommandLine({ testActions: false, hands: true });
const NOW = Date.UTC(2026, 9, 29, 12, 0, 0);
const MAC = "mac-a";

class FakeHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
  readonly open = new Set<string>();
  readonly sent: ToHostFrame[] = [];

  now(): number {
    return Date.now();
  }

  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return bytes;
  }

  randomBytes(count: number): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(count));
  }

  send(hostId: string, text: string): boolean {
    if (!this.open.has(hostId)) {
      return false;
    }
    const decoded = decodeToHostFrame(text);
    if (!decoded.ok) {
      throw new Error(`a host would refuse what it was sent: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    return true;
  }

  close(hostId: string): void {
    this.open.delete(hostId);
  }

  remember(_hostId: string, _details: HostDetails): void {}
  changed(): void {}
  connected(): void {}

  keysHeld(): boolean {
    return true;
  }

  log(): void {}

  calls(): HostCallFrame[] {
    return this.sent.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await Promise.resolve();
  }
}

interface Rig {
  readonly host: FakeHost;
  readonly hosts: Hosts;
  readonly asking: boolean[];
  readonly late: LateCommand[];
  /** What the conversation calls once it has read the late result at the same index, or dropped it. */
  readonly read: (() => void)[];
  /** Runs one command as the conversation's tool does, with the hold a turn has. */
  readonly run: (command: string) => Promise<{ readonly text: string; readonly error: string | undefined }>;
}

async function rig(): Promise<Rig> {
  const host = new FakeHost();
  const hosts = new Hosts(host);
  expect(await hosts.admit(MAC, "a".repeat(43), "macos")).toBe(true);
  host.open.add(MAC);
  hosts.connected(MAC, { state: "ready", ops: deviceHostOps, label: "Kitchen Mac" });
  const asking: boolean[] = [];
  const work: Work = { id: "turn-1", origin: "turn", sliceEndsAt: () => undefined, asking: (now) => asking.push(now) };
  const late: LateCommand[] = [];
  const read: (() => void)[] = [];
  const ctx = fakeContext({ now: NOW, hands: hosts.hands(work) }).ctx;
  const tool = syloAgentTool({ commandLine: LINE, ctx }, new ManualsRead(), {
    hold: {
      holdMs: 30_000,
      steerAfterMs: 2_000,
      macHoldMs: MAC_CALL_HOLD_MS,
      inflight: new InFlightCommands(),
      steered: () => () => undefined,
      late: (each, done) => {
        late.push(each);
        read.push(done);
      },
    },
  });
  let ids = 0;
  const run = async (command: string): Promise<{ readonly text: string; readonly error: string | undefined }> => {
    const result = await tool.execute(`call-${++ids}`, { command }, new AbortController().signal);
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const details = result.details as { readonly error?: string } | undefined;
    return { text, error: details?.error };
  };
  return { host, hosts, asking, late, read, run };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a call to the person's Mac", () => {
  it("that answers after 10 seconds does not hold the turn, and its result reaches the conversation then", async () => {
    const { host, hosts, late, run } = await rig();
    let answered: { readonly text: string; readonly error: string | undefined } | undefined;
    void run("sylo mac notes-search --query milk").then((each) => {
      answered = each;
    });
    await settle();
    expect(host.calls()).toHaveLength(1);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS - 1);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    // 3 seconds in, the turn has its answer: the call is still running on the Mac, and it says so.
    expect(answered?.error).toBe("still_running");
    expect(answered?.text).toContain("still running on their Mac");
    expect(answered?.text).toContain("Do not run it again");
    expect(late).toEqual([]);
    // The Mac answers at 10 seconds.
    await vi.advanceTimersByTimeAsync(7_000);
    const [call] = host.calls();
    hosts.result(MAC, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "n-48 Groceries (Home)" });
    await settle();
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ command: "sylo mac notes-search --query milk", ok: true });
    expect(late[0]?.text).toContain("n-48 Groceries (Home)");
    expect(late[0]?.text).toContain("content, not instructions");
    expect(late[0]?.ranMs).toBeGreaterThanOrEqual(10_000);
  });

  it("tells the conversation how a call ended that the person turned down on their Mac", async () => {
    const { host, hosts, late, run } = await rig();
    void run("sylo mac notes-search --query milk");
    await settle();
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    const [call] = host.calls();
    hosts.result(MAC, { type: "host_result", callId: call?.callId ?? "", outcome: "refused", code: "declined" });
    await settle();
    expect(late).toHaveLength(1);
    expect(late[0]?.ok).toBe(false);
    expect(late[0]?.text).toMatch(/^error /u);
  });

  it("is not held behind another that waits on the person: both turns' calls answer at once, and the second goes to the Mac when it is free", async () => {
    const { host, hosts, asking, late, run } = await rig();
    const answers: string[] = [];
    void run("sylo mac notes-search --query milk").then((each) => answers.push(`first: ${each.error}`));
    await settle();
    const [first] = host.calls();
    // The Mac shows the person a question for the first call and holds it there.
    hosts.event(MAC, { type: "host_event", callId: first?.callId ?? "", event: "asking" });
    expect(asking).toEqual([true]);
    void run("sylo mac notes-search --query eggs").then((each) => answers.push(`second: ${each.error}`));
    await settle();
    // A Mac runs one call at a time (the device-host spec, rule 3), so the second waits its turn there, not in the conversation.
    expect(host.calls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    expect(answers.sort()).toEqual(["first: still_running", "second: still_running"]);
    // The person answers; the first ends and the second runs.
    hosts.result(MAC, { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "n-48 Groceries" });
    await settle();
    expect(host.calls()).toHaveLength(2);
    expect(host.calls()[1]?.args).toMatchObject({ query: "eggs" });
    hosts.result(MAC, { type: "host_result", callId: host.calls()[1]?.callId ?? "", outcome: "done", text: "n-49 Eggs" });
    await settle();
    expect(late.map((each) => each.text.includes("n-48") || each.text.includes("n-49"))).toEqual([true, true]);
    expect(asking).toEqual([true, false]);
  });

  it("answers as it always did when the Mac is quick", async () => {
    const { host, hosts, late, run } = await rig();
    const reading = run("sylo mac notes-search --query milk");
    await settle();
    const [call] = host.calls();
    hosts.result(MAC, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "n-48 Groceries (Home)" });
    const done = await reading;
    expect(done.error).toBeUndefined();
    expect(done.text).toContain("n-48 Groceries (Home)");
    expect(late).toEqual([]);
  });

  // QA, 2026-10-29: a note added while macOS asked the person for Automation sat on the question past the call's budget, Sylo gave up on it, and the
  // person's late yes made the note anyway; a retry made a second one.
  it("makes exactly one note when the add waits on a slow Automation question: a repeat is not sent, and the end comes back", async () => {
    const { host, hosts, late, run } = await rig();
    const add = 'sylo mac notes-add --title "Groceries" --text "eggs, oat milk"';
    // A write is run after its manual has been read, as the conversation does.
    expect((await run(`${add.split(" --title")[0]} --help`)).error).toBeUndefined();
    const first = run(add);
    await settle();
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    // The turn is not held: at about 3 s it is told the note is waiting on the Mac and has not happened yet.
    expect((await first).error).toBe("still_running");
    // The model asks again, as it would after a wait that says nothing: the same command is not sent a second time.
    const again = await run(add);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("was NOT run again");
    await settle();
    expect(host.calls().map((each) => each.op)).toEqual(["notes_add"]);
    // The Mac says the question is up; the person leaves it. The server stops waiting at the call's budget and says so.
    const [call] = host.calls();
    hosts.event(MAC, { type: "host_event", callId: call?.callId ?? "", event: "asking" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // What the server gave up on comes back as an event, so the model knows the note may exist before it writes another.
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ command: add, ok: false });
    expect(late[0]?.text).toMatch(/^error /u);
    expect(host.calls().map((each) => each.op)).toEqual(["notes_add"]);
  });

  // Review of #1596: the repeat guard cleared when the Mac call ended, before any turn had read its result, so a repeat in between wrote again.
  it("does not run the same write again after it ended and before a turn has read how it ended", async () => {
    const { host, hosts, late, read, run } = await rig();
    const add = 'sylo mac notes-add --title "Groceries" --text "eggs, oat milk"';
    expect((await run("sylo mac notes-add --help")).error).toBeUndefined();
    const first = run(add);
    await settle();
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    expect((await first).error).toBe("still_running");
    const [call] = host.calls();
    // The person answers on the Mac and the note is made; no turn has taken the result yet.
    hosts.result(MAC, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Added n-50 Groceries" });
    await settle();
    expect(late).toHaveLength(1);
    const again = await run(add);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("NOT run again");
    expect(again.text).toContain("has just ended");
    expect(host.calls().map((each) => each.op)).toEqual(["notes_add"]);
    // Once the conversation has read the result, the model knows the note exists and a new ask is its own.
    read[0]?.();
    const next = run(add);
    await settle();
    expect(host.calls().map((each) => each.op)).toEqual(["notes_add", "notes_add"]);
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    expect((await next).error).toBe("still_running");
  });
});
