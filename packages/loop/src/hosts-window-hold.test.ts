// One window command at a time on each of the person's Macs (lab's `sylo mac`, the commands spec, rule 258): while a command holds a Mac's window
// (`HostCallOptions.alone`), no other command's window op goes to that Mac, from any work of the person's, a task's included, and another Mac is not held.

import { CommandError } from "@sylo/cli/command";
import type { HostCall } from "@sylo/cli/context";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it, vi } from "vitest";
import { type HostDetails, Hosts, type HostsHost, type Work } from "./hosts.ts";

const SECRET = "b".repeat(43);
const KEY: HostCall = { op: "key", args: { app: "Notes", keys: "cmd+n" } };
const LOOK: HostCall = { op: "look", args: { app: "Notes" } };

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
  readonly kept = new Map<string, HostDetails>();
  remember(hostId: string, details: HostDetails): void {
    this.kept.set(hostId, details);
  }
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

async function macs(side: Side): Promise<Hosts> {
  const hosts = new Hosts(side);
  for (const [id, label] of [
    ["mac-a", "Kitchen Mac"],
    ["mac-b", "Office Mac"],
  ] as const) {
    expect(await hosts.admit(id, id === "mac-a" ? SECRET : "c".repeat(43), "macos")).toBe(true);
    hosts.connected(id, { state: "ready", ops: [...deviceHostOps], label });
  }
  return hosts;
}

function work(id: string, origin: Work["origin"] = "turn"): Work {
  return { id, origin, sliceEndsAt: () => undefined, asking: () => undefined };
}

async function sent(side: Side, count: number): Promise<void> {
  await vi.waitFor(() => {
    if (side.calls().length < count) {
      throw new Error("not sent yet");
    }
  });
}

describe("a Mac's window held by one command", () => {
  it("refuses another work's window op on that Mac, a task's too, leaves another Mac free, and lets them go once it is given back", async () => {
    const side = new Side();
    const hosts = await macs(side);
    const signal = new AbortController().signal;
    const turn = work("turn-1");
    const task = work("task-1", "task");
    void hosts.callOn("mac-a", turn, KEY, { signal, alone: "do-1" }).catch(() => undefined);
    await sent(side, 1);
    // The do's own next call is not refused: it waits its turn in the Mac's line.
    let own: unknown = "waiting";
    void hosts.callOn("mac-a", turn, LOOK, { signal, alone: "do-1" }).catch((error: unknown) => {
      own = error;
    });
    const refused = await hosts.callOn("mac-a", task, LOOK, { signal }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CommandError);
    expect((refused as CommandError).error.message).toContain("Another sylo mac command is still working in a window on that Mac");
    expect(own).toBe("waiting");
    // Another Mac's window is its own.
    void hosts.callOn("mac-b", task, LOOK, { signal }).catch(() => undefined);
    await sent(side, 2);
    expect(side.calls().map((frame) => [frame.op, frame.args.app])).toEqual([
      ["key", "Notes"],
      ["look", "Notes"],
    ]);
    // Given back, the window takes any command's calls again.
    hosts.hands(turn).release?.("do-1");
    const later = hosts.callOn("mac-a", task, LOOK, { signal }).catch((error: unknown) => error);
    const first = side.calls()[0];
    hosts.result("mac-a", { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "Pressed cmd+n in Notes.", grant: "policy" });
    await sent(side, 3);
    expect(await Promise.race([later, new Promise((resolve) => setTimeout(() => resolve("pending"), 20))])).not.toBeInstanceOf(CommandError);
  });
});
