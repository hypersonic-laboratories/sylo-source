// A Windows PC (or any computer that isn't a Mac) through the real hosts and the real `sylo mac` command line: what a run reads of it names it, a PC that
// withholds its hands says why, and a call left running on it is told as on their PC. A Mac's words are as `mac-off-turn.test.ts` and `hosts.test.ts` hold them.
import { syloCommandLine } from "@sylo/cli/catalog";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASKING_LABEL, askingLabel, type HostDetails, Hosts, type HostsHost, WAITING_FOR_MAC_LABEL, type Work, waitingForComputerLabel } from "./hosts.ts";
import { lateText } from "./late-results.ts";
import { InFlightCommands, type LateCommand, MAC_CALL_HOLD_MS, syloAgentTool } from "./sylo-tool.ts";

const LINE = syloCommandLine({ testActions: false, hands: true });
const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const PC_OPS = ["status", "look", "click", "type", "key", "scroll", "open", "menu", "app_launch"];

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

const SIGNAL = new AbortController().signal;
const work = (id = "turn-1"): Work => ({ id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined });

/** Hosts with one computer linked as `platform`, online with `ops` unless they are undefined. */
async function linked(platform: "macos" | "windows", ops: readonly string[] | undefined): Promise<{ readonly host: FakeHost; readonly hosts: Hosts }> {
  const host = new FakeHost();
  const hosts = new Hosts(host);
  expect(await hosts.admit("host-a", "a".repeat(43), platform)).toBe(true);
  if (ops !== undefined) {
    host.open.add("host-a");
    hosts.connected("host-a", { state: "ready", ops, label: "Den" });
  }
  return { host, hosts };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a PC among the person's hosts", () => {
  it("says what it is in its view, where a Mac's view is as it was", async () => {
    const pc = await linked("windows", PC_OPS);
    expect(await pc.hosts.hands(work()).macs()).toEqual([expect.objectContaining({ platform: "windows", name: "Den" })]);
    const mac = await linked("macos", deviceHostOps);
    expect(await mac.hosts.hands(work()).macs()).toEqual([expect.not.objectContaining({ platform: expect.anything() })]);
  });

  it("that lists no op offers no hands: a call to it is refused with a detail of our own that guesses no cause, and sent nowhere", async () => {
    const { host, hosts } = await linked("windows", []);
    expect(await hosts.hands(work()).call({ op: "look", args: { app: "Notepad" } }, { signal: SIGNAL })).toEqual({
      outcome: "refused",
      code: "unsupported",
      detail: "no_hands",
    });
    expect(host.calls()).toEqual([]);
  });

  it("tells a call's caller the platform of the computer it was routed to, and that a computer other than a Mac is linked", async () => {
    const pc = await linked("windows", PC_OPS);
    const routed: (string | undefined)[] = [];
    void pc.hosts.hands(work()).call({ op: "look", args: { app: "Notepad" } }, { signal: SIGNAL, routed: (to) => routed.push(to) });
    await settle();
    expect(pc.host.calls()).toHaveLength(1);
    expect(routed).toEqual(["windows"]);
    expect(pc.hosts.hands(work()).othersLinked?.()).toBe(true);
    const mac = await linked("macos", []);
    await mac.hosts.hands(work()).call({ op: "look", args: { app: "Notes" } }, { signal: SIGNAL, routed: (to) => routed.push(to) });
    expect(routed).toEqual(["windows", "macos"]);
    expect(mac.hosts.hands(work()).othersLinked?.()).toBe(false);
  });

  it("that lists its ops refuses one it doesn't list with no detail, and a Mac that lists none is never taken for a PC", async () => {
    const pc = await linked("windows", PC_OPS);
    expect(await pc.hosts.hands(work()).call({ op: "notes_search", args: { query: "milk", limit: 5 } }, { signal: SIGNAL })).toEqual({
      outcome: "refused",
      code: "unsupported",
    });
    const mac = await linked("macos", []);
    expect(await mac.hosts.hands(work()).call({ op: "look", args: { app: "Notes" } }, { signal: SIGNAL })).toEqual({ outcome: "refused", code: "unsupported" });
  });

  it("is named in the errors of a call that reaches no computer, and only a task waits for it", async () => {
    const offline = await linked("windows", undefined);
    await expect(offline.hosts.hands(work()).call({ op: "look", args: { app: "Notepad" } }, { signal: SIGNAL })).rejects.toMatchObject({
      error: { code: "not_connected", message: "No PC is connected.", hint: "The person can open Sylo on their PC." },
    });
    await expect(offline.hosts.hands(work()).waitForMac(5, SIGNAL)).rejects.toMatchObject({ error: { message: "Only a task can wait for a PC." } });
    const mac = await linked("macos", undefined);
    await expect(mac.hosts.hands(work()).call({ op: "look", args: { app: "Notes" } }, { signal: SIGNAL })).rejects.toMatchObject({
      error: { message: "No Mac is connected.", hint: "The person can open Sylo on their Mac." },
    });
  });
});

describe("the labels that wait on a computer", () => {
  it("name a PC or a computer, and a Mac's are the labels as they were", () => {
    expect(askingLabel("PC")).toBe("Waiting for you on your PC");
    expect(waitingForComputerLabel("computer")).toBe("Waiting for your computer");
    expect(askingLabel("Mac")).toBe(ASKING_LABEL);
    expect(waitingForComputerLabel("Mac")).toBe(WAITING_FOR_MAC_LABEL);
  });
});

describe("a call left running on a PC", () => {
  it("answers that it is still running on their PC, and its end is told as on their PC", async () => {
    const { host, hosts } = await linked("windows", PC_OPS);
    const late: LateCommand[] = [];
    const ctx = fakeContext({ now: NOW, hands: hosts.hands(work()) }).ctx;
    const tool = syloAgentTool({ commandLine: LINE, ctx }, new ManualsRead(), {
      hold: {
        holdMs: 30_000,
        steerAfterMs: 2_000,
        macHoldMs: MAC_CALL_HOLD_MS,
        computer: () => "PC",
        inflight: new InFlightCommands(),
        steered: () => () => undefined,
        late: (each) => late.push(each),
      },
    });
    const answered = tool.execute("call-1", { command: "sylo mac look --app Notepad" }, new AbortController().signal);
    await settle();
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS);
    const text = (await answered).content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    expect(text).toContain("This is still running on their PC and hasn't finished");
    expect(text).toContain("Tell the person it is waiting on their PC");
    hosts.result("host-a", { type: "host_result", callId: host.calls()[0]?.callId ?? "", outcome: "done", text: "Untitled - Notepad" });
    await settle();
    expect(late).toEqual([expect.objectContaining({ command: "sylo mac look --app Notepad", computer: "PC" })]);
    expect(lateText(late[0] as LateCommand)).toContain("was still running on their PC when you last answered");
  });
});
