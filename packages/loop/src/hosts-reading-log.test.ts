// A timer's own look (`Work.reading`) leaves no entry in your Sylo's record when it is done, so a watcher that reads the tabs every second or so cannot push the
// steps that mattered out of its 500 entries; a look that is refused or fails still leaves one, and a step of any other work is always logged.
import type { HostCall } from "@sylo/cli/context";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it, vi } from "vitest";
import { type HostDetails, Hosts, type HostsHost, type Work } from "./hosts.ts";

const SECRET = "a".repeat(43);
const KEY: HostCall = { op: "status", args: {} };

class Side implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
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
  send(_hostId: string, text: string): boolean {
    const decoded = decodeToHostFrame(text);
    if (!decoded.ok) {
      throw new Error(`a host would refuse what it was sent: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    return true;
  }
  close(): void {}
  remember(_hostId: string, _details: HostDetails): void {}
  changed(): void {}
  connected(): void {}
  keysHeld(): boolean {
    return true;
  }
  readonly logs: [string, Record<string, unknown>][] = [];
  log(event: string, fields: Record<string, unknown>): void {
    this.logs.push([event, fields]);
  }

  calls(): HostCallFrame[] {
    return this.sent.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

function work(reading: boolean): Work {
  return { id: "watch-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined, ...(reading ? { reading: true as const } : {}) };
}

async function mac(side: Side): Promise<Hosts> {
  const hosts = new Hosts(side);
  expect(await hosts.admit("mac-a", SECRET, "macos")).toBe(true);
  hosts.connected("mac-a", { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac" });
  return hosts;
}

/** Makes a call and has the host answer it, so the next one is sent. */
async function call(hosts: Hosts, side: Side, w: Work, request: HostCall, index: number, outcome: "done" | "refused" = "done"): Promise<HostCallFrame> {
  const answer = hosts.hands(w).call(request, { signal: new AbortController().signal });
  const frame = await vi.waitFor(() => {
    const sent = side.calls()[index];
    if (sent === undefined) {
      throw new Error("no call yet");
    }
    return sent;
  });
  hosts.result(
    "mac-a",
    outcome === "done"
      ? { type: "host_result", callId: frame.callId, outcome, text: "ran" }
      : { type: "host_result", callId: frame.callId, outcome, code: "held" },
  );
  await answer;
  return frame;
}

const hostCalls = (side: Side): Record<string, unknown>[] => side.logs.filter(([event]) => event === "host.call").map(([, fields]) => fields);

describe("a timer's own look in the record", () => {
  it("logs a done call of ordinary work, and none of a timer's own look that is done", async () => {
    const side = new Side();
    const hosts = await mac(side);
    await call(hosts, side, work(false), KEY, 0);
    expect(hostCalls(side)).toEqual([expect.objectContaining({ op: "status", result: "done" })]);
    for (let index = 1; index <= 5; index += 1) {
      await call(hosts, side, work(true), KEY, index);
    }
    expect(hostCalls(side)).toHaveLength(1);
  });

  it("still logs a look that is refused", async () => {
    const side = new Side();
    const hosts = await mac(side);
    await call(hosts, side, work(true), KEY, 0, "refused");
    expect(hostCalls(side)).toEqual([expect.objectContaining({ op: "status", result: "refused", code: "held" })]);
  });
});
