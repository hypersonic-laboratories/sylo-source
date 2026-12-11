import type { HostAnswer, HostCall } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { boxOps } from "@sylo/protocol/box/ops";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { classify, deviceHostOps, origins } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appOfCall,
  BOX_HOSTS,
  BUDGET_GRACE_MS,
  type ConnectedHost,
  DROP_BOUND_MS,
  DROPPED_LOG_MS,
  type HostDetails,
  Hosts,
  type HostsHost,
  MAC_HOSTS,
  MAX_UNLINKED_HOSTS,
  MAX_WAITING_CALLS,
  SLICE_ROOM_MS,
  type Work,
} from "./hosts.ts";

const SECRET_A = "a".repeat(43);
const SECRET_B = "b".repeat(43);
const SEARCH: HostCall = { op: "notes_search", args: { query: "milk", limit: 5 } };
const WRITE_LATER: HostCall = { op: "notes_add", args: { title: "Later", text: "bread" } };
const ADD: HostCall = { op: "notes_add", args: { title: "Groceries", text: "eggs, oat milk" } };
const SEND: HostCall = { op: "mail_send", args: { to: ["ana@example.com"], subject: "Lunch", body: "At one?" } };
const EVERY_OP = [...deviceHostOps];

/** The object's side as the hosts see it: storage, connections that record what they're sent, and the clock and keys a test sets. */
class FakeHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  /** How many times a call wrote to storage. */
  kvPuts = 0;
  readonly kv = {
    get: (key: string) => this.#kv.get(key),
    put: (key: string, value: unknown) => {
      this.kvPuts += 1;
      this.#kv.set(key, structuredClone(value));
    },
  };
  readonly open = new Set<string>();
  readonly sent = new Map<string, ToHostFrame[]>();
  readonly closes: [string, number][] = [];
  readonly remembered = new Map<string, HostDetails>();
  readonly logs: [string, Readonly<Record<string, string | number | boolean>>][] = [];
  changes = 0;
  connections = 0;
  keys: boolean = true;
  /** A stand-in digest that keeps its input, unless a test asks for the real one: it settles without a turn of the event loop. */
  realDigest: boolean = false;

  now(): number {
    return Date.now();
  }

  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return this.realDigest ? new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))) : bytes;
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
    this.sent.set(hostId, [...(this.sent.get(hostId) ?? []), decoded.frame]);
    return true;
  }

  close(hostId: string, code: number): void {
    this.open.delete(hostId);
    this.closes.push([hostId, code]);
  }

  remember(hostId: string, details: HostDetails): void {
    this.remembered.set(hostId, details);
  }

  changed(): void {
    this.changes += 1;
  }

  connected(): void {
    this.connections += 1;
  }

  keysHeld(): boolean {
    return this.keys;
  }

  log(event: string, fields: Readonly<Record<string, string | number | boolean>>): void {
    this.logs.push([event, fields]);
  }

  frames(hostId: string): ToHostFrame[] {
    return this.sent.get(hostId) ?? [];
  }

  calls(hostId: string): HostCallFrame[] {
    return this.frames(hostId).filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

function work(id = "turn-1", overrides: Partial<Work> = {}): Work & { readonly asked: boolean[] } {
  const asked: boolean[] = [];
  return { id, origin: "turn", sliceEndsAt: () => undefined, asking: (asking) => asked.push(asking), asked, ...overrides };
}

async function linked(host: FakeHost, hostId: string, label: string, ops: readonly string[] = EVERY_OP, secret = SECRET_A, hosts?: Hosts): Promise<Hosts> {
  const into = hosts ?? new Hosts(host);
  expect(await into.admit(hostId, secret, "macos")).toBe(true);
  host.open.add(hostId);
  into.connected(hostId, { state: "ready", ops, label });
  return into;
}

/** Lets the hosts take what was just asked of them: their digest and their queue settle in microtasks. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve();
  }
}

function signal(): AbortController {
  return new AbortController();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("linking hosts", () => {
  it("links a host on its first hello, trusted on first use, and takes it again only with the same secret", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(true);
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(true);
    expect(await hosts.admit("mac-a", SECRET_B, "macos")).toBe(false);
    expect(hosts.listed()).toEqual([{ hostId: "mac-a", platform: "macos", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
    // What it keeps is content-free: the id, a hash of the secret and times; never the secret.
    expect(JSON.stringify(host.kv.get("hosts"))).not.toContain(SECRET_A);
  });

  it("links at most 8 hosts", async () => {
    const hosts = new Hosts(new FakeHost());
    for (let n = 1; n <= 8; n++) {
      expect(await hosts.admit(`mac-${n}`, SECRET_A, "macos")).toBe(true);
    }
    expect(await hosts.admit("mac-9", SECRET_A, "macos")).toBe(false);
    expect(hosts.listed()).toHaveLength(8);
  });

  it("links a host a proof settled with no secret, which no secret then passes for, under the same limits", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    expect(hosts.admitProven("grant-a", "chrome")).toBe(true);
    expect(hosts.admitProven("grant-a", "chrome")).toBe(true);
    expect(hosts.listed()).toEqual([{ hostId: "grant-a", platform: "chrome", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
    expect(await hosts.admit("grant-a", SECRET_A, "chrome")).toBe(false);
    expect(await hosts.admit("grant-a", "", "chrome")).toBe(false);
    for (let n = 2; n <= 8; n++) {
      expect(hosts.admitProven(`grant-${n}`, "chrome")).toBe(true);
    }
    expect(hosts.admitProven("grant-9", "chrome")).toBe(false);
    expect(hosts.unlink("grant-a", "host")).toBe(true);
    expect(hosts.admitProven("grant-a", "chrome")).toBe(false);
  });

  it("admits a proof only onto a link that proof made: a Mac or a secret's link under the same id admits nothing", async () => {
    const hosts = new Hosts(new FakeHost());
    // A backend that linked the grant's id as a Mac host by trust on first use, before the extension's first proof.
    expect(await hosts.admit("grant-a", SECRET_A, "macos")).toBe(true);
    expect(hosts.admitProven("grant-a", "chrome")).toBe(false);
    expect(hosts.listed()).toEqual([{ hostId: "grant-a", platform: "macos", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
    // The same id linked for a chrome host by a secret is no proven link either.
    expect(await hosts.admit("grant-b", SECRET_A, "chrome")).toBe(true);
    expect(hosts.admitProven("grant-b", "chrome")).toBe(false);
    // A proven link still admits a later proof of its own platform, and no other platform's.
    expect(hosts.admitProven("grant-c", "chrome")).toBe(true);
    expect(hosts.admitProven("grant-c", "chrome")).toBe(true);
    expect(hosts.admitProven("grant-c", "macos")).toBe(false);
  });

  it("lists a connected browser online with its label, and no call goes to it: it is a host of its own kind", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    expect(hosts.admitProven("grant-a", "chrome")).toBe(true);
    host.open.add("grant-a");
    host.changes = 0;
    hosts.browserConnected("grant-a", "Chrome on Home Mac");
    expect(host.changes).toBe(1);
    expect(hosts.listed()).toEqual([
      { hostId: "grant-a", platform: "chrome", state: "ready", since: expect.any(Number), label: "Chrome on Home Mac", linkedAt: expect.any(Number) },
    ]);
    // Nothing a Mac's call, a choice of Mac or the one online host takes is this browser.
    expect(hosts.reachable("w1")).toBe(false);
    expect(await hosts.hands(work()).macs()).toEqual([]);
    await expect(hosts.hands(work()).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(host.sent.get("grant-a") ?? []).toEqual([]);
    hosts.browserClosed("grant-a");
    expect(hosts.listed()).toEqual([{ hostId: "grant-a", platform: "chrome", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
    expect(host.changes).toBe(2);
    hosts.browserClosed("grant-a");
    expect(host.changes).toBe(2);
  });

  it("lists only a linked chrome browser online, and drops it with its link", () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    hosts.browserConnected("nobody", "Chrome on X");
    expect(hosts.listed()).toEqual([]);
    hosts.admitProven("grant-a", "chrome");
    hosts.browserConnected("grant-a", undefined, { since: 5 });
    expect(hosts.listed()[0]).toMatchObject({ state: "ready", since: 5 });
    expect(hosts.listed()[0]).not.toHaveProperty("label");
    hosts.unlink("grant-a", "host");
    expect(hosts.listed()).toEqual([]);
  });

  it("lists the computer a host or a browser says it runs on, kept with its link so an offline host lists it too (rule 825)", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    expect(hosts.listed()[0]).not.toHaveProperty("machine");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac", machine: "machine-1" });
    expect(hosts.listed()).toEqual([expect.objectContaining({ hostId: "mac-a", state: "ready", machine: "machine-1" })]);
    hosts.admitProven("grant-a", "chrome");
    hosts.browserConnected("grant-a", "Chrome on Kitchen Mac", { machine: "machine-1" });
    expect(hosts.listed().map((each) => [each.hostId, each.machine])).toEqual([
      ["mac-a", "machine-1"],
      ["grant-a", "machine-1"],
    ]);
    hosts.closed("mac-a");
    hosts.browserClosed("grant-a");
    expect(hosts.listed()).toEqual([
      expect.objectContaining({ hostId: "mac-a", state: "offline", machine: "machine-1" }),
      expect.objectContaining({ hostId: "grant-a", state: "offline", machine: "machine-1" }),
    ]);
    // A new object finds the links in storage and lists them the same.
    expect(new Hosts(host).listed().map((each) => each.machine)).toEqual(["machine-1", "machine-1"]);
  });

  it("takes the latest machine a host reports, keeps it when a later hello says none, and lists what each host says even when two share one", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Study Mac", EVERY_OP, SECRET_B, hosts);
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac", machine: "machine-1" });
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac", machine: "machine-2" });
    hosts.connected("mac-b", { state: "ready", ops: EVERY_OP, label: "Study Mac", machine: "machine-2" });
    expect(hosts.listed().map((each) => [each.hostId, each.machine])).toEqual([
      ["mac-a", "machine-2"],
      ["mac-b", "machine-2"],
    ]);
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(hosts.listed()[0]?.machine).toBe("machine-2");
    // It is a stored id and never a log field.
    expect(JSON.stringify(host.logs)).not.toContain("machine-");
    hosts.unlink("mac-a", "client");
    expect(hosts.listed().map((each) => each.hostId)).toEqual(["mac-b"]);
  });

  it("says nothing of a machine for a browser that reports none, and for a link stored with an id that is not one", () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    hosts.admitProven("grant-a", "chrome");
    hosts.browserConnected("grant-a", "Chrome");
    expect(hosts.listed()[0]).not.toHaveProperty("machine");
    const stored = host.kv.get("hosts") as object[];
    host.kv.put("hosts", [{ ...stored[0], machine: "not an id!" }]);
    expect(new Hosts(host).listed()[0]).not.toHaveProperty("machine");
  });

  it("keeps a link's platform: an id linked as one platform never passes as another, with its right secret", async () => {
    const hosts = new Hosts(new FakeHost());
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(true);
    expect(await hosts.admit("mac-a", SECRET_A, "chrome")).toBe(false);
    expect(await hosts.admit("chrome-a", SECRET_A, "chrome")).toBe(true);
    expect(await hosts.admit("chrome-a", SECRET_A, "macos")).toBe(false);
    expect(await hosts.admit("chrome-a", SECRET_A, "chrome")).toBe(true);
  });

  it("links a Windows PC as a Mac is linked, reads its link back as a PC's, and reaches it as one of the person's computers", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    expect(await hosts.admit("pc-a", SECRET_A, "windows")).toBe(true);
    expect(await hosts.admit("pc-a", SECRET_A, "macos")).toBe(false);
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(true);
    expect(await hosts.admit("mac-a", SECRET_A, "windows")).toBe(false);
    // An object woken later reads the link from storage as it was written, its platform kept.
    const woken = new Hosts(host);
    expect(woken.listed()).toEqual([
      { hostId: "pc-a", platform: "windows", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) },
      { hostId: "mac-a", platform: "macos", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) },
    ]);
    expect(await woken.admit("pc-a", SECRET_A, "windows")).toBe(true);
    expect(await woken.admit("pc-a", SECRET_A, "chrome")).toBe(false);
    host.open.add("pc-a");
    woken.connected("pc-a", { state: "ready", ops: ["notes_search"], label: "Den PC" });
    expect(await woken.hands(work()).macs()).toEqual([
      expect.objectContaining({ name: "Den PC", state: "ready", ops: ["notes_search"] }),
      expect.objectContaining({ state: "offline" }),
    ]);
    // The one computer online takes a call that names none, as the one Mac online does.
    const answer = woken.hands(work()).call(SEARCH, { signal: signal().signal });
    await settle();
    expect(host.calls("pc-a").map((call) => call.op)).toEqual(["notes_search"]);
    woken.result("pc-a", { type: "host_result", callId: host.calls("pc-a")[0]?.callId ?? "", outcome: "done", text: "Milk" });
    expect(await answer).toMatchObject({ outcome: "done", text: "Milk" });
  });

  it("links no new host by trust when told first use is not allowed, and still admits one already linked", async () => {
    const hosts = new Hosts(new FakeHost());
    expect(await hosts.admit("chrome-a", SECRET_A, "chrome", { firstUse: false })).toBe(false);
    expect(hosts.listed()).toEqual([]);
    expect(await hosts.admit("chrome-a", SECRET_A, "chrome")).toBe(true);
    expect(await hosts.admit("chrome-a", SECRET_A, "chrome", { firstUse: false })).toBe(true);
    expect(await hosts.admit("chrome-a", SECRET_B, "chrome", { firstUse: false })).toBe(false);
  });

  it("keeps an unlinked host's id, so it never links again by reconnecting, even with its secret", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    expect(hosts.unlink("mac-a", "client")).toBe(true);
    expect(host.closes).toEqual([["mac-a", 1000]]);
    expect(hosts.listed()).toEqual([]);
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(false);
    expect(hosts.unlink("mac-a", "client")).toBe(false);
    expect(host.logs).toContainEqual(["host.link", { result: "refused", reason: "unlinked" }]);
  });

  it("links no new host once it keeps 4096 unlinked ids, so none of them ever links again by trust", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    expect(await hosts.admit("mac-kept", SECRET_A, "macos")).toBe(true);
    for (let n = 0; n < MAX_UNLINKED_HOSTS; n++) {
      expect(await hosts.admit(`gone-${n}`, SECRET_A, "macos")).toBe(true);
      expect(hosts.unlink(`gone-${n}`, "host")).toBe(true);
    }
    expect(MAX_UNLINKED_HOSTS).toBe(4096);
    expect(await hosts.admit("mac-new", SECRET_A, "macos")).toBe(false);
    expect(host.logs.at(-1)).toEqual(["host.link", { result: "refused", reason: "unlinked_full" }]);
    // A host still linked comes back as before, and unlinking it still keeps its id, without letting the oldest go.
    expect(await hosts.admit("mac-kept", SECRET_A, "macos")).toBe(true);
    expect(hosts.unlink("mac-kept", "client")).toBe(true);
    for (const hostId of ["mac-kept", "gone-0", `gone-${MAX_UNLINKED_HOSTS - 1}`]) {
      expect(await hosts.admit(hostId, SECRET_A, "macos")).toBe(false);
    }
  });

  it("lists a host's label only while it's online, and what app it's working in during a call", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    expect(hosts.listed()).toEqual([expect.objectContaining({ state: "ready", label: "Kitchen Mac" })]);
    const answer = hosts.hands(work()).call(ADD, { signal: signal().signal });
    await settle();
    expect(hosts.listed()).toEqual([expect.objectContaining({ acting: "notes" })]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "Added.", grant: "policy" });
    await answer;
    expect(hosts.listed()[0]).not.toHaveProperty("acting");
    hosts.closed("mac-a");
    expect(hosts.listed()).toEqual([{ hostId: "mac-a", platform: "macos", state: "offline", since: expect.any(Number), linkedAt: expect.any(Number) }]);
  });

  it("finds the hosts whose connections stayed open as it wakes, with their labels, and closes one no longer linked", async () => {
    const host = new FakeHost();
    await linked(host, "mac-a", "Kitchen Mac", ["notes_search"]);
    expect(host.remembered.get("mac-a")).toMatchObject({ label: "Kitchen Mac" });
    const since = Date.now() - 1000;
    const woken: ConnectedHost[] = [
      { hostId: "mac-a", state: "ready", ops: ["notes_search", "not_an_op"], since, label: "Kitchen Mac" },
      { hostId: "mac-gone", state: "ready", ops: [], since },
    ];
    const hosts = new Hosts(host, woken);
    expect(hosts.listed()).toEqual([{ hostId: "mac-a", platform: "macos", state: "ready", since, linkedAt: expect.any(Number), label: "Kitchen Mac" }]);
    expect(host.closes).toEqual([["mac-gone", 1008]]);
    expect(await hosts.hands(work()).macs()).toEqual([{ name: "Kitchen Mac", state: "ready", since, ops: ["notes_search"], chosen: false }]);
    hosts.status("mac-a", { state: "ready", label: "Kitchen" });
    expect(hosts.listed()[0]).toMatchObject({ label: "Kitchen", since });
    expect(host.remembered.get("mac-a")).toMatchObject({ label: "Kitchen" });
  });

  it("chooses a Mac by name as soon as it wakes, while every linked Mac is online", async () => {
    const host = new FakeHost();
    const before = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, before);
    const woken = new Hosts(host, [
      { hostId: "mac-a", state: "ready", ops: EVERY_OP, since: 0, label: "Kitchen Mac" },
      { hostId: "mac-b", state: "ready", ops: EVERY_OP, since: 0, label: "Studio Mac" },
    ]);
    expect(await woken.hands(work()).use("Studio Mac")).toMatchObject({ name: "Studio Mac", chosen: true });
    expect(woken.listed().map((listed) => listed.label)).toEqual(["Kitchen Mac", "Studio Mac"]);
  });
});

describe("routing a call", () => {
  it("refuses with not_connected when no Mac is online, and sends nothing", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    await expect(hosts.hands(work()).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
  });

  it("refuses with several_macs when two are online and the work chose neither", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    await expect(hosts.hands(work()).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "several_macs" } });
    expect(host.calls("mac-a")).toEqual([]);
    expect(host.calls("mac-b")).toEqual([]);
  });

  it("sends to the Mac the work chose by name, for that work only, and never swaps it for another once it's offline", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    const turn = hosts.hands(work("turn-1"));
    expect(await turn.use("  studio MAC ")).toMatchObject({ name: "Studio Mac", chosen: true });
    void turn.call(SEARCH, { signal: signal().signal });
    await settle();
    expect(host.calls("mac-b")).toHaveLength(1);
    await expect(hosts.hands(work("turn-2")).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "several_macs" } });
    hosts.closed("mac-b");
    await expect(turn.call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(host.calls("mac-a")).toEqual([]);
  });

  it("keeps a work's choice across a restart", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    await hosts.hands(work("run-1")).use("Studio Mac");
    hosts.closed("mac-b");
    const restarted = new Hosts(host, [{ hostId: "mac-a", state: "ready", ops: EVERY_OP, since: 0 }]);
    await expect(restarted.hands(work("run-1")).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(restarted.reachable("run-1")).toBe(false);
    expect(restarted.reachable("run-2")).toBe(true);
  });

  it("refuses use with not_found for a name no Mac online has, and several_macs for one two have", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Mac");
    const turn = hosts.hands(work());
    await expect(turn.use("Studio Mac")).rejects.toMatchObject({ error: { code: "not_found" } });
    await linked(host, "mac-b", "mac", EVERY_OP, SECRET_B, hosts);
    await expect(turn.use("Mac")).rejects.toMatchObject({ error: { code: "several_macs" } });
  });

  it("never chooses by a name another linked Mac goes by, went by while away, or may go by: no Mac takes the name of one that's away", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    hosts.status("mac-b", { state: "ready", label: "kitchen mac" });
    await expect(hosts.hands(work()).use("Kitchen Mac")).rejects.toMatchObject({ error: { code: "several_macs" } });
    // Woken, your Sylo doesn't know the name of a Mac that's away: it may be this one.
    const woken = new Hosts(host, [{ hostId: "mac-b", state: "ready", ops: EVERY_OP, since: 0 }]);
    woken.status("mac-b", { state: "ready", label: "Kitchen Mac" });
    await expect(woken.hands(work()).use("Kitchen Mac")).rejects.toMatchObject({ error: { code: "several_macs" } });
    expect(host.kv.get("hostChoices")).toBeUndefined();
    // Once the Mac that was away says its own name, the name is one Mac's alone again.
    host.open.add("mac-a");
    woken.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Office Mac" });
    expect(await woken.hands(work()).use("Kitchen Mac")).toMatchObject({ name: "Kitchen Mac", chosen: true });
    // A Mac that's unlinked has no name to share.
    woken.unlink("mac-a", "client");
    expect(await woken.hands(work("turn-2")).use("Kitchen Mac")).toMatchObject({ name: "Kitchen Mac", chosen: true });
  });

  it("lists every linked Mac, online ones first, with the work's choice", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    await linked(host, "mac-old", "Old Mac", EVERY_OP, SECRET_A, hosts);
    host.open.delete("mac-old");
    hosts.closed("mac-old");
    await linked(host, "mac-a", "Kitchen Mac", ["notes_search"], SECRET_A, hosts);
    const turn = hosts.hands(work());
    await turn.use("Kitchen Mac");
    expect(await turn.macs()).toEqual([
      { name: "Kitchen Mac", state: "ready", since: expect.any(Number), ops: ["notes_search"], chosen: true },
      { state: "offline", since: expect.any(Number), ops: [], chosen: false },
    ]);
  });
});

describe("a call to a named host", () => {
  const Events: HostCall = { op: "code_events", args: { run: "r00000000000000aa", after: 0 } };

  it("goes to that host whatever several are online, with the usual checks, and never to another", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    const answer = hosts.callOn("mac-b", work("remote-1"), Events, { signal: signal().signal });
    await settle();
    expect(host.calls("mac-a")).toEqual([]);
    const [call] = host.calls("mac-b");
    expect(call).toMatchObject({ op: "code_events", work: "remote-1", origin: "turn" });
    hosts.result("mac-b", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "The run is working" });
    expect(await answer).toEqual({ outcome: "done", text: "The run is working" });
    expect(hosts.opsOf("mac-b")?.has("code_events")).toBe(true);
    expect(hosts.opsOf("nobody")).toBeUndefined();
  });

  it("refuses an op the host didn't list and arguments that fail, and is not_connected for a host that isn't online", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac", ["status"]);
    expect(await hosts.callOn("mac-a", work("remote-1"), Events, { signal: signal().signal })).toEqual({ outcome: "refused", code: "unsupported" });
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    expect(await hosts.callOn("mac-b", work("remote-2"), { op: "code_events", args: { run: "nope" } }, { signal: signal().signal })).toEqual({
      outcome: "refused",
      code: "invalid_args",
    });
    hosts.closed("mac-b");
    await expect(hosts.callOn("mac-b", work("remote-3"), Events, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(host.calls("mac-b")).toEqual([]);
  });

  it("takes a call made first ahead of the ones still waiting, and past the waiting cap", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const polls = Array.from({ length: MAX_WAITING_CALLS + 1 }, (_, n) =>
      hosts.callOn("mac-a", work(`remote-${n}`), Events, { signal: signal().signal }).catch((error: unknown) => error),
    );
    await settle();
    // one call is out and the line holds the cap: a further one is refused, a first one is not
    const over = hosts.callOn("mac-a", work("remote-over"), Events, { signal: signal().signal });
    await expect(over).rejects.toMatchObject({ error: { code: "limit_reached" } });
    void hosts.callOn("mac-a", work("remote-yes"), { op: "code_events", args: { run: "r00000000000000bb", after: 0 } }, { signal: signal().signal }, true);
    await settle();
    const [out] = host.calls("mac-a");
    hosts.result("mac-a", { type: "host_result", callId: out?.callId ?? "", outcome: "done", text: "x" });
    await settle();
    // the call sent after the one that was out is the first one's, not the oldest waiting
    expect(host.calls("mac-a")[1]).toMatchObject({ work: "remote-yes" });
    void polls;
  });

  it("does not count the calls made first in the host's minute: a long run of them leaves its other calls through", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    for (let n = 0; n < 400; n++) {
      const sent = hosts.callOn("mac-a", work(`remote-first-${n}`), Events, { signal: signal().signal }, true);
      await settle();
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[n]?.callId ?? "", outcome: "done", text: "x" });
      await sent;
      hosts.ended(`remote-first-${n}`);
    }
    const after = hosts.callOn("mac-a", work("remote-after"), Events, { signal: signal().signal });
    await settle();
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a").at(-1)?.callId ?? "", outcome: "done", text: "x" });
    await expect(after).resolves.toMatchObject({ outcome: "done" });
  });

  it("counts no call of a Mac: a picture of a hundred and fifty parts and 400 reads around it all go through", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const reading = work("remote-picture");
    for (let n = 0; n < 150; n++) {
      const part = hosts.callOn("mac-a", reading, Events, { signal: signal().signal });
      await settle();
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[n]?.callId ?? "", outcome: "done", text: "x" });
      await part;
    }
    for (let n = 150; n < 550; n++) {
      const read = hosts.callOn("mac-a", work(`remote-${n}`), Events, { signal: signal().signal });
      await settle();
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[n]?.callId ?? "", outcome: "done", text: "x" });
      await expect(read).resolves.toMatchObject({ outcome: "done" });
      hosts.ended(`remote-${n}`);
    }
  });

  it("still holds a policy that names a cap, as the box's does: the work's calls stop at it and another work's go on", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host, [], { ...MAC_HOSTS, maxCallsPerWork: 3 });
    expect(await hosts.admit("mac-a", SECRET_A, "macos")).toBe(true);
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    const answerOne = async (id: string): Promise<void> => {
      const answer = hosts.hands(work(id)).call(SEARCH, { signal: signal().signal });
      await settle();
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a").at(-1)?.callId ?? "", outcome: "done", text: "found" });
      await answer;
    };
    for (let n = 0; n < 3; n++) {
      await answerOne("capped");
    }
    await expect(hosts.hands(work("capped")).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "limit_reached" } });
    await answerOne("other");
  });

  it("is never sent without the keys, and counts against its work's cap like any call", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    host.keys = false;
    await expect(hosts.callOn("mac-a", work("remote-1"), Events, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(host.calls("mac-a")).toEqual([]);
  });
});

// An op the table marks person-only is the person's own word: a model, a routine and a companion have no way to ask for it, whatever name they build.
describe("an op that is the person's own word", () => {
  const personOnly = deviceHostOps.filter((op) => classify(op)?.personOnly === true);
  const argsOf: Record<string, HostCall["args"]> = {
    code_setup: { do: "look" },
    code_peer_allow: { confirmed: "passkey" },
    code_session_release: { session: "0a1b2c3d-0000-4000-8000-000000000001", folder: "~/Developer/app" },
    code_session_type: { session: "0a1b2c3d-0000-4000-8000-000000000001", folder: "~/Developer/app", text: "Also run the linter." },
    code_session_attach: {
      session: "0a1b2c3d-0000-4000-8000-000000000001",
      folder: "~/Developer/app",
      attach: "pic_1-A",
      kind: "text",
      name: "n.txt",
      part: 1,
      parts: 1,
      total: 1,
      data: "eA",
    },
  };
  const asks = (op: string): HostCall => ({ op, args: argsOf[op] ?? {} });

  it("is marked in the table for the op that changes what the person's coding program loads, the one that types the person's words into a session, the one that holds their files for it and the passkey-confirmed one that lets other sessions' messages in, the one that ends the program running a session for a move, and for no other", () => {
    expect([...personOnly].sort()).toEqual(["code_peer_allow", "code_session_attach", "code_session_release", "code_session_type", "code_setup"]);
  });

  it("is placed for no work that is not a frame the person sent, whatever its origin and however the op's name was built", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    // a name the model composes at run time is the same name to the table: nothing reads the source for it
    for (const op of personOnly) {
      const built = ["code", ...op.split("_").slice(1)].join("_");
      for (const origin of origins) {
        for (const via of ["call", "callOn"] as const) {
          const request = asks(built);
          const problem = work(`model-${op}-${origin}-${via}`, { origin });
          const answer =
            via === "call" ? hosts.call(problem, request, { signal: signal().signal }) : hosts.callOn("mac-a", problem, request, { signal: signal().signal });
          expect(await answer, `${op} ${origin} ${via}`).toEqual({ outcome: "refused", code: "not_allowed" });
        }
      }
    }
    expect(host.calls("mac-a")).toEqual([]);
    expect(host.logs.filter(([event]) => event === "host.call").every(([, fields]) => fields.code === "not_allowed")).toBe(true);
  });

  it("is refused before the host's list is read, so an unlisted op is no oracle for a model", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac", ["status"]);
    for (const op of personOnly) {
      expect(await hosts.callOn("mac-a", work("model-1"), asks(op), { signal: signal().signal })).toEqual({ outcome: "refused", code: "not_allowed" });
      expect(await hosts.callOn("mac-a", work("person-1", { person: true }), asks(op), { signal: signal().signal })).toEqual({
        outcome: "refused",
        code: "unsupported",
      });
    }
  });

  // Lab's words to a session (`Work.typesWords`): the one op it lifts is `code_session_type`; every other person-only op is still refused it.
  it("lets lab's typed words through as `code_session_type` alone, and no other person-only op", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    for (const op of personOnly.filter((each) => each !== "code_session_type")) {
      expect(await hosts.callOn("mac-a", work(`lab-${op}`, { typesWords: true }), asks(op), { signal: signal().signal }), op).toEqual({
        outcome: "refused",
        code: "not_allowed",
      });
    }
    expect(host.calls("mac-a")).toEqual([]);
    const answer = hosts.callOn("mac-a", work("lab-type", { typesWords: true }), asks("code_session_type"), { signal: signal().signal });
    await settle();
    const call = host.calls("mac-a").at(-1);
    expect(call).toMatchObject({ op: "code_session_type", work: "lab-type" });
    hosts.result("mac-a", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Sent.", grant: "policy" });
    expect(await answer).toEqual({ outcome: "done", text: "Sent.", grant: "policy" });
  });

  it("goes to the host for work that is a frame the person sent, with the origin the work says", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    for (const op of personOnly) {
      const answer = hosts.callOn("mac-a", work(`person-${op}`, { person: true }), asks(op), { signal: signal().signal });
      await settle();
      const call = host.calls("mac-a").at(-1);
      expect(call).toMatchObject({ op, work: `person-${op}`, origin: "turn" });
      hosts.result("mac-a", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Remote setup: ready", grant: "policy" });
      expect(await answer).toEqual({ outcome: "done", text: "Remote setup: ready", grant: "policy" });
    }
  });
});

describe("a call", () => {
  it("checks its op and arguments before sending: an op the Mac didn't list is unsupported, bad arguments invalid_args", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac", ["notes_search"]);
    const hands = hosts.hands(work());
    expect(await hands.call(ADD, { signal: signal().signal })).toEqual({ outcome: "refused", code: "unsupported" });
    expect(await hands.call({ op: "rm_rf", args: {} }, { signal: signal().signal })).toEqual({ outcome: "refused", code: "unsupported" });
    expect(await hands.call({ op: "notes_search", args: { query: "milk" } }, { signal: signal().signal })).toEqual({
      outcome: "refused",
      code: "invalid_args",
    });
    const inherited: HostCall["args"] = JSON.parse('{"query":"milk","limit":5,"__proto__":"x"}');
    expect(await hands.call({ op: "notes_search", args: inherited }, { signal: signal().signal })).toEqual({ outcome: "refused", code: "invalid_args" });
    expect(host.calls("mac-a")).toEqual([]);
    expect(host.logs.filter(([event]) => event === "host.call").map(([, fields]) => fields.op)).toEqual([
      "notes_add",
      "unknown",
      "notes_search",
      "notes_search",
    ]);
  });

  it("goes out with its budget, origin and work, and comes back with the Mac's answer", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const answer = hosts.hands(work("run-7", { origin: "task" })).call(SEARCH, { signal: signal().signal });
    await settle();
    const [call] = host.calls("mac-a");
    expect(call).toEqual({
      type: "host_call",
      callId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
      op: "notes_search",
      args: SEARCH.args,
      budgetMs: 630_000,
      origin: "task",
      work: "run-7",
    });
    hosts.result("mac-a", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "3 notes" });
    expect(await answer).toEqual({ outcome: "done", text: "3 notes" });
  });

  it("names a call after its key, so a resumed run makes the same call, and a second call with that key joins the first", async () => {
    const host = new FakeHost();
    host.realDigest = true;
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const first = hands.call(SEARCH, { signal: signal().signal, key: "turn-1:3:0" });
    const second = hands.call(SEARCH, { signal: signal().signal, key: "turn-1:3:0" });
    await vi.waitFor(() => expect(host.calls("mac-a")).toHaveLength(1));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(new TextEncoder().encode("turn-1:3:0"))));
    expect(host.calls("mac-a")[0]?.callId).toBe(encodeBase64url(digest));
    hosts.result("mac-a", { type: "host_result", callId: encodeBase64url(digest), outcome: "done", text: "found" });
    expect(await first).toEqual({ outcome: "done", text: "found" });
    expect(await second).toEqual({ outcome: "done", text: "found" });
    expect(host.calls("mac-a")).toHaveLength(1);
  });

  it("is lowered to end 60 seconds before its slice, and isn't sent with less than a second", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const endsAt = Date.now() + SLICE_ROOM_MS + 20_000;
    const lowered = hosts.hands(work("turn-1", { sliceEndsAt: () => endsAt })).call(SEARCH, { signal: signal().signal });
    await settle();
    expect(host.calls("mac-a")[0]?.budgetMs).toBeLessThanOrEqual(20_000);
    expect(host.calls("mac-a")[0]?.budgetMs).toBeGreaterThan(15_000);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "found" });
    await lowered;
    const late = await hosts.hands(work("turn-2", { sliceEndsAt: () => Date.now() + SLICE_ROOM_MS + 500 })).call(SEARCH, { signal: signal().signal });
    expect(late).toEqual({ outcome: "refused", code: "budget" });
    expect(host.calls("mac-a")).toHaveLength(1);
  });

  it("is never sent while the keys aren't held: a sealed Sylo without keys calls no host", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    host.keys = false;
    await expect(hosts.hands(work()).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "unavailable" } });
    host.keys = true;
    const first = hosts.hands(work()).call(SEARCH, { signal: signal().signal });
    const waiting = hosts.hands(work()).call(SEARCH, { signal: signal().signal });
    await settle();
    // The keys go while a call waits its turn: it never goes out.
    host.keys = false;
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "found" });
    await first;
    await expect(waiting).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(host.calls("mac-a")).toHaveLength(1);
  });
});

describe("one call at a time to each host", () => {
  it("sends the next only once the host answered the one before, in the order they were made", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const turn = hosts.hands(work("turn-1"));
    const run = hosts.hands(work("run-1", { origin: "task" }));
    const first = turn.call(SEARCH, { signal: signal().signal });
    const second = run.call(ADD, { signal: signal().signal });
    await settle();
    expect(host.calls("mac-a").map((call) => call.op)).toEqual(["notes_search"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "3 notes" });
    await first;
    expect(host.calls("mac-a").map((call) => call.op)).toEqual(["notes_search", "notes_add"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "refused", code: "not_allowed" });
    expect(await second).toEqual({ outcome: "refused", code: "not_allowed" });
  });

  it("tells a call, once, when it goes out: not while it waits its turn", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const sent: string[] = [];
    const turn = hosts.hands(work("turn-1"));
    const run = hosts.hands(work("run-1", { origin: "task" }));
    const first = turn.call(SEARCH, { signal: signal().signal, sent: () => sent.push("first") });
    const second = run.call(ADD, { signal: signal().signal, sent: () => sent.push("second") });
    await settle();
    expect(sent).toEqual(["first"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "3 notes" });
    await first;
    expect(sent).toEqual(["first", "second"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "ok" });
    await second;
    expect(sent).toEqual(["first", "second"]);
  });

  it("doesn't send a call whose op the Mac stopped listing while the call waited", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const first = hands.call(SEARCH, { signal: signal().signal });
    const waiting = hands.call(ADD, { signal: signal().signal });
    await settle();
    hosts.status("mac-a", { state: "ready", ops: ["notes_search"] });
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "3 notes" });
    await first;
    expect(host.calls("mac-a").map((call) => call.op)).toEqual(["notes_search"]);
    expect(await waiting).toEqual({ outcome: "refused", code: "unsupported" });
  });

  it("keeps at most MAX_WAITING_CALLS calls waiting behind the one out", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    for (let n = 0; n <= MAX_WAITING_CALLS; n++) {
      void hands.call(SEARCH, { signal: signal().signal });
    }
    await settle();
    await expect(hands.call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "limit_reached" } });
  });

  it("keeps at most MAX_WAITING_CALLS waiting when one step makes many calls at once", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const refused: string[] = [];
    for (let n = 0; n < MAX_WAITING_CALLS + 24; n++) {
      hands.call(SEARCH, { signal: signal().signal }).catch((error: unknown) => refused.push((error as { error: { code: string } }).error.code));
    }
    await settle();
    expect(host.calls("mac-a")).toHaveLength(1);
    expect(refused).toEqual(Array.from({ length: MAX_WAITING_CALLS + 24 - 1 - MAX_WAITING_CALLS }, () => "limit_reached"));
  });

  it("refuses no call for a count: 2,000 answered calls in a minute from one work, with no write to storage for any of them", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 11, 9, 0, 0), toFake: ["Date"] });
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const before = host.kvPuts;
    for (let n = 0; n < 2_000; n++) {
      const answer = hands.call(SEARCH, { signal: signal().signal });
      await settle();
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a").at(-1)?.callId ?? "", outcome: "done", text: "found" });
      await expect(answer).resolves.toEqual({ outcome: "done", text: "found" });
    }
    expect(host.kvPuts).toBe(before);
  });
});

describe("a call out on a connection that has closed", () => {
  /** A Mac that restarted: its call went out, the connection dropped, and it linked again with nothing in its line. */
  async function restarted(host: FakeHost): Promise<{ hosts: Hosts; lost: Promise<HostAnswer>; lostId: string }> {
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const lost = hosts.hands(work("turn-1")).call(ADD, { signal: signal().signal });
    await settle();
    const lostId = host.calls("mac-a")[0]?.callId ?? "";
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    return { hosts, lost, lostId };
  }

  it("leaves its host's line at once, so the next call goes out without waiting for the one the restarted Mac will never answer", async () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const { hosts } = await restarted(host);
    const sent: string[] = [];
    const next = hosts.hands(work("turn-2")).call(SEARCH, { signal: signal().signal, sent: () => sent.push("search") });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["search"]);
    expect(host.calls("mac-a").map((call) => call.op)).toEqual(["notes_add", "notes_search"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "No notes" });
    expect(await next).toEqual({ outcome: "done", text: "No notes" });
  });

  it("is still awaited: a result the Mac sends after its next hello answers it, and does not take the line from the call that went after it", async () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const { hosts, lost, lostId } = await restarted(host);
    const next = hosts.hands(work("turn-2")).call(SEARCH, { signal: signal().signal });
    const behind = hosts.hands(work("turn-3")).call(ADD, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls("mac-a")).toHaveLength(2);
    hosts.result("mac-a", { type: "host_result", callId: lostId, outcome: "done", text: "Added.", grant: "asked" });
    expect(await lost).toEqual({ outcome: "done", text: "Added.", grant: "asked" });
    // The late result ended the lost call, not the next call's turn: the one behind it still waits for it.
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls("mac-a")).toHaveLength(2);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "No notes" });
    expect(await next).toEqual({ outcome: "done", text: "No notes" });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.calls("mac-a").map((call) => call.op)).toEqual(["notes_add", "notes_search", "notes_add"]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[2]?.callId ?? "", outcome: "done", text: "Added.", grant: "policy" });
    await behind;
  });

  it("marked untilReconnect, ends as one that may have run at the next hello, and its later result is dropped; unmarked, it is still awaited", async () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const relink = (): void => {
      host.open.delete("mac-a");
      hosts.closed("mac-a");
      host.open.add("mac-a");
      hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    };
    const plain = hosts.callOn("mac-a", work("turn-1"), WRITE_LATER, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync(0);
    relink();
    // the unmarked call is orphaned and still waited for; the marked one goes out at once on the new connection
    const until = hosts.callOn("mac-a", work("turn-2"), ADD, { signal: signal().signal, untilReconnect: true });
    await vi.advanceTimersByTimeAsync(0);
    const [plainCall, untilCall] = host.calls("mac-a");
    expect([plainCall?.op, untilCall?.op]).toEqual(["notes_add", "notes_add"]);
    let plainDone = false;
    void plain.then(() => {
      plainDone = true;
    });
    relink();
    expect(await until).toEqual({ outcome: "failed", code: "failed" });
    await vi.advanceTimersByTimeAsync(0);
    expect(plainDone).toBe(false);
    expect(hosts.listed()[0]?.acting).toBeUndefined();
    // what the Mac sends for the ended call later is dropped, and the call that was not marked is answered by its late result
    hosts.result("mac-a", { type: "host_result", callId: untilCall?.callId ?? "", outcome: "done", text: "Added.", grant: "policy" });
    hosts.result("mac-a", { type: "host_result", callId: plainCall?.callId ?? "", outcome: "done", text: "No notes", grant: "policy" });
    expect(await plain).toEqual({ outcome: "done", text: "No notes", grant: "policy" });
    expect(host.logs.filter(([, fields]) => fields.result === "reconnected")).toHaveLength(1);
  });

  describe("a call out as the Mac's connection drops", () => {
    const drop = (host: FakeHost, hosts: Hosts): void => {
      host.open.delete("mac-a");
      hosts.closed("mac-a");
    };
    const back = (host: FakeHost, hosts: Hosts): void => {
      host.open.add("mac-a");
      hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    };

    it("a look is sent once more under a new id when the Mac is back, and the old id's late result is dropped", async () => {
      vi.useFakeTimers();
      const host = new FakeHost();
      const hosts = await linked(host, "mac-a", "Kitchen Mac");
      const look = hosts.callOn("mac-a", work("turn-1"), SEARCH, { signal: signal().signal });
      await vi.advanceTimersByTimeAsync(0);
      const first = host.calls("mac-a")[0];
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(5_000);
      back(host, hosts);
      await vi.advanceTimersByTimeAsync(0);
      const sent = host.calls("mac-a");
      expect(sent.map((call) => call.op)).toEqual(["notes_search", "notes_search"]);
      expect(sent[1]?.callId).not.toBe(first?.callId);
      hosts.result("mac-a", { type: "host_result", callId: first?.callId ?? "", outcome: "done", text: "stale" });
      hosts.result("mac-a", { type: "host_result", callId: sent[1]?.callId ?? "", outcome: "done", text: "No notes" });
      expect(await look).toEqual({ outcome: "done", text: "No notes" });
    });

    it("a look is sent only once more: a second drop answers not connected at the bound", async () => {
      vi.useFakeTimers();
      const host = new FakeHost();
      const hosts = await linked(host, "mac-a", "Kitchen Mac");
      const look = hosts.callOn("mac-a", work("turn-1"), SEARCH, { signal: signal().signal });
      const settled = look.then(
        () => "answered",
        (error: unknown) => (error as { error?: { code?: string } }).error?.code,
      );
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      back(host, hosts);
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      back(host, hosts);
      await vi.advanceTimersByTimeAsync(0);
      expect(host.calls("mac-a")).toHaveLength(2);
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(DROP_BOUND_MS);
      expect(await settled).toBe("not_connected");
    });

    it("a look with the Mac gone for the bound answers not connected instead of waiting for its budget", async () => {
      vi.useFakeTimers();
      const host = new FakeHost();
      const hosts = await linked(host, "mac-a", "Kitchen Mac");
      const look = hosts.callOn("mac-a", work("turn-1"), SEARCH, { signal: signal().signal });
      const settled = look.then(
        () => "answered",
        (error: unknown) => (error as { error?: { code?: string } }).error?.code,
      );
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(DROP_BOUND_MS - 1);
      expect(host.logs.filter(([, fields]) => fields.result === "away")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe("not_connected");
      expect(host.logs.filter(([, fields]) => fields.result === "away")).toHaveLength(1);
    });

    it("a keyed send or check out when the link drops is ended at once as one that may have run, with no wait for the bound", async () => {
      vi.useFakeTimers();
      const host = new FakeHost();
      const hosts = await linked(host, "mac-a", "Kitchen Mac");
      const keyed = hosts.callOn(
        "mac-a",
        work("turn-1"),
        { op: "code_session_send", args: { session: "0a1b2c3d-0000-4000-8000-000000000001", folder: "~/a", text: "hi", key: "ab".repeat(32) } },
        { signal: signal().signal },
      );
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(0);
      expect(await keyed).toEqual({ outcome: "failed", code: "failed" });
      expect(host.logs.filter(([, fields]) => fields.result === "dropped")).toHaveLength(1);
    });

    it("an acting call is never sent again: back in time it waits for the Mac's kept result, and gone for the bound it answers as one that may have run", async () => {
      vi.useFakeTimers();
      const host = new FakeHost();
      const hosts = await linked(host, "mac-a", "Kitchen Mac");
      const kept = hosts.callOn("mac-a", work("turn-1"), ADD, { signal: signal().signal });
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(5_000);
      back(host, hosts);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(host.calls("mac-a")).toHaveLength(1);
      hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "Added.", grant: "policy" });
      expect(await kept).toEqual({ outcome: "done", text: "Added.", grant: "policy" });

      const lost = hosts.callOn("mac-a", work("turn-2"), WRITE_LATER, { signal: signal().signal });
      await vi.advanceTimersByTimeAsync(0);
      drop(host, hosts);
      await vi.advanceTimersByTimeAsync(DROP_BOUND_MS);
      expect(await lost).toEqual({ outcome: "failed", code: "failed" });
      back(host, hosts);
      await vi.advanceTimersByTimeAsync(0);
      expect(host.calls("mac-a")).toHaveLength(2);
    });
  });

  it("keeps its budget: unanswered, it ends as the budget answer when the server stops waiting, as it did before", async () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const { hosts, lost } = await restarted(host);
    const next = hosts.hands(work("turn-2")).call(SEARCH, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync(0);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "No notes" });
    await next;
    const ended = lost.then((answer) => answer);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await ended).toEqual({ outcome: "failed", code: "budget" });
  });

  it("is sent again, and keeps its place, under a host that takes a call again (the box)", async () => {
    vi.useFakeTimers();
    const sentBy = new Map<string, string[]>();
    class BoxHost extends FakeHost {
      override send(hostId: string, text: string): boolean {
        if (!this.open.has(hostId)) {
          return false;
        }
        const frame = JSON.parse(text) as { type: string; callId: string; op: string };
        sentBy.set(hostId, [...(sentBy.get(hostId) ?? []), `${frame.op}:${frame.callId}`]);
        return true;
      }
    }
    const host = new BoxHost();
    const hosts = new Hosts(host, [], BOX_HOSTS);
    host.open.add("box-1");
    hosts.connected("box-1", { state: "ready", ops: [...boxOps], label: "box" });
    const first = hosts.call(work("run-1", { origin: "task" }), { op: "observe", args: {} }, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync(0);
    expect(sentBy.get("box-1")).toHaveLength(1);
    const [, firstId = ""] = (sentBy.get("box-1")?.[0] ?? "").split(":");
    host.open.delete("box-1");
    hosts.closed("box-1");
    host.open.add("box-1");
    hosts.connected("box-1", { state: "ready", ops: [...boxOps], label: "box" });
    const second = hosts.call(work("run-2", { origin: "task" }), { op: "observe", args: {} }, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync(0);
    // It went out again with its own id, and the next call waits behind it.
    expect(sentBy.get("box-1")).toHaveLength(2);
    expect(sentBy.get("box-1")?.[1]).toBe(`observe:${firstId}`);
    hosts.result("box-1", { type: "host_result", callId: firstId, outcome: "done", text: "page" });
    expect(await first).toEqual({ outcome: "done", text: "page" });
    await vi.advanceTimersByTimeAsync(0);
    expect(sentBy.get("box-1")).toHaveLength(3);
    const [, secondId = ""] = (sentBy.get("box-1")?.[2] ?? "").split(":");
    hosts.result("box-1", { type: "host_result", callId: secondId, outcome: "done", text: "page 2" });
    await second;
  });
});

