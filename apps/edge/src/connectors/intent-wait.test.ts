// How a command waits for a device's sub-intent naming `connectors` (commands spec, rule 45), on a fake host and a fake clock: what a task's command is
// answered when no device answers in 20 seconds, an ask kept open from earlier work being told again so a device that could not sign it then signs it now,
// and how long a turn's command waits for a phone that is connected but slow to sign, or on its way back.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { type ConnectorsHost, INTENT_RECONNECT_MS, INTENT_TURN_WAIT_MS, INTENT_WAIT_MS, type IntentWait, SyloConnectors } from "./connectors.ts";
import type { ConnectorStore } from "./store.ts";

interface Rig {
  readonly connectors: SyloConnectors;
  readonly told: ServerFrame[];
  readonly logged: string[];
  /** Why each answer that the phone is needed was given, in order. */
  readonly whys: unknown[];
  /** A device's sub-intent arrives: held from now on, and handed to the connectors as a session frame would. */
  open(): void;
}

/** Whether a full device is connected now, and when one last was; by default one is, and always has been. */
interface Devices {
  readonly online?: () => boolean;
  readonly lastOnline?: () => number | undefined;
}

function rig(devices: Devices = {}): Rig {
  const told: ServerFrame[] = [];
  const logged: string[] = [];
  const whys: unknown[] = [];
  const kv = new Map<string, unknown>();
  let live: LiveIntent | undefined;
  // Nothing sealed opens here: what a command reads under the sub-intent is beside the point, only whether it got one.
  const keys = {
    liveFor: () => live,
    holds: () => live !== undefined,
    open: () => {
      throw new Error("not opened here");
    },
  } as unknown as SyloKeys;
  // One account is held, and the backend's list has not been read: a command asks the devices.
  const store = {
    watch: () => undefined,
    records: () => [{ id: "c1", version: 1, pending: false, envelope: new Uint8Array([1]) }],
    flows: () => [],
    removals: () => [],
  } as unknown as ConnectorStore;
  const host = {
    store,
    kv: { get: (key: string) => kv.get(key), put: (key: string, value: unknown) => void kv.set(key, value), delete: (key: string) => kv.delete(key) },
    keys,
    log: (event: string, fields?: { why?: unknown }) => {
      logged.push(event);
      if (event === "intent.needs_phone") {
        whys.push(fields?.why);
      }
    },
    broadcast: (frame: ServerFrame) => void told.push(frame),
    keepAlive: (work: Promise<unknown>) => void work.catch(() => undefined),
    report: () => undefined,
    now: () => Date.now(),
    online: devices.online ?? (() => true),
    ...(devices.lastOnline === undefined ? {} : { lastOnline: devices.lastOnline }),
  } as unknown as ConnectorsHost;
  const connectors = new SyloConnectors(host);
  return {
    connectors,
    told,
    logged,
    whys,
    open: () => {
      live = { scopes: [{ scope: "connectors" }], exp: Date.now() + 3_600_000, kind: "sub" } as unknown as LiveIntent;
      connectors.intentOpened(live);
    },
  };
}

/** The handlers' `accounts` for `wait`, which every host's handlers have: the call waits for a sub-intent as any connection's does. */
function accountsOf(connectors: SyloConnectors, wait: IntentWait): (signal: AbortSignal) => Promise<unknown> {
  const { accounts } = connectors.handlers(wait);
  if (accounts === undefined) {
    throw new Error("the handlers list no accounts");
  }
  return (signal) => accounts("mail", "act", signal);
}

const opens = (told: readonly ServerFrame[]): string[] =>
  told.flatMap((frame) => (frame.type === "intent_request" && frame.state === "open" ? [frame.requestId] : []));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a task's command that no device answers", () => {
  it("is told after 20 seconds that the phone is needed and nothing ran, with a hint not to run it again", async () => {
    const { connectors, logged } = rig();
    const signal = new AbortController().signal;
    const waited = accountsOf(connectors, "background")(signal);
    const caught = waited.then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    await vi.advanceTimersByTimeAsync(INTENT_WAIT_MS - 1);
    await vi.advanceTimersByTimeAsync(1);
    const error = (await caught) as { error: { code: string; message: string; hint?: string } };
    expect(error.error.code).toBe("unavailable");
    expect(error.error.message).toMatch(
      /^This needs the person's phone to open their connected accounts, and it did not answer in 20 seconds\. Nothing ran\.$/,
    );
    expect(error.error.hint).toMatch(/^Running it again will wait the same\. Say in a line that you need their phone for it/);
    expect(logged).toContain("intent.needs_phone");
  });

  it("is not told when the phone answers later: the conversation never saw the command", async () => {
    const { connectors, open } = rig();
    const waited = accountsOf(connectors, "background")(new AbortController().signal);
    waited.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(INTENT_WAIT_MS);
    open();
    expect(await connectors.outcomes.pending()).toEqual([]);
  });
});

