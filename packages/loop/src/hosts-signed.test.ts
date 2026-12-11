// A Mac's sends and deletes signed on its device (the client protocol, rules 974 to 977): a prepare carrying its action object, the
// approval checked and its use recorded before the commit goes, the commit carried out once, across reconnects and the results the host
// sends again after them, and where signing is required, nothing sent or deleted in one call.
import type { HostCall } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import { closeCodes, type HostCallFrame, type ToHostFrame } from "@sylo/protocol/client/frames";
import { classify, deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ApprovalChecked, type HostAction, type HostDetails, type HostSigning, Hosts, type HostsHost, type Work } from "./hosts.ts";

const SECRET = "a".repeat(43);
const DEVICE = new Uint8Array(16).fill(9);
// biome-ignore lint/security/noSecrets: a test phone number in Portugal's mobile range, no one's.
const PHONE = "+351912345678";
const SEND: HostCall = { op: "messages_send", args: { to: PHONE, text: "On my way" } };
const TRASH: HostCall = { op: "files_trash", args: { path: "~/Sylo/old.txt" } };
const ADD: HostCall = { op: "notes_add", args: { title: "Groceries", text: "eggs" } };
const APPROVAL = encodeBase64url(new Uint8Array(200).fill(4));
const APPROVAL_ID = new Uint8Array(32).fill(6);

/** The object's side: storage, connections recording what they're sent, and a device's signature checked as a test says. */
class SigningHost implements HostsHost, HostSigning {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
  readonly open = new Set<string>();
  readonly sent = new Map<string, ToHostFrame[]>();
  readonly closes: [string, number][] = [];
  readonly unlinks: [string, string][] = [];
  readonly logs: [string, Readonly<Record<string, string | number | boolean>>][] = [];
  /** What happened, in order: each frame sent and each use recorded. */
  readonly order: string[] = [];
  readonly actions: HostAction[] = [];
  readonly checks: Parameters<HostSigning["check"]>[0][] = [];
  readonly uses: Uint8Array[] = [];
  readonly signing: HostSigning = this;
  requires: boolean = false;
  answer: ApprovalChecked = { ok: true, id: APPROVAL_ID };
  readonly #used = Promise.withResolvers<void>();
  holdUse: boolean = false;

  unlinked(hostId: string, by: string): void {
    this.unlinks.push([hostId, by]);
  }
  now(): number {
    return Date.now();
  }
  async sha256(bytes: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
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
    this.order.push(stepOf(decoded.frame));
    return true;
  }
  close(hostId: string, code: number): void {
    this.open.delete(hostId);
    this.closes.push([hostId, code]);
  }
  remember(_hostId: string, _details: HostDetails): void {}
  changed(): void {}
  connected(): void {}
  keysHeld(): boolean {
    return true;
  }
  log(event: string, fields: Readonly<Record<string, string | number | boolean>>): void {
    this.logs.push([event, fields]);
  }

  required(): boolean {
    return this.requires;
  }
  action(action: HostAction): Uint8Array | undefined {
    this.actions.push(action);
    return new TextEncoder().encode(JSON.stringify({ ...action, idem: encodeBase64url(action.idem) }));
  }
  async check(input: Parameters<HostSigning["check"]>[0]): Promise<ApprovalChecked> {
    this.checks.push(input);
    return this.answer;
  }
  async recordUse(approval: Uint8Array): Promise<void> {
    if (this.holdUse) {
      await this.#used.promise;
    }
    this.uses.push(approval);
    this.order.push("use");
  }
  letUseGo(): void {
    this.#used.resolve();
  }