describe("what a work keeps", () => {
  /** One call from `turn`, answered at once by `hostId`. */
  async function answered(host: FakeHost, hosts: Hosts, turn: Work, hostId: string): Promise<void> {
    const answer = hosts.hands(turn).call(SEARCH, { signal: signal().signal });
    await settle();
    hosts.result(hostId, { type: "host_result", callId: host.calls(hostId).at(-1)?.callId ?? "", outcome: "done", text: "found" });
    await answer;
  }

  it("keeps a live work's choice however many other works come and go, and lets them go once it ends", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-work", "Work Mac");
    await linked(host, "mac-home", "Home Mac", EVERY_OP, SECRET_B, hosts);
    const task = work("run-1", { origin: "task" });
    await hosts.hands(task).use("Work Mac");
    await answered(host, hosts, task, "mac-work");
    // A day of chatting: every turn has to choose with two Macs online.
    for (let n = 0; n < 80; n++) {
      const turn = work(`turn-${n}`);
      await hosts.hands(turn).use("Home Mac");
      await answered(host, hosts, turn, "mac-home");
      hosts.ended(turn.id);
    }
    // Its Mac goes to sleep: the task's calls go nowhere else.
    host.open.delete("mac-work");
    hosts.closed("mac-work");
    expect(hosts.reachable("run-1")).toBe(false);
    await expect(hosts.hands(task).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(host.calls("mac-home").map((call) => call.work)).not.toContain("run-1");
    hosts.ended("run-1");
    expect(host.kv.get("hostChoices")).toEqual([]);
  });

  it("refuses a new work once 64 works hold a choice, rather than drop one of theirs", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    for (let n = 0; n < 64; n++) {
      await hosts.hands(work(`run-${n}`)).use("Kitchen Mac");
    }
    await expect(hosts.hands(work("turn-new")).use("Studio Mac")).rejects.toMatchObject({ error: { code: "limit_reached" } });
    // A work that holds one changes it as before.
    expect(await hosts.hands(work("run-0")).use("Studio Mac")).toMatchObject({ name: "Studio Mac", chosen: true });
    expect(await hosts.hands(work("run-63")).macs()).toContainEqual(expect.objectContaining({ name: "Kitchen Mac", chosen: true }));
    hosts.ended("run-0");
    expect(await hosts.hands(work("turn-new")).use("Studio Mac")).toMatchObject({ chosen: true });
  });
});

