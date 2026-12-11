// What the extension's link does to a pending payment (browser-box spec, rule 94): the person takes minutes on their device between the offer and the
// start, and the link to the edge may blink in that time. A blink, or the same pairing connecting again, leaves a pending payment alone; every deliberate end
// of the link (the edge's word, a Disconnect, the person's Cancel, the pairing taken away or another pairing made) ends it with the rest of Sylo's work in Chrome.
// The link is the real runner on a stand-in socket; the runtime is the real one over a driver that only answers the offer.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "../../browser/src/broker/browser.ts";
import type { Calls, RunningCall } from "../../browser/src/broker/calls.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import type { Link, LinkStore } from "../src/link.ts";
import { LinkRunner } from "../src/link-run.ts";
import type { PairHost } from "../src/pair-host.ts";
import type { PayApprovals } from "../src/pay-approval.ts";
import { ExtensionRuntime } from "../src/runtime.ts";
import type { ScreencastViews } from "../src/views.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);
const GRANT = new Uint8Array(32).fill(2);
const BOX_OPEN = '{"v":1,"type":"box_open"}';
const BOX_ADMITTED = '{"v":1,"type":"box_admitted","exp":1}';

class FakeSocket {
  static readonly instances: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  readonly sent: string[] = [];
  readonly #listeners = new Map<string, ((event: never) => void)[]>();

  readonly url: string;
  readonly protocols: string[];

  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.#emit("open", {});
  }

  say(text: string): void {
    this.#emit("message", { data: text });
  }

  shut(code: number): void {
    this.readyState = 3;
    this.#emit("close", { code, reason: "" });
  }

  #emit(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event as never);
    }
  }
}

const paired = (): Link => ({
  edge: "wss://edge.example.com/box",
  token: "token",
  hostId: encodeBase64url(GRANT),
  grant: encodeBase64url(new Uint8Array([4, 4])),
  label: "Work Mac",
  exp: NOW + 604_800_000,
});

interface World {
  readonly runner: LinkRunner;
  readonly items: Map<string, unknown>;
  readonly ended: string[];
  /** A payment offered in the person's Chrome, pending; `alive` says whether it still is (a start with no proof is refused `bad_seal` while it is, `not_found` once it is gone). */
  offer(): Promise<() => Promise<boolean>>;
}

const runners: LinkRunner[] = [];

