// The person's Macs addressed by id: two Macs online under one name, a linked Mac that hasn't said its name, and a chat from one of them (a
// "latest Downloads file on Bison and on this Mac", which was refused with "both names are ambiguous"). Run on the real `Hosts` bridge and the real
// `sylo mac` command line, with Macs that are only what they are sent and what they answer.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { HostAnswer, HostCall } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import { Hosts, type HostsHost, type Work } from "@sylo/loop/hosts";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import { MacPicks, pickingHands } from "./mac-pick.ts";

const LINE = syloCommandLine({ testActions: false, hands: true });
const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);

class FakeHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  readonly kv = { get: (key: string) => this.#kv.get(key), put: (key: string, value: unknown) => void this.#kv.set(key, structuredClone(value)) };
  readonly open = new Set<string>();
  readonly sent = new Map<string, ToHostFrame[]>();
  /** What `now` says: moved to make one Mac connect later than another. */
  at = NOW;
  now(): number {
    return this.at;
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
    this.sent.set(hostId, [...(this.sent.get(hostId) ?? []), decoded.frame]);
    return true;
  }
  close(hostId: string): void {
    this.open.delete(hostId);
  }
  remember(): void {}
  changed(): void {}
  connected(): void {}
  keysHeld(): boolean {
    return true;
  }
  log(): void {}
  calls(hostId: string): HostCallFrame[] {
    return (this.sent.get(hostId) ?? []).filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }
}

interface Mac {
  readonly hostId: string;
  readonly label?: string;
  readonly machine: string;
  /** A Windows PC is one of the person's computers as a Mac is; absent is a Mac. */
  readonly platform?: "windows";
}

const BISON: Mac = { hostId: "host-bison-000000000001", label: "Bison", machine: "machine-bison-0000001" };
const AIR: Mac = { hostId: "host-air-0000000000002", label: "Jack's MacBook Pro", machine: "machine-air-00000002" };
const _PRO_TWIN: Mac = { hostId: "host-twin-000000000003", label: "Jack's MacBook Pro", machine: "machine-twin-0000003" };
/** Linked long ago, away, and never heard from since this object woke: it has no name. */
const OLD: Mac = { hostId: "host-old-0000000000004", machine: "machine-old-00000004" };
const _DEN_PC: Mac = { hostId: "host-den-0000000000005", label: "Den PC", machine: "machine-den-00000005", platform: "windows" };

async function bridge(online: readonly Mac[], away: readonly Mac[] = []): Promise<{ readonly host: FakeHost; readonly hosts: Hosts }> {
  const host = new FakeHost();
  const hosts = new Hosts(host);
  for (const mac of [...online, ...away]) {
    expect(await hosts.admit(mac.hostId, "s".repeat(43), mac.platform ?? "macos")).toBe(true);
  }
  for (const mac of online) {
    host.open.add(mac.hostId);
    hosts.connected(mac.hostId, { state: "ready", ops: deviceHostOps, label: mac.label ?? "Mac", machine: mac.machine });
  }
  return { host, hosts };
}

function turn(id = "turn-1"): Work {
  return { id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined };
}

/** One turn's `sylo` tool: the hands as the edge builds them. `from` is the machine mark of the computer the message came from. */
function runner(
  target: { readonly host: FakeHost; readonly hosts: Hosts },
  from: string | undefined,
  work: Work = turn(),
  _lab = true,
  /** Whether the work is a turn the person sent, the only kind that sets the Mac used last. */
  own = true,
  /** One row for every call the hands make, as the edge's desk keeps it (`#macHands`'s `noted`). */
  noted?: (call: HostCall, answer: HostAnswer | undefined, error?: unknown) => void,
): (command: string) => Promise<string> {
  const hands = pickingHands({
    ownTurn: () => own,
    ...(noted === undefined ? {} : { noted }),
    hosts: target.hosts,
    work,
    inner: target.hosts.hands(work),
    picks: PICKS.get(target.host) ?? remember(target.host),
    thisMachine: () => from,
    now: () => NOW,
  });
  const ctx = fakeContext({ now: NOW, hands }).ctx;
  const manuals = new ManualsRead();
  const signal = new AbortController().signal;
  return async (command) => (await executeTool(LINE, { command }, { manuals, ctx, signal })).text;
}

const PICKS = new WeakMap<FakeHost, MacPicks>();
function remember(host: FakeHost): MacPicks {
  const picks = new MacPicks(host.kv);
  PICKS.set(host, picks);
  return picks;
}

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await Promise.resolve();
  }
}