describe("what a work keeps after a restart", () => {
  it("lets go the choice of every work but those still live, so one whose end was cut off leaves room", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    for (const id of ["turn-lost", "run-live", "run-lost"]) {
      const each = work(id);
      await hosts.hands(each).use("Studio Mac");
      const answer = hosts.hands(each).call(SEARCH, { signal: signal().signal });
      await settle();
      hosts.result("mac-b", { type: "host_result", callId: host.calls("mac-b").at(-1)?.callId ?? "", outcome: "done", text: "found" });
      await answer;
    }
    hosts.keepOnly(new Set(["run-live", "turn-new"]));
    expect(host.kv.get("hostChoices")).toEqual([["run-live", "mac-b"]]);
    expect(await hosts.hands(work("run-live")).macs()).toContainEqual(expect.objectContaining({ name: "Studio Mac", chosen: true }));
  });
});

describe("waiting for a result", () => {
  it("stops waiting 5 seconds past the budget: it cancels the call, takes it as failed, and drops a result that comes later", async () => {
    vi.useFakeTimers();
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const answer = hands.call(ADD, { signal: signal().signal });
    await settle();
    const [call] = host.calls("mac-a");
    const next = hands.call(SEARCH, { signal: signal().signal });
    await vi.advanceTimersByTimeAsync((call?.budgetMs ?? 0) + BUDGET_GRACE_MS - 1);
    expect(host.frames("mac-a").map((frame) => frame.type)).toEqual(["host_call"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ outcome: "failed", code: "budget" });
    expect(host.frames("mac-a").slice(1)).toEqual([
      { type: "host_cancel", callId: call?.callId, reason: "budget" },
      expect.objectContaining({ type: "host_call", op: "notes_search" }),
    ]);
    hosts.result("mac-a", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Added.", grant: "policy" });
    expect(host.logs.at(-1)).toEqual(["host.call", { result: "dropped", count: 1 }]);
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "found" });
    expect(await next).toEqual({ outcome: "done", text: "found" });
  });

  it("logs the results nobody waits for once a minute at most, with how many came, however many a reconnect sends again", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 11, 9, 0, 0), toFake: ["Date"] });
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const drop = (): void => hosts.result("mac-a", { type: "host_result", callId: "forgotten", outcome: "done", text: "Added." });
    const dropped = (): unknown[] => host.logs.filter(([, fields]) => fields.result === "dropped");
    for (let n = 0; n < 500; n++) {
      drop();
    }
    expect(dropped()).toEqual([["host.call", { result: "dropped", count: 1 }]]);
    vi.setSystemTime(Date.now() + DROPPED_LOG_MS);
    drop();
    expect(dropped()).toEqual([
      ["host.call", { result: "dropped", count: 1 }],
      ["host.call", { result: "dropped", count: 500 }],
    ]);
    vi.useRealTimers();
  });

  it("takes a result the host sends again on its next connection, and fails the calls that waited behind it as not connected", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const answer = hands.call(ADD, { signal: signal().signal });
    const waiting = hands.call(SEARCH, { signal: signal().signal });
    await settle();
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    await expect(waiting).rejects.toMatchObject({ error: { code: "not_connected" } });
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    // the call it left behind no longer holds the line, so it is not what the Mac is shown doing
    expect(hosts.listed()[0]).toMatchObject({ state: "ready" });
    expect(hosts.listed()[0]?.acting).toBeUndefined();
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", outcome: "done", text: "Added.", grant: "asked" });
    expect(await answer).toEqual({ outcome: "done", text: "Added.", grant: "asked" });
    expect(host.calls("mac-a")).toHaveLength(1);
  });

  it("takes a result only from the host the call went to", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    const turn = hosts.hands(work());
    await turn.use("Kitchen Mac");
    const answer = turn.call(SEARCH, { signal: signal().signal });
    await settle();
    const callId = host.calls("mac-a")[0]?.callId ?? "";
    hosts.result("mac-b", { type: "host_result", callId, outcome: "done", text: "made up" });
    hosts.result("mac-a", { type: "host_result", callId, outcome: "done", text: "3 notes" });
    expect(await answer).toEqual({ outcome: "done", text: "3 notes" });
  });
});

