// A program runs beside the Mac's own line (the device-host spec, rule 3): a send or a look made after it goes out while it runs, so a program
// of two minutes holds no other work's call, and a second program waits for the first.
import type { HostCall } from "@sylo/cli/context";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it, vi } from "vitest";
import { type HostDetails, Hosts, type HostsHost, type Work } from "./hosts.ts";

const SECRET = "b".repeat(43);
const PROGRAM: HostCall = { op: "code_exec", args: { language: "shell", code: "sleep 100", seconds: 120 } };
const LOOK: HostCall = { op: "look", args: { app: "TextEdit" } };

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

function work(id: string): Work {
  return { id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined };
}

async function mac(side: Side, lines: boolean): Promise<Hosts> {
  const hosts = new Hosts(side);
  expect(await hosts.admit("mac-a", SECRET, "macos")).toBe(true);
  hosts.connected("mac-a", { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac", ...(lines ? { lines: true } : {}) });
  return hosts;
}

function start(hosts: Hosts, w: Work, request: HostCall): void {
  void hosts
    .hands(w)
    .call(request, { signal: new AbortController().signal })
    .catch(() => undefined);
}

async function sentOps(side: Side, count: number): Promise<string[]> {
  return vi.waitFor(() => {
    const calls = side.calls();
    if (calls.length < count) {
      throw new Error("not sent yet");
    }
    return calls.map((frame) => frame.op);
  });
}

describe("a program beside the Mac's line", () => {
  it("lets a call made after it go out while it runs, and holds a second program until the first is answered", async () => {
    const side = new Side();
    const hosts = await mac(side, true);
    start(hosts, work("turn-1"), PROGRAM);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), LOOK);
    expect(await sentOps(side, 2)).toEqual(["code_exec", "look"]);
    start(hosts, work("turn-3"), PROGRAM);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(side.calls().map((frame) => frame.op)).toEqual(["code_exec", "look"]);
    const first = side.calls()[0];
    expect(first).toBeDefined();
    hosts.result("mac-a", { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "ran", grant: "policy" });
    expect(await sentOps(side, 3)).toEqual(["code_exec", "look", "code_exec"]);
  });

  it("keeps every call in the one line on a host that does not run a program beside it", async () => {
    const side = new Side();
    const hosts = await mac(side, false);
    start(hosts, work("turn-1"), PROGRAM);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), LOOK);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(side.calls().map((frame) => frame.op)).toEqual(["code_exec"]);
  });
});

describe("a read of a session beside the Mac's line", () => {
  const Send: HostCall = { op: "code_session_send", args: { session: "0a1b2c3d-0000-4000-8000-000000000001", folder: "~/a", text: "go" } };
  const Read: HostCall = { op: "code_session_read", args: { session: "0a1b2c3d-0000-4000-8000-000000000001", last: true } };

  it("goes out while a slow send holds the line, one read at a time, and a second send still waits for the first", async () => {
    const side = new Side();
    const hosts = await mac(side, true);
    start(hosts, work("turn-1"), Send);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), Read);
    expect(await sentOps(side, 2)).toEqual(["code_session_send", "code_session_read"]);
    start(hosts, work("turn-3"), Send);
    start(hosts, work("turn-4"), Read);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // the second read waits for the first read, the second send for the first send: each line is one at a time
    expect(side.calls().map((frame) => frame.op)).toEqual(["code_session_send", "code_session_read"]);
    const read = side.calls()[1];
    hosts.result("mac-a", { type: "host_result", callId: read?.callId ?? "", outcome: "done", text: "lines" });
    expect(await sentOps(side, 3)).toEqual(["code_session_send", "code_session_read", "code_session_read"]);
  });

  it("still goes out beside a slow send in an object that woke from hibernation, which holds the lines the host said when it connected", async () => {
    const side = new Side();
    const first = await mac(side, true);
    expect(first).toBeDefined();
    const kept = side.kept.get("mac-a");
    expect(kept).toMatchObject({ lines: true });
    // the object is rebuilt from what the connection kept (the socket's attachment): nothing but the details, as `connected` is given them
    const woke = new Hosts(side, [{ hostId: "mac-a", ...(kept as HostDetails) }]);
    start(woke, work("turn-1"), Send);
    await sentOps(side, 1);
    start(woke, work("turn-2"), Read);
    expect(await sentOps(side, 2)).toEqual(["code_session_send", "code_session_read"]);
  });

  it("stays in the one line on a host that does not run lines beside each other", async () => {
    const side = new Side();
    const hosts = await mac(side, false);
    start(hosts, work("turn-1"), Send);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), Read);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(side.calls().map((frame) => frame.op)).toEqual(["code_session_send"]);
  });
});

describe("the list of sessions beside the Mac's thread reads", () => {
  const Events: HostCall = { op: "code_events", args: { run: `r${"1".repeat(16)}`, after: 0 } };
  const List: HostCall = { op: "code_sessions", args: { limit: 50 } };

  it("goes out while a thread read is still out, so a slow read never makes the list busy", async () => {
    const side = new Side();
    const hosts = await mac(side, true);
    start(hosts, work("turn-1"), Events);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), List);
    expect(await sentOps(side, 2)).toEqual(["code_events", "code_sessions"]);
  });

  it("still holds a second thread read until the first is answered", async () => {
    const side = new Side();
    const hosts = await mac(side, true);
    start(hosts, work("turn-1"), Events);
    await sentOps(side, 1);
    start(hosts, work("turn-2"), Events);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(side.calls().map((frame) => frame.op)).toEqual(["code_events"]);
  });
});
