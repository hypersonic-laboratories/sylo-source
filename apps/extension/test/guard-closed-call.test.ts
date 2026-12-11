// A guard close is a stated outcome (the browser-box spec, rule 63): the call that was running when the guard shut the tab, or the next one that fails
// for it, ends `failed` with the `detail` `guard_<reason>`, never as a page that vanished. Through `ExtensionRuntime.run`, over a scripted Chrome.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import { FakeChrome } from "../../browser/src/broker/windows.fixtures.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

const SHOP = "https://shop.example.com/";

let counter = 0;
const call = (op: string, args: Record<string, unknown> = {}): RunningCall =>
  ({ callId: `g${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 21 }) as RunningCall;

type Came = { readonly text: string } | { readonly outcome: string; readonly code?: string; readonly detail?: string };

async function world() {
  const fake = new FakeChrome();
  /** What the guard says shut a tab, until a call asks (`closedBy` hands it over once). */
  const guard: { why: string | undefined; asked: number } = { why: undefined, asked: 0 };
  /** Commands that fail as a tab that is gone does. */
  const gone = new Set<string>();
  const cdp = Object.assign(fake, {
    offSize: async () => undefined,
    count: () => undefined,
    note: () => undefined,
    begin: () => undefined,
    applied: () => undefined,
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
    closedBy: () => {
      guard.asked += 1;
      const why = guard.why;
      guard.why = undefined;
      return why;
    },
  });
  const send = cdp.send.bind(cdp);
  cdp.send = async (method: string, params: Record<string, unknown> = {}, options = {}) => {
    if (gone.has(method)) {
      throw new Error("Debugger is not attached to the tab");
    }
    return method === "Page.captureScreenshot" ? { data: btoa("shot") } : send(method, params, options);
  };
  const channel: ViewChannel = { pinned: async () => true, expect: () => undefined, forget: () => undefined, send: () => true, listed: async () => true };
  const views = new ScreencastViews(cdp as unknown as DebuggerCdp, channel);
  const runtime = new ExtensionRuntime({
    cdp: cdp as unknown as DebuggerCdp,
    views,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    log: () => undefined,
    filler: { makeKey: () => ({ key: new Uint8Array(32), open: () => ({ ok: false as const, code: "none" }), drop: () => undefined }) },
  });
  const run = async (op: string, args: Record<string, unknown> = {}): Promise<Came> => {
    try {
      return { text: await runtime.run(call(op, args)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  expect(await run("open", { url: SHOP })).toHaveProperty("text");
  return { run, runtime, guard, gone };
}

describe("a call that ends because the guard shut the tab", () => {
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

  it("ends failed with the guard's reason, where it would have been a tab that vanished", async () => {
    const { run, guard, gone } = await world();
    gone.add("Page.navigate");
    guard.why = "unknown_answer";
    expect(await run("open", { url: `${SHOP}next` })).toEqual({ outcome: "failed", code: "failed", detail: "guard_unknown_answer" });
  });

  it("is told once: the next failure with no close behind it is as it was", async () => {
    const { run, guard, gone } = await world();
    gone.add("Page.navigate");
    guard.why = "private_answer";
    expect(await run("open", { url: `${SHOP}next` })).toMatchObject({ detail: "guard_private_answer" });
    const again = await run("open", { url: `${SHOP}again` });
    expect(again).toHaveProperty("outcome");
    expect(again).not.toHaveProperty("detail", expect.stringMatching(/^guard_/));
  });

  it("is no word of the guard's when nothing shut a tab", async () => {
    const { run, gone } = await world();
    gone.add("Page.navigate");
    const came = await run("open", { url: `${SHOP}next` });
    expect(came).toHaveProperty("outcome");
    expect(JSON.stringify(came)).not.toContain("guard_");
  });

  it("leaves a call that ended with a word of its own as it was, and the close for the call it belongs to", async () => {
    const { runtime, guard } = await world();
    const again = call("open", { url: `${SHOP}again` });
    await runtime.run(again);
    guard.why = "private_answer";
    // The same call, asked again by a worker that does not remember finishing it, is "restarted": that is its own word.
    await expect(runtime.run(again)).rejects.toMatchObject({ outcome: "failed", code: "failed", detail: "restarted" });
    expect(guard.why).toBe("private_answer");
  });

  it("leaves a call that went through as it was", async () => {
    const { run, guard } = await world();
    guard.why = "unknown_answer";
    expect(await run("tabs_list")).toHaveProperty("text");
  });
});