describe("grants", () => {
  async function answered(
    op: HostCall,
    result: { outcome: "done"; text: string; grant?: "policy" | "task" | "asked" } | { outcome: "cancelled" },
  ): Promise<HostAnswer> {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const answer = hosts.hands(work()).call(op, { signal: signal().signal });
    await settle();
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[0]?.callId ?? "", ...result });
    return answer;
  }

  it("takes a send or a delete as done with any grant, since it asks only after outside content, and without one as a call that may have run", async () => {
    expect(await answered(SEND, { outcome: "done", text: "Sent.", grant: "asked" })).toEqual({ outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered(SEND, { outcome: "done", text: "Sent.", grant: "policy" })).toEqual({ outcome: "done", text: "Sent.", grant: "policy" });
    expect(await answered(SEND, { outcome: "done", text: "Sent." })).toEqual({ outcome: "failed", code: "failed" });
    const remove: HostCall = { op: "notes_delete", args: { id: "note-1" } };
    expect(await answered(remove, { outcome: "done", text: "Deleted.", grant: "policy" })).toEqual({ outcome: "done", text: "Deleted.", grant: "policy" });
  });

  it("takes an op whose floor is Ask as done only with asked: an install", async () => {
    const install: HostCall = { op: "software_install", args: { manager: "brew", name: "ripgrep" } };
    expect(await answered(install, { outcome: "done", text: "Installed.", grant: "asked" })).toEqual({ outcome: "done", text: "Installed.", grant: "asked" });
    expect(await answered(install, { outcome: "done", text: "Installed.", grant: "policy" })).toEqual({ outcome: "failed", code: "failed" });
    expect(await answered(install, { outcome: "done", text: "Installed.", grant: "task" })).toEqual({ outcome: "failed", code: "failed" });
    expect(await answered(install, { outcome: "done", text: "Installed." })).toEqual({ outcome: "failed", code: "failed" });
    // The file Trash asks only after outside content, like a delete in an app: any grant counts.
    const trash: HostCall = { op: "files_trash", args: { path: "~/Sylo/old.txt" } };
    expect(await answered(trash, { outcome: "done", text: "Moved.", grant: "policy" })).toEqual({ outcome: "done", text: "Moved.", grant: "policy" });
    expect(await answered(trash, { outcome: "done", text: "Moved." })).toEqual({ outcome: "failed", code: "failed" });
  });

  it("takes a change as done with any grant, and without one as a call that may have run; a see needs none", async () => {
    expect(await answered(ADD, { outcome: "done", text: "Added.", grant: "task" })).toEqual({ outcome: "done", text: "Added.", grant: "task" });
    expect(await answered(ADD, { outcome: "done", text: "Added." })).toEqual({ outcome: "failed", code: "failed" });
    expect(await answered(SEARCH, { outcome: "done", text: "found", grant: "asked" })).toEqual({ outcome: "done", text: "found" });
  });

  it("takes a cancel it never asked for as a call that may have run", async () => {
    expect(await answered(ADD, { outcome: "cancelled" })).toEqual({ outcome: "failed", code: "failed" });
  });
});