  calls(hostId: string): HostCallFrame[] {
    return (this.sent.get(hostId) ?? []).filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

/** What a frame sent to a host was: a call's prepare or commit, or another frame by its type. */
function stepOf(frame: ToHostFrame): string {
  if (frame.type !== "host_call") {
    return frame.type;
  }
  return frame.commit === undefined ? "prepare" : "commit";
}

function work(id = "turn-1"): Work {
  return { id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined };
}

/** A Mac linked and proved by `DEVICE`, connected as one that signs (or not). */
async function proved(host: SigningHost, options: { readonly signs?: boolean; readonly hostId?: string } = {}): Promise<Hosts> {
  const hostId = options.hostId ?? "mac-a";
  const hosts = new Hosts(host);
  expect(await hosts.admit(hostId, SECRET, "macos")).toBe(true);
  hosts.keepProof(hostId, DEVICE, Date.now());
  host.open.add(hostId);
  hosts.connected(hostId, { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac", signs: options.signs ?? true });
  return hosts;
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 40; turn++) {
    await Promise.resolve();
  }
}

/** Waits for the `index`th call to `hostId`. */
async function callTo(host: SigningHost, index: number, hostId = "mac-a"): Promise<HostCallFrame> {
  return vi.waitFor(() => {
    const call = host.calls(hostId)[index];
    if (call === undefined) {
      throw new Error("no call yet");
    }
    return call;
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a signed send", () => {
  it("goes as a prepare with its action object, and its commit only once the approval checked and its use was recorded", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const prepare = await callTo(host, 0);
    expect(prepare).toMatchObject({ op: "messages_send", args: SEND.args, work: "turn-1", origin: "turn" });
    expect(prepare.commit).toBeUndefined();
    expect(host.actions).toEqual([
      { op: "messages_send", kind: "send", members: { to: [PHONE], text: "On my way" }, run: "turn-1", idem: expect.any(Uint8Array), connection: "mac-a" },
    ]);
    expect(decodeBase64url(prepare.action ?? "")).toEqual(host.action(host.actions[0] as HostAction));

    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    const commit = await callTo(host, 1);
    expect(host.checks).toEqual([
      { approval: decodeBase64url(APPROVAL), action: expect.any(Uint8Array), kind: "send", host: "mac-a", device: DEVICE, run: "turn-1" },
    ]);
    // The use is in durable storage before the commit leaves (crypto objects rule 79).
    expect(host.order).toEqual(["prepare", "use", "commit"]);
    expect(commit).toMatchObject({ op: "messages_send", args: SEND.args, work: "turn-1", origin: "turn", commit: encodeBase64url(APPROVAL_ID) });
    expect(commit.callId).not.toBe(prepare.callId);
    expect(commit.action).toBeUndefined();
    // The op's base budget alone: the person was asked in the prepare.
    expect(commit.budgetMs).toBe(classify("messages_send")?.budgetMs);

    hosts.result("mac-a", { type: "host_result", callId: commit.callId, outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered).toEqual({ outcome: "done", text: "Sent.", grant: "asked" });
    const logged = host.logs.filter(([event]) => event === "host.call").map(([, fields]) => fields);
    expect(logged).toEqual([expect.objectContaining({ op: "messages_send", result: "done", step: "commit", grant: "asked" })]);
    expect(JSON.stringify(host.logs)).not.toContain("On my way");
    expect(JSON.stringify(host.logs)).not.toContain(APPROVAL);
  });

  it("makes the same object for the same call: its idem comes from the call's id", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    void hosts.call(work(), SEND, { signal: new AbortController().signal, key: "k-1" });
    await callTo(host, 0);
    const other = new SigningHost();
    void (await proved(other)).call(work(), SEND, { signal: new AbortController().signal, key: "k-1" });
    await callTo(other, 0);
    expect(host.actions[0]?.idem).toEqual(other.actions[0]?.idem);
  });

  it("is never carried out on an unsigned word: a prepare answered done, or an approved that is no prepare's, may have run and gets no commit", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const prepare = await callTo(host, 0);
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered).toEqual({ outcome: "failed", code: "failed" });
    expect(host.order).toEqual(["prepare"]);
    expect(host.logs).toContainEqual(["host.call", expect.objectContaining({ result: "unsigned", step: "prepare" })]);
  });

  it("is refused with the core's code when the approval doesn't check (tampered, used up, another device's), and nothing is used or committed", async () => {
    for (const code of ["bad_signature", "approval_used_up", "wrong_device", "wrong_action"]) {
      const host = new SigningHost();
      host.answer = { ok: false, code };
      const hosts = await proved(host);
      const answered = hosts.call(work(), TRASH, { signal: new AbortController().signal });
      const prepare = await callTo(host, 0);
      hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
      expect(await answered).toEqual({ outcome: "refused", code });
      expect(host.order).toEqual(["prepare"]);
      expect(host.uses).toEqual([]);
    }
  });

  it("refuses an approval that isn't base64url, or a host whose link holds no device, before anything is checked", async () => {
    const host = new SigningHost();
    const hosts = new Hosts(host);
    expect(await hosts.admit("mac-a", SECRET, "macos")).toBe(true);
    host.open.add("mac-a");
    // Said to sign, but never proved: the core is never asked, and the call fails as `wrong_action`.
    hosts.connected("mac-a", { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac", signs: true });
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const prepare = await callTo(host, 0);
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    expect(await answered).toEqual({ outcome: "refused", code: "wrong_action" });
    expect(host.checks).toEqual([]);
  });

  it("gets no commit when its work stops while the approval is being recorded", async () => {
    const host = new SigningHost();
    host.holdUse = true;
    const hosts = await proved(host);
    const stop = new AbortController();
    const answered = hosts.call(work(), SEND, { signal: stop.signal });
    const prepare = await callTo(host, 0);
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    await settle();
    stop.abort(new Error("stopped"));
    await expect(answered).rejects.toThrow("stopped");
    host.letUseGo();
    await settle();
    expect(host.order).toEqual(["prepare", "host_cancel", "use"]);
    expect(host.calls("mac-a").filter((call) => call.commit !== undefined)).toEqual([]);
  });

  it("refuses a prepare too large for one frame, as too_large, and sends nothing", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    // 19000 four-byte characters: the arguments fit, but with an object of 60000 bytes beside them the frame would pass rule 1's limit.
    const long: HostCall = { op: "mail_send", args: { to: ["ana@example.com"], subject: "Long", body: "\u{1F600}".repeat(19_000) } };
    host.action = (action) => {
      host.actions.push(action);
      return new Uint8Array(60_000);
    };
    expect(await hosts.call(work(), long, { signal: new AbortController().signal })).toEqual({ outcome: "refused", code: "too_large" });
    // An object past an approval card's 65536 bytes is never sent either.
    host.action = () => new Uint8Array(70_000);
    expect(await hosts.call(work(), SEND, { signal: new AbortController().signal })).toEqual({ outcome: "refused", code: "too_large" });
    expect(host.calls("mac-a")).toEqual([]);
  });
});

describe("a signed send across reconnects", () => {
  it("takes the approval the host sends again after a reconnect, commits once on the new connection, and drops a repeat", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const prepare = await callTo(host, 0);
    // The connection drops before the approval reached the server; the host sends its kept result after its next host_hello (rule 81).
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac", signs: true });
    expect(host.calls("mac-a")).toHaveLength(1);
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    const commit = await callTo(host, 1);
    // A second reconnect sends the kept approval once more: it finds the call past it, and nothing more is used or sent.
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    await settle();
    expect(host.uses).toHaveLength(1);
    expect(host.calls("mac-a")).toHaveLength(2);
    hosts.result("mac-a", { type: "host_result", callId: commit.callId, outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered).toMatchObject({ outcome: "done" });
  });

  it("never sends a commit again after a reconnect, takes its result once from the new connection, and drops the result sent again", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const prepare = await callTo(host, 0);
    hosts.result("mac-a", { type: "host_result", callId: prepare.callId, outcome: "approved", approval: APPROVAL });
    const commit = await callTo(host, 1);
    host.open.delete("mac-a");
    hosts.closed("mac-a");
    host.open.add("mac-a");
    hosts.connected("mac-a", { state: "ready", ops: [...deviceHostOps], label: "Kitchen Mac", signs: true });
    expect(host.calls("mac-a")).toHaveLength(2);
    hosts.result("mac-a", { type: "host_result", callId: commit.callId, outcome: "done", text: "Sent.", grant: "asked" });
    hosts.result("mac-a", { type: "host_result", callId: commit.callId, outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered).toMatchObject({ outcome: "done", grant: "asked" });
    expect(host.calls("mac-a")).toHaveLength(2);
    expect(host.uses).toHaveLength(1);
    expect(host.logs).toContainEqual(["host.call", { result: "dropped", count: 1 }]);
  });
});

describe("where signing is required", () => {
  it("refuses a send or a delete to a host that doesn't sign, as cannot_sign, sending nothing; any other op goes as before", async () => {
    const host = new SigningHost();
    host.requires = true;
    const hosts = await proved(host, { signs: false });
    expect(await hosts.call(work(), SEND, { signal: new AbortController().signal })).toEqual({ outcome: "refused", code: "cannot_sign" });
    expect(await hosts.call(work(), TRASH, { signal: new AbortController().signal })).toEqual({ outcome: "refused", code: "cannot_sign" });
    expect(host.calls("mac-a")).toEqual([]);
    const added = hosts.call(work(), ADD, { signal: new AbortController().signal });
    const call = await callTo(host, 0);
    expect(call.action).toBeUndefined();
    hosts.result("mac-a", { type: "host_result", callId: call.callId, outcome: "done", text: "Added.", grant: "policy" });
    expect(await added).toMatchObject({ outcome: "done" });
  });

  it("elsewhere, sends in one call with the asked grant to a host that doesn't sign, as before", async () => {
    const host = new SigningHost();
    const hosts = await proved(host, { signs: false });
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    const call = await callTo(host, 0);
    expect(call.action).toBeUndefined();
    hosts.result("mac-a", { type: "host_result", callId: call.callId, outcome: "done", text: "Sent.", grant: "asked" });
    expect(await answered).toEqual({ outcome: "done", text: "Sent.", grant: "asked" });
  });
});

describe("a proved link", () => {
  it("keeps its device and the latest proof's time, and is unlinked, its connection refused, when a head no longer lists the device", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    expect(hosts.proved("mac-a")).toBe(true);
    expect(hosts.proofOf("mac-a")).toEqual({ device: DEVICE, last: expect.any(Number) });
    expect(() => hosts.keepProof("mac-a", new Uint8Array(16), Date.now())).toThrow();
    const answered = hosts.call(work(), SEND, { signal: new AbortController().signal });
    await callTo(host, 0);
    expect(hosts.keepDevices(new Set([encodeBase64url(DEVICE)]))).toBe(0);
    expect(hosts.keepDevices(new Set([encodeBase64url(new Uint8Array(16))]))).toBe(1);
    expect(host.closes).toEqual([["mac-a", closeCodes.policy]]);
    // the one place a link ends says so, for a device removed from the account too, so what the computer handed over for the Journal goes with it (rule 1076)
    expect(host.unlinks).toEqual([["mac-a", "removed"]]);
    expect(await answered).toEqual({ outcome: "failed", code: "failed" });
    expect(hosts.wasUnlinked("mac-a")).toBe(true);
    expect(await hosts.admit("mac-a", SECRET, "macos")).toBe(false);
  });

  it("says it was unlinked by whichever of the three ways a link ends, and not for one that was not linked", async () => {
    const host = new SigningHost();
    const hosts = new Hosts(host);
    for (const [id, by] of [
      ["mac-a", "host"],
      ["mac-b", "client"],
      ["mac-c", "removed"],
    ] as const) {
      expect(await hosts.admit(id, SECRET, "macos")).toBe(true);
      expect(hosts.unlink(id, by)).toBe(true);
    }
    expect(hosts.unlink("mac-d", "client")).toBe(false);
    expect(host.unlinks).toEqual([
      ["mac-a", "host"],
      ["mac-b", "client"],
      ["mac-c", "removed"],
    ]);
  });

  it("is never proved by a link that was made on trust alone", async () => {
    const host = new SigningHost();
    const hosts = new Hosts(host);
    expect(await hosts.admit("mac-b", SECRET, "macos")).toBe(true);
    expect(hosts.proved("mac-b")).toBe(false);
    expect(hosts.proofOf("mac-b")).toEqual({ device: null, last: null });
    expect(hosts.keepDevices(new Set())).toBe(0);
  });

  it("ends at a rotation whether it was proved or made on trust alone, and whichever device it names", async () => {
    const host = new SigningHost();
    const hosts = await proved(host);
    expect(await hosts.admit("mac-b", SECRET, "macos")).toBe(true);
    expect(await hosts.admit("chrome-c", SECRET, "chrome")).toBe(true);
    // a head's device list ends only the proved link of a device it no longer lists: the one made on trust alone stays
    expect(hosts.proved("mac-b")).toBe(false);
    expect(hosts.keepDevices(new Set([encodeBase64url(DEVICE)]))).toBe(0);
    // a rotation ends them all, a browser's left to its grant's own end when asked
    expect(hosts.unlinkAll("chrome")).toBe(2);
    expect(host.unlinks).toEqual([
      ["mac-a", "removed"],
      ["mac-b", "removed"],
    ]);
    expect(host.closes).toEqual([
      ["mac-a", closeCodes.policy],
      ["mac-b", closeCodes.policy],
    ]);
    for (const id of ["mac-a", "mac-b"]) {
      expect(hosts.wasUnlinked(id)).toBe(true);
      expect(await hosts.admit(id, SECRET, "macos")).toBe(false);
    }
    expect(hosts.wasUnlinked("chrome-c")).toBe(false);
    expect(hosts.unlinkAll()).toBe(1);
    expect(hosts.wasUnlinked("chrome-c")).toBe(true);
    expect(hosts.unlinkAll()).toBe(0);
  });
});
