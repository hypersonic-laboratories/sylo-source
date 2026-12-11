// A fill offer wakes the Sylo app on this computer (client protocol rule 825's `wake`), once a run, and never changes the offer: the host that
// throws, hangs or says `unavailable` leaves the offer exactly what it was, and no payment op asks for a wake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver, type FillPlace } from "../../browser/src/broker/browser.ts";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import { FakeChrome } from "../../browser/src/broker/windows.fixtures.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { MACHINE_HOST, wakeOf } from "../src/machine.ts";
import { ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

const SHOP = "https://shop.example.com/";

let counter = 0;
const call = (op: string, args: Record<string, unknown> = {}, minor = 21): RunningCall =>
  ({ callId: `w${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor }) as RunningCall;

type Ask = (host: string, message: object) => Promise<unknown>;

function world(askHost: Ask) {
  const fake = new FakeChrome();
  const cdp = Object.assign(fake, {
    offSize: async () => undefined,
    count: () => undefined,
    note: () => undefined,
    begin: () => undefined,
    applied: () => undefined,
    closedBy: () => undefined,
    between: async (apply: () => Promise<void>) => apply(),
    end: () => undefined,
    tabOfSession: () => 7,
    commitsOf: () => 0,
    drawnScaleOf: () => 1,
    restoreViewport: async () => undefined,
    deviceMetricsOf: () => undefined,
    stageUpload: () => "token",
    dropUpload: () => undefined,
    endAll: async () => undefined,
  });
  const channel: ViewChannel = {
    pinned: async () => true,
    expect: () => undefined,
    forget: () => undefined,
    send: () => true,
    listed: async () => true,
  };
  const views = new ScreencastViews(cdp as unknown as DebuggerCdp, channel);
  const filler = { makeKey: () => ({ key: new Uint8Array(32), open: () => ({ ok: false as const, code: "none" }), drop: () => undefined }) };
  const runtime = new ExtensionRuntime({
    cdp: cdp as unknown as DebuggerCdp,
    views,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    log: () => undefined,
    filler,
    askHost,
  });
  const offer = async (run: string): Promise<string> => runtime.run(call("fill_offer", { run }));
  return { fake, runtime, offer };
}

/** A password field in the first tab, as the driver reads it. */
async function placed(fake: FakeChrome, runtime: ExtensionRuntime, identifier = false): Promise<void> {
  await runtime.run(call("open", { url: `${SHOP}signin` }));
  const target = [...fake.targets.values()][0]?.id ?? "";
  const field = { key: "k", targetId: target, frameId: target, loaderId: `L${target}`, backendNodeId: 1, session: "S1" };
  vi.spyOn(BrowserDriver.prototype, "fillPlace").mockResolvedValue({
    field,
    // a username step's one field is its own username field (rule 78)
    username: identifier ? field : undefined,
    kind: "password",
    ...(identifier ? { identifier: true as const } : {}),
    origin: "https://shop.example.com",
    top: "https://shop.example.com",
    topLoader: `L${target}`,
  } satisfies FillPlace);
}

/** The offer without the pending fill's own id, which differs by offer. */
const shape = (text: string): unknown => {
  const { fill: _fill, ...rest } = JSON.parse(text) as Record<string, unknown>;
  return rest;
};

const WAKE = { v: 1, type: "wake" };

beforeEach(() => {
  const store: Record<string, unknown> = {};
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, store[key]])),
        set: async (items: Record<string, unknown>) => void Object.assign(store, items),
      },
    },
    tabs: { get: async () => ({ windowId: 1 }), update: async () => undefined, onActivated: { addListener: () => undefined } },
    windows: { update: async () => undefined },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  (globalThis as { chrome?: unknown }).chrome = undefined;
});

describe("a username step's offer", () => {
  it("says `identifier` on a connection of minor 37 or more and never below it, so an edge that cannot read a sixth member never meets one", async () => {
    const { fake, runtime } = world(async () => ({ v: 1, app: "running" }));
    await placed(fake, runtime, true);
    const at = async (minor: number): Promise<Record<string, unknown>> =>
      JSON.parse(await runtime.run(call("fill_offer", { run: "r1" }, minor))) as Record<string, unknown>;
    expect(await at(37)).toMatchObject({ field: "password", username: true, identifier: true });
    expect(await at(36)).not.toHaveProperty("identifier");
    expect(await at(36)).toMatchObject({ field: "password", username: true });
  });

  it("says nothing of the step for an ordinary password field", async () => {
    const { fake, runtime } = world(async () => ({ v: 1, app: "running" }));
    await placed(fake, runtime);
    expect(JSON.parse(await runtime.run(call("fill_offer", { run: "r1" }, 37)))).not.toHaveProperty("identifier");
  });
});

describe("a fill offer wakes the Sylo app", () => {
  it("sends exactly the wake, once for a run however many offers it makes, and again for another run", async () => {
    const ask = vi.fn<Ask>(async () => ({ v: 1, app: "running" }));
    const { fake, runtime, offer } = world(ask);
    await placed(fake, runtime);
    await offer("r1");
    await offer("r1");
    expect(ask.mock.calls).toEqual([[MACHINE_HOST, WAKE]]);
    await offer("r2");
    expect(ask).toHaveBeenCalledTimes(2);
    // a run whose fills ended wakes again at its next offer
    await runtime.run(call("fill_end", { run: "r1" }));
    await offer("r1");
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it("returns the same offer when the host throws, answers unavailable, or says the app opened", async () => {
    const plain = world(async () => ({ v: 1, app: "running" }));
    await placed(plain.fake, plain.runtime);
    const expected = shape(await plain.offer("r1"));
    for (const ask of [
      async () => {
        throw new Error("Specified native messaging host not found.");
      },
      () => {
        throw new Error("no sendNativeMessage");
      },
      async () => ({ v: 1, error: "unavailable" }),
      async () => ({ v: 1, app: "opened" }),
    ] as Ask[]) {
      const each = world(ask);
      await placed(each.fake, each.runtime);
      expect(shape(await each.offer("r1"))).toEqual(expected);
    }
  });

  it("returns the offer at once when the host never answers, and gives up on it after three seconds", async () => {
    const ask = vi.fn<Ask>(() => new Promise(() => undefined));
    const { fake, runtime, offer } = world(ask);
    await placed(fake, runtime);
    vi.useFakeTimers();
    const text = await offer("r1");
    expect(JSON.parse(text)).toMatchObject({ origin: "https://shop.example.com", field: "password" });
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends none from a payment op", async () => {
    const ask = vi.fn<Ask>(async () => ({ v: 1, app: "running" }));
    const { runtime } = world(ask);
    for (const op of ["pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end", "pay_again", "checkout_read", "checkout_submit"]) {
      await runtime.run(call(op, { run: "p1" })).catch(() => undefined);
    }
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("wakeOf", () => {
  it("asks for nothing but the type, and never rejects", async () => {
    const ask = vi.fn<Ask>(async () => {
      throw new Error("host crashed");
    });
    await expect(wakeOf(ask)).resolves.toBeUndefined();
    expect(ask).toHaveBeenCalledWith(MACHINE_HOST, { v: 1, type: "wake" });
  });

  it("stops waiting for a host that does not answer", async () => {
    vi.useFakeTimers();
    const pending = wakeOf(() => new Promise(() => undefined), 3000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(pending).resolves.toBeUndefined();
  });
});