describe("stopping and asking", () => {
  it("cancels a call that's out when its work stops, rejects with the stop's reason, and moves the line on", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const stop = signal();
    const hands = hosts.hands(work());
    const answer = hands.call(ADD, { signal: stop.signal });
    const waiting = hands.call(SEARCH, { signal: stop.signal });
    const other = hosts.hands(work("run-1", { origin: "task" })).call(SEARCH, { signal: signal().signal });
    await settle();
    const callId = host.calls("mac-a")[0]?.callId;
    stop.abort(new Error("stopped"));
    await expect(answer).rejects.toThrow("stopped");
    await expect(waiting).rejects.toThrow("stopped");
    expect(host.frames("mac-a").slice(1)).toEqual([
      { type: "host_cancel", callId, reason: "stopped" },
      expect.objectContaining({ type: "host_call", work: "run-1" }),
    ]);
    hosts.result("mac-a", { type: "host_result", callId: callId ?? "", outcome: "cancelled" });
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "done", text: "found" });
    expect(await other).toEqual({ outcome: "done", text: "found" });
  });

  it("sends a cancel it couldn't send while the host was away once it's back", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const stop = signal();
    const answer = hosts.hands(work()).call(ADD, { signal: stop.signal });
    await settle();
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    stop.abort(new Error("stopped"));
    await expect(answer).rejects.toThrow("stopped");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a").at(-1)).toEqual({ type: "host_cancel", callId: host.calls("mac-a")[0]?.callId, reason: "stopped" });
  });

  it("sends a cancel again after the host's next hello, as one sent on a connection that dropped without a close yet is lost", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const stop = signal();
    const answer = hosts.hands(work()).call(SEND, { signal: stop.signal });
    await settle();
    const cancel = { type: "host_cancel", callId: host.calls("mac-a")[0]?.callId, reason: "stopped" };
    stop.abort(new Error("stopped"));
    await expect(answer).rejects.toThrow("stopped");
    expect(host.frames("mac-a").slice(1)).toEqual([cancel]);
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a").slice(1)).toEqual([cancel, cancel]);
    // Once only: the host withdrew its Ask, or has answered the call, which a cancel can't touch.
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a").slice(1)).toEqual([cancel, cancel]);
  });

  it("tells the work while an Ask for its call is open, and only from the host the call went to", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    await linked(host, "mac-b", "Studio Mac", EVERY_OP, SECRET_B, hosts);
    const turn = work();
    const hands = hosts.hands(turn);
    await hands.use("Kitchen Mac");
    const answer = hands.call(SEND, { signal: signal().signal });
    await settle();
    const callId = host.calls("mac-a")[0]?.callId ?? "";
    hosts.event("mac-b", { type: "host_event", callId, event: "asking" });
    expect(turn.asked).toEqual([]);
    hosts.event("mac-a", { type: "host_event", callId, event: "asking" });
    hosts.event("mac-a", { type: "host_event", callId, event: "asking" });
    expect(turn.asked).toEqual([true]);
    hosts.result("mac-a", { type: "host_result", callId, outcome: "refused", code: "declined" });
    expect(await answer).toEqual({ outcome: "refused", code: "declined" });
    expect(turn.asked).toEqual([true, false]);
  });

  it("fails a call out to a host that's unlinked as one that may have run, and those waiting as not connected", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    const hands = hosts.hands(work());
    const answer = hands.call(ADD, { signal: signal().signal });
    const waiting = hands.call(SEARCH, { signal: signal().signal });
    await settle();
    hosts.unlink("mac-a", "host");
    expect(await answer).toEqual({ outcome: "failed", code: "failed" });
    await expect(waiting).rejects.toMatchObject({ error: { code: "not_connected" } });
  });
});

