// What a person with Macs alone has read of their links (the `hosts` key) on each path of a call to a Mac: the words for a PC must add no read there.
// Each count is the one the same path makes without them, so a word taken from storage on a Mac's path fails here.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { Hands } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { decodeToHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DROP_BOUND_MS, type HostDetails, Hosts, type HostsHost, MAX_WAITING_CALLS, type Work } from "./hosts.ts";

const LINE = syloCommandLine({ testActions: false, hands: true });
const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const LINKS_KEY = "hosts";
const SECRET = "a".repeat(43);

/** A host whose storage counts the reads of the links. */
class CountingHost implements HostsHost {
  readonly #kv = new Map<string, unknown>();
  linkReads = 0;
  keys = true;
  readonly kv = {
    get: (key: string): unknown => {
      if (key === LINKS_KEY) {
        this.linkReads += 1;
      }
      return this.#kv.get(key);
    },
    put: (key: string, value: unknown): void => void this.#kv.set(key, structuredClone(value)),
  };
  readonly open = new Set<string>();
  readonly calls: HostCallFrame[] = [];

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
    if (decoded.ok && decoded.frame.type === "host_call") {
      this.calls.push(decoded.frame);
    }
    return true;
  }

  close(hostId: string): void {
    this.open.delete(hostId);
  }

  remember(_hostId: string, _details: HostDetails): void {}
  changed(): void {}
  connected(): void {}

  keysHeld(): boolean {
    return this.keys;
  }

  log(): void {}
}

const SIGNAL = new AbortController().signal;
const turn = (id = "turn-1"): Work => ({ id, origin: "turn", sliceEndsAt: () => undefined, asking: () => undefined });
const task = (id = "run-1"): Work => ({ ...turn(id), origin: "task", waitForHost: async () => undefined });

/** Macs linked (and online, with `ops`, unless `offline` names them): a person with Macs alone. */
async function macs(ids: readonly string[], options: { readonly ops?: readonly string[]; readonly offline?: readonly string[] } = {}) {
  const host = new CountingHost();
  const hosts = new Hosts(host);
  for (const id of ids) {
    expect(await hosts.admit(id, SECRET, "macos")).toBe(true);
    if (options.offline?.includes(id) !== true) {
      host.open.add(id);
      hosts.connected(id, { state: "ready", ops: options.ops ?? deviceHostOps, label: id });
    }
  }
  return { host, hosts };
}

/** The reads of the links that `run` makes, with every microtask it starts let run. */
async function readsOf(host: CountingHost, run: () => Promise<unknown>): Promise<number> {
  host.linkReads = 0;
  await run();
  await settle();
  return host.linkReads;
}

/** A call's refusal in the words a Mac's has. */
function refusedWith(message: string): unknown {
  return expect.objectContaining({ error: expect.objectContaining({ message }) });
}

const LOOK = { op: "look", args: { app: "Notes" } } as const;

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await Promise.resolve();
  }
}

async function command(hands: Hands, line: string): Promise<string> {
  const ctx = fakeContext({ now: NOW, hands }).ctx;
  return (await LINE.execute(line, { ctx, manuals: new ManualsRead(), signal: SIGNAL })).text;
}