describe("an ask still open from earlier work", () => {
  it("is told again, with its own id, when a task's command waits on it, and the device's answer then serves the command", async () => {
    const { connectors, told, open } = rig();
    const first = accountsOf(connectors, "background")(new AbortController().signal);
    first.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(INTENT_WAIT_MS);
    expect(opens(told)).toHaveLength(1);
    // The ask is kept open past the wait, for a phone that comes back: a later command finds it open, and tells it again.
    const second = accountsOf(connectors, "background")(new AbortController().signal);
    const [id] = opens(told);
    expect(opens(told)).toEqual([id, id]);
    open();
    await expect(second).resolves.toBeDefined();
  });

  it("is told again as a turn begins, and the turn's command waits from then rather than being answered at once", async () => {
    const { connectors, told, open } = rig();
    connectors.warm();
    await vi.advanceTimersByTimeAsync(INTENT_WAIT_MS);
    connectors.warm();
    expect(opens(told)).toHaveLength(2);
    const waited = accountsOf(connectors, "turn")(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(INTENT_TURN_WAIT_MS / 2);
    open();
    await expect(waited).resolves.toBeDefined();
  });

  it("is not told again while a sub-intent is live", async () => {
    const { connectors, told, open } = rig();
    connectors.warm();
    open();
    connectors.warm();
    await accountsOf(connectors, "background")(new AbortController().signal);
    expect(opens(told)).toHaveLength(1);
  });
});

/** Where a waited-for promise stands, read without waiting for it. */
function watch(waited: Promise<unknown>): { readonly settled: () => "pending" | "resolved" | "rejected"; readonly error: () => unknown } {
  let state: "pending" | "resolved" | "rejected" = "pending";
  let error: unknown;
  waited.then(
    () => {
      state = "resolved";
    },
    (thrown: unknown) => {
      state = "rejected";
      error = thrown;
    },
  );
  return { settled: () => state, error: () => error };
}

const needsPhone = /^This needs the person's phone to open their connected accounts, and it has not answered\. Nothing ran\.$/;

describe("a turn's command and a phone that is connected but slow to sign", () => {
  it("is served when the phone signs four seconds after the ask, as a phone launched cold does", async () => {
    const { connectors, open } = rig();
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(waited.settled()).toBe("pending");
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.settled()).toBe("resolved");
  });

  it("is answered that the phone is needed once the wait since the ask has passed, and not before", async () => {
    const { connectors, whys } = rig();
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(INTENT_TURN_WAIT_MS - 1);
    expect(waited.settled()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(waited.settled()).toBe("rejected");
    const { error } = waited.error() as { error: { code: string; message: string } };
    expect(error.code).toBe("unavailable");
    expect(error.message).toMatch(needsPhone);
    expect(whys).toEqual(["silent"]);
  });

  it("waits only what is left of it when the turn's ask went out earlier", async () => {
    const { connectors } = rig();
    connectors.warm();
    await vi.advanceTimersByTimeAsync(INTENT_TURN_WAIT_MS - 1_000);
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(waited.settled()).toBe("rejected");
  });

  it("is let go of with the turn's own reason when the turn is stopped during the wait", async () => {
    const { connectors, whys } = rig();
    connectors.warm();
    const stop = new AbortController();
    const waited = watch(accountsOf(connectors, "turn")(stop.signal));
    await vi.advanceTimersByTimeAsync(2_000);
    const reason = new Error("stopped");
    stop.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.settled()).toBe("rejected");
    expect(waited.error()).toBe(reason);
    expect(whys).toEqual([]);
  });
});

describe("a turn's command and no device connected", () => {
  it("waits for a phone connected ten seconds ago, and is served when it comes back three seconds on", async () => {
    let online = false;
    const left = Date.now() - 10_000;
    const { connectors, open } = rig({ online: () => online, lastOnline: () => left });
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(waited.settled()).toBe("pending");
    online = true;
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.settled()).toBe("resolved");
  });

  it("is answered that the phone is needed, as away, when the phone on its way back does not come in the wait", async () => {
    const left = Date.now() - 10_000;
    const { connectors, whys } = rig({ online: () => false, lastOnline: () => left });
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(INTENT_TURN_WAIT_MS - 1);
    expect(waited.settled()).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(waited.settled()).toBe("rejected");
    expect(whys).toEqual(["away"]);
  });

  it("is answered at once when the phone has been away ten minutes", async () => {
    const left = Date.now() - 10 * 60_000;
    const { connectors, whys } = rig({ online: () => false, lastOnline: () => left });
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.settled()).toBe("rejected");
    expect((waited.error() as { error: { message: string } }).error.message).toMatch(needsPhone);
    expect(whys).toEqual(["away"]);
  });

  it("is answered at once just past the minute a phone on its way back is waited for", async () => {
    const left = Date.now() - INTENT_RECONNECT_MS - 1;
    const { connectors } = rig({ online: () => false, lastOnline: () => left });
    connectors.warm();
    const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.settled()).toBe("rejected");
  });

  it("is answered at once when this object has seen no device, and when its host can't say", async () => {
    for (const devices of [{ online: () => false, lastOnline: () => undefined }, { online: () => false }]) {
      const { connectors, whys } = rig(devices);
      connectors.warm();
      const waited = watch(accountsOf(connectors, "turn")(new AbortController().signal));
      await vi.advanceTimersByTimeAsync(0);
      expect(waited.settled()).toBe("rejected");
      expect(whys).toEqual(["away"]);
    }
  });

  it("is let go of with the turn's own reason when the turn is stopped while it waits for a phone on its way back", async () => {
    const left = Date.now() - 10_000;
    const { connectors } = rig({ online: () => false, lastOnline: () => left });
    connectors.warm();
    const stop = new AbortController();
    const waited = watch(accountsOf(connectors, "turn")(stop.signal));
    await vi.advanceTimersByTimeAsync(1_000);
    const reason = new Error("stopped");
    stop.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(waited.error()).toBe(reason);
  });
});