describe("pausing", () => {
  it("pauses a host that's online at once, and one that's offline as it next connects, before anything else", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    hosts.pause("mac-a");
    expect(host.frames("mac-a")).toEqual([{ type: "host_pause" }]);
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    hosts.pause("mac-a");
    hosts.pause("mac-unknown");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toEqual([{ type: "host_pause" }, { type: "host_pause" }]);
    // It says it's paused: the flag goes.
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "paused", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toHaveLength(2);
    expect(JSON.stringify(host.kv.get("hosts"))).not.toContain("Kitchen");
  });

  it("keeps a pause until the host says it's paused, so one lost on a connection that dropped without a close yet reaches it", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Kitchen Mac");
    hosts.pause("mac-a");
    expect(host.frames("mac-a")).toEqual([{ type: "host_pause" }]);
    // The connection had dropped: its close comes only now, and the host says hello again, still ready.
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toEqual([{ type: "host_pause" }, { type: "host_pause" }]);
    // Once it says it's paused, the person may resume it on the Mac, and that holds.
    hosts.status("mac-a", { state: "paused" });
    hosts.status("mac-a", { state: "ready" });
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toHaveLength(2);
    // A pause for a host your Sylo believes paused is kept too: the person may have resumed it on the Mac, its `ready` lost on a connection
    // that dropped unnoticed.
    hosts.status("mac-a", { state: "paused" });
    hosts.pause("mac-a");
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toEqual([{ type: "host_pause" }, { type: "host_pause" }, { type: "host_pause" }, { type: "host_pause" }]);
    hosts.status("mac-a", { state: "paused" });
    hosts.closed("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: EVERY_OP, label: "Kitchen Mac" });
    expect(host.frames("mac-a")).toHaveLength(4);
  });
});