/** Answers the latest call the host was sent. */
function answer(host: CountingHost, hosts: Hosts, hostId = "mac-a"): void {
  const call = host.calls.at(-1);
  hosts.result(hostId, { type: "host_result", callId: call?.callId ?? "", outcome: "done", text: "Notes window" });
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a person with Macs alone has read of their links", () => {
  it("as before for a sylo mac command and for a call of any op, done", async () => {
    const { host, hosts } = await macs(["mac-a"]);
    const look = await readsOf(host, async () => {
      const text = command(hosts.hands(turn()), "sylo mac look --app Notes");
      await settle();
      answer(host, hosts);
      expect(await text).toContain("Notes window");
    });
    const search = await readsOf(host, async () => {
      const done = hosts.hands(turn()).call({ op: "notes_search", args: { query: "milk", limit: 5 } }, { signal: SIGNAL });
      await settle();
      answer(host, hosts);
      expect(await done).toMatchObject({ outcome: "done" });
    });
    expect({ look, search }).toEqual({ look: 1, search: 1 });
  });

  it("as before for a call refused as an op the Mac doesn't list, as it is placed or as its turn in the line comes", async () => {
    const { host, hosts } = await macs(["mac-a"], { ops: ["look"] });
    const placed = await readsOf(host, async () => {
      const refused = await hosts.hands(turn()).call({ op: "notes_search", args: { query: "milk", limit: 5 } }, { signal: SIGNAL });
      expect(refused).toEqual({ outcome: "refused", code: "unsupported" });
    });
    const lined = await readsOf(host, async () => {
      const first = hosts.hands(turn()).call(LOOK, { signal: SIGNAL });
      const second = hosts.hands(turn("turn-2")).call(LOOK, { signal: SIGNAL });
      await settle();
      hosts.status("mac-a", { state: "ready", ops: [] });
      answer(host, hosts);
      await first;
      expect(await second).toEqual({ outcome: "refused", code: "unsupported" });
    });
    expect({ placed, lined }).toEqual({ placed: 1, lined: 3 });
  });

  it("as before for each error of a call that reaches no Mac", async () => {
    const none = await macs(["mac-a"], { offline: ["mac-a"] });
    const notConnected = await readsOf(none.host, () =>
      expect(none.hosts.hands(turn()).call(LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("No Mac is connected.")),
    );
    const chosenOffline = await readsOf(none.host, () =>
      expect(none.hosts.callOn("mac-a", turn(), LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("The Mac chosen for this isn't connected.")),
    );
    const two = await macs(["mac-a", "mac-b"]);
    const several = await readsOf(two.host, () =>
      expect(two.hosts.hands(turn()).call(LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("More than one Mac is online.")),
    );
    const sealed = await macs(["mac-a"]);
    sealed.host.keys = false;
    const unreachable = await readsOf(sealed.host, () =>
      expect(sealed.hosts.hands(turn()).call(LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("The Mac can't be reached right now.")),
    );
    expect({ notConnected, chosenOffline, several, unreachable }).toEqual({ notConnected: 1, chosenOffline: 0, several: 1, unreachable: 0 });
  });

  it("as before for a line too long, a call whose Mac went away while it waited or was out, and one the Mac was unlinked under", async () => {
    const full = await macs(["mac-a"]);
    for (let index = 0; index <= MAX_WAITING_CALLS; index++) {
      void full.hosts.callOn("mac-a", turn(`t${index}`), LOOK, { signal: SIGNAL }).catch(() => undefined);
    }
    await settle();
    const waiting = await readsOf(full.host, () =>
      expect(full.hosts.callOn("mac-a", turn(), LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("The Mac has too much waiting to do already.")),
    );

    const away = await macs(["mac-a"]);
    const out = away.hosts.hands(turn()).call(LOOK, { signal: SIGNAL });
    const behind = away.hosts.hands(turn("turn-2")).call(LOOK, { signal: SIGNAL });
    void out.catch(() => undefined);
    await settle();
    const closed = await readsOf(away.host, async () => {
      away.hosts.closed("mac-a");
      await expect(behind).rejects.toMatchObject({ error: { message: "No Mac is connected." } });
    });
    const awayEnd = await readsOf(away.host, async () => {
      await vi.advanceTimersByTimeAsync(DROP_BOUND_MS);
      await expect(out).rejects.toMatchObject({ error: { message: "No Mac is connected." } });
    });

    const unlinked = await macs(["mac-a"]);
    void unlinked.hosts
      .hands(turn())
      .call(LOOK, { signal: SIGNAL })
      .catch(() => undefined);
    const queued = unlinked.hosts.hands(turn("turn-2")).call(LOOK, { signal: SIGNAL });
    await settle();
    const unlink = await readsOf(unlinked.host, async () => {
      unlinked.hosts.unlink("mac-a", "client");
      await expect(queued).rejects.toMatchObject({ error: { message: "No Mac is connected." } });
    });

    const silent = await macs(["mac-a"]);
    silent.host.open.delete("mac-a");
    const unsent = await readsOf(silent.host, () =>
      expect(silent.hosts.hands(turn()).call(LOOK, { signal: SIGNAL })).rejects.toEqual(refusedWith("No Mac is connected.")),
    );
    expect({ waiting, closed, awayEnd, unlink, unsent }).toEqual({ waiting: 0, closed: 2, awayEnd: 0, unlink: 1, unsent: 1 });
  });

  it("as before for a wait: a turn's refused, and a task's sylo mac wait", async () => {
    const { host, hosts } = await macs(["mac-a"]);
    const refused = await readsOf(host, () =>
      expect(hosts.hands(turn()).waitForMac(5, SIGNAL)).rejects.toEqual(refusedWith("Only a task can wait for a Mac.")),
    );
    const waited = await readsOf(host, async () => {
      expect(await command(hosts.hands(task()), "sylo mac wait --minutes 5")).toBe("A Mac is online already: carry on.");
    });
    expect({ refused, waited }).toEqual({ refused: 0, waited: 1 });
  });
});
