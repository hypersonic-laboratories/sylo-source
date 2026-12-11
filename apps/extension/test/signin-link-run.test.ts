// The emailed sign-in link in the paired Chrome (browser-box rule 190), through `ExtensionRuntime.run` over a scripted Chrome: the op is listed, and it is
// run by the driver that also refuses another site, so the paired Chrome opens a link no differently than the cloud box does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "../../browser/src/broker/browser.ts";
import { type RunningCall, refused } from "../../browser/src/broker/calls.ts";
import { FakeChrome } from "../../browser/src/broker/windows.fixtures.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { EXTENSION_OPS, ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

let counter = 0;
const call = (op: string, args: Record<string, unknown> = {}): RunningCall =>
  ({ callId: `p${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 30 }) as RunningCall;

function world() {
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
  const channel: ViewChannel = { pinned: async () => true, expect: () => undefined, forget: () => undefined, send: () => true, listed: async () => true };
  const views = new ScreencastViews(cdp as unknown as DebuggerCdp, channel);
  const runtime = new ExtensionRuntime({ cdp: cdp as unknown as DebuggerCdp, views, start: "AAAAAAAAAAAAAAAAAAAAAA", log: () => undefined });
  const run = async (
    op: string,
    args: Record<string, unknown> = {},
  ): Promise<{ readonly text?: string; readonly outcome?: string; readonly code?: string; readonly detail?: string }> => {
    try {
      return { text: await runtime.run(call(op, args)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  return { runtime, run };
}

describe("the emailed sign-in link in the paired Chrome", () => {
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
    (globalThis as { chrome?: unknown }).chrome = undefined;
  });

  it("lists open_signin_link, so the edge opens a link in this Chrome as in the cloud box", () => {
    expect(EXTENSION_OPS).toContain("open_signin_link");
    expect(world().runtime.ops).toContain("open_signin_link");
  });

  it("hands the call to the driver and returns what it says, and a refusal of the driver is the call's refusal", async () => {
    const { run } = world();
    const opened: string[] = [];
    const spy = vi.spyOn(BrowserDriver.prototype, "openSigninLink").mockImplementation(async (each) => {
      opened.push(String(each.args.run));
      if (each.args.url === "https://elsewhere.example/x") {
        throw refused("unsafe_frame");
      }
      return JSON.stringify({ opened: true, url: "https://shop.example" });
    });
    expect(await run("open_signin_link", { run: "r1", url: "https://shop.example/magic?t=abc" })).toEqual({
      text: JSON.stringify({ opened: true, url: "https://shop.example" }),
    });
    expect(await run("open_signin_link", { run: "r1", url: "https://elsewhere.example/x" })).toMatchObject({ outcome: "refused", code: "unsafe_frame" });
    expect(opened).toEqual(["r1", "r1"]);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