describe("waiting for a Mac", () => {
  it("is refused in a turn, online at once when a Mac is, and otherwise has the task wait", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    await expect(hosts.hands(work()).waitForMac(5, signal().signal)).rejects.toMatchObject({ error: { code: "not_allowed" } });
    const waits: number[] = [];
    const task = work("run-1", { origin: "task", waitForHost: async (until) => void waits.push(until) });
    const before = Date.now();
    expect(await hosts.hands(task).waitForMac(5, signal().signal)).toBe("waiting");
    expect(waits[0]).toBeGreaterThanOrEqual(before + 5 * 60_000);
    await linked(host, "mac-a", "Kitchen Mac", EVERY_OP, SECRET_A, hosts);
    expect(host.connections).toBe(1);
    expect(await hosts.hands(task).waitForMac(5, signal().signal)).toBe("online");
    expect(waits).toHaveLength(1);
  });
});

describe("logs", () => {
  it("hold ops, codes, grants, sizes and durations: never a label, an argument, a result, a secret or a code the spec doesn't define", async () => {
    const host = new FakeHost();
    const hosts = await linked(host, "mac-a", "Hamed's Kitchen Mac");
    const hands = hosts.hands(work());
    const first = hands.call({ op: "notes_add", args: { title: "Surprise party for Ana", text: "Cake at 7" } }, { signal: signal().signal });
    await settle();
    hosts.result("mac-a", {
      type: "host_result",
      callId: host.calls("mac-a")[0]?.callId ?? "",
      outcome: "done",
      text: "Note about Ana's party",
      grant: "policy",
    });
    await first;
    const second = hands.call(SEARCH, { signal: signal().signal });
    await settle();
    hosts.result("mac-a", { type: "host_result", callId: host.calls("mac-a")[1]?.callId ?? "", outcome: "failed", code: "secret_word_party", detail: "ana" });
    await second;
    const logged = JSON.stringify(host.logs);
    for (const content of ["Hamed", "Kitchen", "Surprise", "Cake", "party", "Ana", "milk", SECRET_A]) {
      expect(logged).not.toContain(content);
    }
    expect(host.logs.filter(([event]) => event === "host.call").map(([, fields]) => fields)).toEqual([
      { op: "notes_add", origin: "turn", result: "done", grant: "policy", chars: 22, waited_ms: expect.any(Number), duration_ms: expect.any(Number) },
      { op: "notes_search", origin: "turn", result: "failed", code: "other", waited_ms: expect.any(Number), duration_ms: expect.any(Number) },
    ]);
  });
});