function world(): World {
  const items = new Map<string, unknown>([
    ["link", paired()],
    ["pairing.account", encodeBase64url(new Uint8Array(32).fill(1))],
    ["pairing.head", encodeBase64url(new Uint8Array([9, 9]))],
  ]);
  const store: LinkStore = {
    get: async (keys) => Object.fromEntries(keys.map((key) => [key, items.get(key)])),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) {
        items.set(key, value);
      }
    },
    remove: async (keys) => {
      for (const key of keys) {
        items.delete(key);
      }
    },
  };
  const pair = {
    adopt: () => undefined,
    connection: () => undefined,
    undoable: () => undefined,
    forgetLocal: () => undefined,
    keeps: () => 0,
    dropKey: async () => undefined,
    sessionKey: async () => ({ publicKey: new Uint8Array(65), sign: async () => new Uint8Array(64) }),
  } as unknown as PairHost;
  const driver = {
    watchMoves: () => undefined,
    payPlace: async () => ({
      field: { targetId: "tab-1", key: "key-1", host: "tab-1" },
      frame: { origin: "https://js.stripe.com" },
      top: { origin: "https://shop.example.com" },
    }),
  };
  vi.spyOn(BrowserDriver, "attach").mockResolvedValue(driver as unknown as BrowserDriver);
  const cdp = {
    begin: () => undefined,
    end: () => undefined,
    applied: () => undefined,
    closedBy: () => undefined,
    on: () => () => undefined,
  } as unknown as DebuggerCdp;
  const views = { control: "sylo", noteWindow: () => undefined } as unknown as ScreencastViews;
  const runtime = new ExtensionRuntime({
    cdp,
    views,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    log: () => undefined,
    approvals: { began: async () => undefined } as unknown as PayApprovals,
  });
  const ended: string[] = [];
  let counter = 0;
  const call = (op: string, args: Record<string, unknown>): RunningCall =>
    ({ callId: `l${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 21 }) as RunningCall;
  const calls = { opened: () => 1, closed: () => undefined, receive: () => undefined } as unknown as Calls;
  const runner = new LinkRunner({
    calls: () => calls,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    store,
    own: [{ edge: paired().edge, api: undefined }],
    pair,
    crypto: async () => ({}) as SyloCrypto,
    devLink: async () => undefined,
    // The wiring of background.ts: the running call's driver is let go of by the runtime, and the debugger's tabs are closed.
    stopCall: () => {
      ended.push("stopCall");
      runtime.stop();
    },
    endAll: async () => void ended.push("endAll"),
    log: () => undefined,
    now: () => NOW,
    random: () => 0.5,
  });
  runners.push(runner);
  return {
    runner,
    items,
    ended,
    offer: async () => {
      const run = `run-${++counter}`;
      const offered = JSON.parse(await runtime.run(call("pay_offer", { run }))) as { pay: string };
      return async () => {
        const answer = await runtime.run(call("pay_start", { run, pay: offered.pay })).then(
          () => "started",
          (error: { code?: string }) => error.code,
        );
        return answer === "bad_seal";
      };
    },
  };
}

/** A link that connected, was admitted and whose box opened: the state in which Sylo works in this Chrome. */
async function working(w: World): Promise<FakeSocket> {
  const before = FakeSocket.instances.length;
  w.runner.connect();
  await vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(before));
  const socket = FakeSocket.instances.at(-1) as FakeSocket;
  socket.open();
  socket.say(BOX_ADMITTED);
  socket.say(BOX_OPEN);
  return socket;
}

beforeEach(() => {
  FakeSocket.instances.length = 0;
  vi.stubGlobal("WebSocket", FakeSocket);
  // The runtime keeps the calls it answered in the browser's session storage.
  const kept: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, kept[key]])),
        set: async (items: Record<string, unknown>) => void Object.assign(kept, items),
      },
    },
  });
});

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.end("test over")));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a pending payment and the link to the edge", () => {
  it("is left alone by a blink of the link, and by the same pairing connecting again", async () => {
    vi.useFakeTimers();
    try {
      const w = world();
      const first = await working(w);
      const alive = await w.offer();
      // The edge's side goes away without a close frame (an instance restart): the runner connects again at once, then again after a longer drop.
      first.shut(1006);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(FakeSocket.instances).toHaveLength(2);
      const second = FakeSocket.instances[1] as FakeSocket;
      second.open();
      second.say(BOX_ADMITTED);
      second.say(BOX_OPEN);
      second.shut(1006);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(3);
      // The service worker waking to a link that stands changes nothing either.
      await w.runner.ensure();
      expect(w.ended).toEqual([]);
      expect(await alive()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends with the rest of Sylo's work when the edge says the link is over", async () => {
    for (const frame of ['{"v":1,"type":"box_end","reason":"removed"}', '{"v":1,"type":"host_end","reason":"unlinked"}']) {
      const w = world();
      const socket = await working(w);
      const alive = await w.offer();
      socket.say(frame);
      await vi.waitFor(() => expect(w.ended).toContain("endAll"));
      expect(await alive()).toBe(false);
    }
  });

  it("ends when the person disconnects, and when they cancel on Chrome's bar", async () => {
    const disconnected = world();
    await working(disconnected);
    const gone = await disconnected.offer();
    await disconnected.runner.disconnect();
    expect(disconnected.ended).toEqual(["stopCall", "endAll"]);
    expect(await gone()).toBe(false);

    const cancelled = world();
    await working(cancelled);
    const stopped = await cancelled.offer();
    cancelled.runner.cancelled();
    expect(cancelled.ended).toEqual(["stopCall"]);
    expect(await stopped()).toBe(false);
  });

  it("ends when the pairing is taken away, and when another pairing is made", async () => {
    const taken = world();
    await working(taken);
    const lost = await taken.offer();
    taken.items.delete("link");
    await taken.runner.linkChanged(undefined);
    expect(taken.ended).toContain("endAll");
    expect(await lost()).toBe(false);

    const other = world();
    await working(other);
    const replaced = await other.offer();
    await other.runner.linkChanged({ ...paired(), hostId: encodeBase64url(new Uint8Array(32).fill(3)), grant: encodeBase64url(new Uint8Array([5, 5])) });
    await vi.waitFor(() => expect(other.ended).toContain("endAll"));
    expect(await replaced()).toBe(false);
  });
});