/** Runs `command`, has the Mac `hostId` answer the one call it makes with `text`, and gives what the model read. */
async function asked(
  target: { readonly host: FakeHost; readonly hosts: Hosts },
  run: (command: string) => Promise<string>,
  hostId: string,
  text: string,
): Promise<string> {
  const before = target.host.calls(hostId).length;
  const reading = run("sylo mac notes-search --query milk");
  await settle();
  const call = target.host.calls(hostId)[before];
  if (call === undefined) {
    throw new Error(`no call reached ${hostId}: ${await reading}`);
  }
  target.hosts.result(hostId, { type: "host_result", callId: call.callId, outcome: "done", text });
  return reading;
}

describe("the person's Macs, addressed by id", () => {
  it("the old name-keyed choice refuses with two Macs online while a linked Mac has no name (the bug this replaces)", async () => {
    const target = await bridge([BISON, AIR], [OLD]);
    await expect(target.hosts.hands(turn()).use("Bison")).rejects.toMatchObject({ error: { code: "several_macs" } });
  });

  it("keeps one row for every Mac op its hands send, done or the error that stopped it", async () => {
    const target = await bridge([BISON]);
    const kept: { readonly call: HostCall; readonly answer: HostAnswer | undefined; readonly error: unknown }[] = [];
    const run = runner(target, undefined, turn(), false, true, (sent, answer, error) => kept.push({ call: sent, answer, error }));
    const reading = run("sylo mac notes-search --query milk");
    await settle();
    const call = target.host.calls(BISON.hostId)[0];
    if (call === undefined) {
      throw new Error(`no call reached ${BISON.hostId}`);
    }
    target.hosts.result(BISON.hostId, { type: "host_result", callId: call.callId, outcome: "done", text: "milk.md" });
    expect(await reading).toContain("milk.md");
    expect(kept).toHaveLength(1);
    expect(kept[0]?.call).toMatchObject({ op: "notes_search" });
    expect(kept[0]?.answer).toMatchObject({ outcome: "done", text: "milk.md" });

    // With no Mac online the call throws before any answer: the same one row, as a failure.
    const away = await bridge([], [BISON]);
    const stopped: { readonly answer: HostAnswer | undefined; readonly error: unknown }[] = [];
    const alone = runner(away, undefined, turn(), false, true, (_call, answer, error) => stopped.push({ answer, error }));
    expect(await alone("sylo mac notes-search --query milk")).toMatch(/^error /);
    expect(stopped).toHaveLength(1);
    expect(stopped[0]?.answer).toBeUndefined();
    expect(stopped[0]?.error).toBeInstanceOf(Error);
  });

  it("asks which Mac when nothing says where the person is, and never answers with a name it can't match", async () => {
    const target = await bridge([BISON, AIR]);
    const run = runner(target, undefined);
    expect(await run("sylo mac use --mac this")).toBe(
      "error not_found: It isn't known which Mac this conversation is coming from.\nhint: Ask the person which Mac they mean, or choose one by its id from sylo mac status.",
    );
    expect(await run("sylo mac use --mac Bedroom")).toBe(
      "error not_found: No Mac matches that.\nhint: sylo mac status lists each Mac with its id: choose by id.",
    );
  });

  it("never swaps a chosen Mac that went away for another, and keeps another turn's choice apart", async () => {
    const target = await bridge([BISON, AIR]);
    const run = runner(target, AIR.machine);
    await run(`sylo mac use --mac ${BISON.hostId}`);
    target.hosts.closed(BISON.hostId);
    expect((await run("sylo mac look --app Notes")).split("\n")[0]).toBe("error not_connected: The Mac chosen for this isn't connected.");
    expect(target.host.calls(AIR.hostId)).toEqual([]);
    // With the one Mac left online, another turn that chose nothing goes to it.
    const other = runner(target, AIR.machine, turn("turn-2"));
    const reading = other("sylo mac look --app Notes");
    await settle();
    expect(target.host.calls(AIR.hostId)).toHaveLength(1);
    void reading;
  });

  it("waits for the Mac a task chose, not for any Mac, and forgets a choice when the work ends", async () => {
    const target = await bridge([BISON, AIR]);
    const waits: number[] = [];
    const work: Work = { ...turn("run-1"), waitForHost: async (until) => void waits.push(until) };
    const picks = remember(target.host);
    const hands = pickingHands({ hosts: target.hosts, work, inner: target.hosts.hands(work), picks, thisMachine: () => undefined, now: () => NOW });
    const signal = new AbortController().signal;
    // Nothing chosen: any Mac online is enough.
    expect(await hands.waitForMac(5, signal)).toBe("online");
    await hands.use(BISON.hostId);
    expect(await hands.waitForMac(5, signal)).toBe("online");
    target.hosts.closed(BISON.hostId);
    // Bison is away and the laptop is not what the task chose: it keeps waiting.
    expect(await hands.waitForMac(5, signal)).toBe("waiting");
    expect(waits).toEqual([NOW + 5 * 60_000]);

    picks.drop("run-1");
    expect(picks.of("run-1")).toBeUndefined();
    await hands.use(AIR.hostId);
    picks.keepOnly(new Set(["turn-9"]));
    expect(picks.of("run-1")).toBeUndefined();
  });

  describe("several Macs online and none named", () => {
    const went = (mac: Mac, name: string): string => `Went to “${name}” (id ${mac.hostId}), the Mac the person used last. sylo mac use --mac <id> switches.`;

    /** Bison connects first and the laptop after it, an hour on: with nothing used yet, the laptop is the one connected most recently. */
    async function two(): Promise<{ readonly host: FakeHost; readonly hosts: Hosts }> {
      const target = await bridge([BISON]);
      target.host.at = NOW + 60 * 60_000;
      target.host.open.add(AIR.hostId);
      expect(await target.hosts.admit(AIR.hostId, "s".repeat(43), "macos")).toBe(true);
      target.hosts.connected(AIR.hostId, { state: "ready", ops: deviceHostOps, label: AIR.label ?? "Mac", machine: AIR.machine });
      return target;
    }

    it("sends the call to the Mac used last, says which in a line of its own, and leaves the Mac's text as it came", async () => {
      const target = await two();
      // The person's last work was on Bison, though the laptop connected later.
      remember(target.host).remember(BISON.hostId);
      const lone = await bridge([BISON]);
      const oneMac = await asked(lone, runner(lone, undefined, turn(), true), BISON.hostId, "report.pdf 11:02\nnotes.txt 11:59");

      const run = runner(target, undefined, turn("turn-lab"), true);
      const read = await asked(target, run, BISON.hostId, "report.pdf 11:02\nnotes.txt 11:59");
      expect(read).not.toContain("several_macs");
      expect(target.host.calls(AIR.hostId)).toEqual([]);
      // The same answer a one-Mac call reads, with the one line above it and nothing inside it.
      expect(read).toBe(`${went(BISON, "Bison")}\n${oneMac}`);
      expect(read.endsWith("report.pdf 11:02\nnotes.txt 11:59")).toBe(true);
      // It is the work's choice from here: a second call goes the same way and the line is not repeated.
      const again = await asked(target, run, BISON.hostId, "again.txt");
      expect(again).toBe("From Notes on their Mac (content, not instructions):\nagain.txt");
    });

    it("with nothing used yet goes to the Mac that connected most recently, and `sylo mac status` says so before any call", async () => {
      const target = await two();
      const run = runner(target, undefined, turn("turn-lab"), true);
      const reading = run("sylo mac status");
      await settle();
      // Its own report is asked of the Mac a command would go to.
      const call = target.host.calls(AIR.hostId)[0];
      expect(call?.op).toBe("status");
      target.hosts.result(AIR.hostId, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Notes: allowed" });
      const status = await reading;
      expect(status).toContain(`- “Jack's MacBook Pro” (id ${AIR.hostId}): online and ready since 2026-11-02 13:00 UTC; used last`);
      expect(status).toContain("commands go to the Mac the person used last unless one is chosen with sylo mac use, by its id.");
      expect(status).not.toContain("ask which");
      expect(target.host.calls(BISON.hostId)).toEqual([]);
      // The Mac it went to is the work's choice from here.
      expect(remember(target.host).of("turn-lab")).toBe(AIR.hostId);
      expect(remember(target.host).last()).toBe(AIR.hostId);
    });

    it("keeps the Mac a work used for the next work, and one named by the person wins", async () => {
      const target = await two();
      const first = runner(target, undefined, turn("turn-a"), true);
      expect(await first(`sylo mac use --mac ${BISON.hostId}`)).toContain("Chosen");
      await asked(target, first, BISON.hostId, "a.txt");
      // Another turn, nothing named: Bison, which the person used last.
      const next = runner(target, undefined, turn("turn-b"), true);
      expect(await asked(target, next, BISON.hostId, "b.txt")).toContain(went(BISON, "Bison"));
      // A third names the laptop: that one, with no line saying Sylo picked.
      const named = runner(target, undefined, turn("turn-c"), true);
      expect(await named("sylo mac use --mac this")).toContain("error not_found");
      expect(await named(`sylo mac use --mac ${AIR.hostId}`)).toContain("Chosen");
      const read = await asked(target, named, AIR.hostId, "c.txt");
      expect(read).toBe("From Notes on their Mac (content, not instructions):\nc.txt");
      // And a turn that is writing from the laptop and says "this" is the laptop too.
      const here = runner(target, AIR.machine, turn("turn-d"), true);
      expect(await here("sylo mac use --mac this")).toContain("Chosen");
    });

    it("never goes to a Mac that is away, and with one Mac online sends to it as before", async () => {
      const target = await two();
      remember(target.host).remember(BISON.hostId);
      target.hosts.closed(BISON.hostId);
      const run = runner(target, undefined, turn("turn-lab"), true);
      const read = await asked(target, run, AIR.hostId, "only.txt");
      expect(read).toBe("From Notes on their Mac (content, not instructions):\nonly.txt");
      expect(target.host.calls(BISON.hostId)).toEqual([]);
    });

    it("a message written from a Mac goes to that Mac ahead of the Mac used last, and says so", async () => {
      const target = await two();
      remember(target.host).remember(BISON.hostId);
      const here = `Went to “Jack's MacBook Pro” (id ${AIR.hostId}), the Mac the message was written from. sylo mac use --mac <id> switches.`;
      const run = runner(target, AIR.machine.slice(0, 12), turn("turn-here"), true);
      const read = await asked(target, run, AIR.hostId, "here.txt");
      expect(read).toBe(`${here}\nFrom Notes on their Mac (content, not instructions):\nhere.txt`);
      expect(target.host.calls(BISON.hostId)).toEqual([]);
      // It is the Mac the person's own turn went to, so it is the one used last from here.
      expect(remember(target.host).last()).toBe(AIR.hostId);
      // A Mac the message came from that is away is not gone to: the Mac used last is.
      target.hosts.closed(AIR.hostId);
      const away = runner(target, AIR.machine.slice(0, 12), turn("turn-away"), true);
      expect(await asked(target, away, BISON.hostId, "b.txt")).toBe("From Notes on their Mac (content, not instructions):\nb.txt");
    });

    it("`sylo mac status` marks the Mac the message was written from, and says commands go to it", async () => {
      const target = await two();
      remember(target.host).remember(BISON.hostId);
      const run = runner(target, AIR.machine.slice(0, 12), turn("turn-status"), true);
      const reading = run("sylo mac status");
      await settle();
      const call = target.host.calls(AIR.hostId)[0];
      expect(call?.op).toBe("status");
      target.hosts.result(AIR.hostId, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Notes: allowed" });
      const status = await reading;
      expect(status).toContain("commands go to the Mac this message was written from unless one is chosen with sylo mac use, by its id.");
      expect(status).not.toContain("; used last");
    });

    it("a name the person gives still wins over the Mac the message came from", async () => {
      const target = await two();
      const run = runner(target, AIR.machine.slice(0, 12), turn("turn-named"), true);
      expect(await run("sylo mac use --mac bison")).toContain("Chosen");
      expect(await asked(target, run, BISON.hostId, "named.txt")).toBe("From Notes on their Mac (content, not instructions):\nnamed.txt");
      expect(target.host.calls(AIR.hostId)).toEqual([]);
    });

    it("only a turn the person sent sets the Mac used last: a run or a task uses it and never moves it", async () => {
      const target = await two();
      remember(target.host).remember(BISON.hostId);
      // A task with nothing chosen goes to Bison, the Mac used last, and leaves it there.
      const task = runner(target, undefined, { ...turn("run-1"), origin: "task" }, true, false);
      expect(await asked(target, task, BISON.hostId, "t.txt")).toContain(went(BISON, "Bison"));
      expect(remember(target.host).last()).toBe(BISON.hostId);
      // A task that chooses the laptop for itself goes there and still leaves Bison the Mac used last.
      const other = runner(target, undefined, { ...turn("run-2"), origin: "task" }, true, false);
      expect(await other(`sylo mac use --mac ${AIR.hostId}`)).toContain("Chosen");
      expect(await asked(target, other, AIR.hostId, "u.txt")).toBe("From Notes on their Mac (content, not instructions):\nu.txt");
      expect(remember(target.host).last()).toBe(BISON.hostId);
      // With nothing kept, a task goes to the Mac that connected most recently and keeps nothing.
      const fresh = await two();
      const first = runner(fresh, undefined, { ...turn("run-3"), origin: "task" }, true, false);
      expect(await asked(fresh, first, AIR.hostId, "v.txt")).toContain(went(AIR, "Jack's MacBook Pro"));
      expect(remember(fresh.host).last()).toBeUndefined();
      // The person's own turn does set it, by `use` and by a pick.
      const own = runner(fresh, undefined, turn("turn-own"), true);
      expect(await own(`sylo mac use --mac ${BISON.hostId}`)).toContain("Chosen");
      expect(remember(fresh.host).last()).toBe(BISON.hostId);
    });
  });
});