describe("the app a call works in", () => {
  it("is the op's own app, or the app or browser it names, as steps name them", () => {
    expect(appOfCall("notes_add", {})).toBe("notes");
    expect(appOfCall("files_read", { path: "~/Sylo/a.txt" })).toBe("files");
    expect(appOfCall("look", { app: "com.apple.Safari" })).toBe("safari");
    expect(appOfCall("click", { app: "Google Chrome" })).toBe("chrome");
    expect(appOfCall("type", { app: "Pages" })).toBe("other");
    expect(appOfCall("tabs_list", { browser: "chrome" })).toBe("chrome");
    expect(appOfCall("tabs_read", {})).toBe("other");
    expect(appOfCall("status", {})).toBeUndefined();
  });
});

describe("the box's code host", () => {
  const CodeOps = ["code_status", "code_sessions", "code_run", "code_send", "code_events", "code_interrupt", "code_stop", "code_answer"];
  const Status: HostCall = { op: "code_status", args: {} };

  /** The box's host as your Sylo links it, by its own word, and connected. */
  function boxHost(host: FakeHost, hosts: Hosts): void {
    expect(hosts.admitProven("box-1", "cloud")).toBe(true);
    host.open.add("box-1");
    hosts.connected("box-1", { state: "ready", ops: CodeOps, label: "Your Sylo's computer" });
  }

  it("is listed as a host of the platform cloud, and takes the calls that name it", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    boxHost(host, hosts);
    expect(hosts.listed()).toEqual([expect.objectContaining({ hostId: "box-1", platform: "cloud", state: "ready", label: "Your Sylo's computer" })]);
    const answer = hosts.callOn("box-1", work("remote-1"), Status, { signal: signal().signal });
    await settle();
    const [call] = host.calls("box-1");
    hosts.result("box-1", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Claude Code: found" });
    expect(await answer).toEqual({ outcome: "done", text: "Claude Code: found" });
    // No secret ever passes for it: its link was made by proof.
    expect(await hosts.admit("box-1", SECRET_A, "cloud")).toBe(false);
  });

  it("is never a Mac: a work with no choice goes to the Mac online beside it, lists only the Mac, and with the box alone reaches none", async () => {
    const host = new FakeHost();
    const hosts = new Hosts(host);
    boxHost(host, hosts);
    expect(hosts.reachable("turn-1")).toBe(false);
    await expect(hosts.hands(work()).call(SEARCH, { signal: signal().signal })).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(await hosts.hands(work()).macs()).toEqual([]);
    await expect(hosts.hands(work()).use("Your Sylo's computer")).rejects.toMatchObject({ error: { code: "not_found" } });
    await linked(host, "mac-a", "Kitchen Mac", EVERY_OP, SECRET_A, hosts);
    expect(hosts.reachable("turn-1")).toBe(true);
    const answer = hosts.hands(work()).call(SEARCH, { signal: signal().signal });
    await settle();
    expect(host.calls("box-1")).toEqual([]);
    const [call] = host.calls("mac-a");
    hosts.result("mac-a", { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "No notes" });
    expect(await answer).toEqual({ outcome: "done", text: "No notes" });
    expect((await hosts.hands(work()).macs()).map((view) => view.name)).toEqual(["Kitchen Mac"]);
    // The box's host, away, doesn't make a Mac's name doubtful.
    hosts.closed("box-1");
    expect(await hosts.hands(work("turn-2")).use("Kitchen Mac")).toMatchObject({ name: "Kitchen Mac", chosen: true });
  });
});
