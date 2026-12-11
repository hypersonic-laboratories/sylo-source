// The person's own Chrome has the cloud box's eyes and hands (browser-box rules 183 to 185, 198, 200 and 203), through `ExtensionRuntime.run` over a scripted
// Chrome: it lists `look`, `look_part`, `hover`, `forward`, `reload`, `click_at`, `drag` and `extract` and carries each out by the box's own driver, with the
// box's blackout and secret-class fields, and it lists none of `keep`, the downloads or `read`, which stay the cloud box's.
import { readBoxLook, readBoxLookKept } from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "../../browser/src/broker/browser.ts";
import { type RunningCall, refused } from "../../browser/src/broker/calls.ts";
import type { SendOptions } from "../../browser/src/broker/cdp.ts";
import { EXTRACT_FUNCTION } from "../../browser/src/broker/extract.ts";
import { Filler, type FillerCore } from "../../browser/src/broker/filler.ts";
import { PayOps } from "../../browser/src/broker/pay-ops.ts";
import { FakeChrome } from "../../browser/src/broker/windows.fixtures.ts";
import { filledValues } from "../../browser/src/broker/wipe.ts";
import type { DebuggerCdp } from "../src/debugger-cdp.ts";
import { EXTENSION_OPS, ExtensionRuntime } from "../src/runtime.ts";
import { ScreencastViews, type ViewChannel } from "../src/views.ts";

const WHOLE = 42;
let counter = 0;
const call = (op: string, args: Record<string, unknown>, minor: number): RunningCall =>
  ({ callId: `h${++counter}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor }) as RunningCall;

type Ran = { readonly text?: string; readonly outcome?: string; readonly code?: string; readonly detail?: string };

/** A Chrome whose page has a password field beside a search box, and which answers the box's extract function with `rows`. */
class Page extends FakeChrome {
  rows: unknown[][] = [];
  override async send(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<unknown> {
    switch (method) {
      case "Accessibility.getFullAXTree":
        return {
          nodes: [
            { nodeId: "1", ignored: false, role: { value: "RootWebArea" }, name: { value: "" }, childIds: ["2", "3"] },
            // biome-ignore lint/style/useNamingConvention: a DevTools field name
            { nodeId: "2", parentId: "1", ignored: false, role: { value: "textbox" }, name: { value: "Password" }, backendDOMNodeId: 21, childIds: [] },
            // biome-ignore lint/style/useNamingConvention: a DevTools field name
            { nodeId: "3", parentId: "1", ignored: false, role: { value: "textbox" }, name: { value: "Search" }, backendDOMNodeId: 22, childIds: [] },
          ],
        };
      case "DOM.describeNode":
        this.sent.push({ method, params, sessionId: options.sessionId });
        return { node: { nodeName: "INPUT", attributes: ["type", params.backendNodeId === 21 ? "password" : "search"] } };
      case "DOM.resolveNode":
        this.sent.push({ method, params, sessionId: options.sessionId });
        return { object: { objectId: `node-${String(params.backendNodeId)}` } };
      case "Runtime.callFunctionOn":
        if (params.functionDeclaration === EXTRACT_FUNCTION) {
          this.sent.push({ method, params, sessionId: options.sessionId });
          return { result: { value: { rows: this.rows, more: 0, base: "https://shop.example.com/" } } };
        }
        return super.send(method, params, options);
      default:
        return super.send(method, params, options);
    }
  }
}

/**
 * What the page's scan for things to black out finds (each a box of a text field that holds something), and every cover put on, picture taken and cover
 * taken off, in order, with the boxes each cover was put over.
 */
function scanning(chrome: FakeChrome): { fields: number[][]; readonly order: string[]; readonly covers: string[] } {
  const state = { fields: [] as number[][], order: [] as string[], covers: [] as string[] };
  const send = chrome.send.bind(chrome);
  // What a call to Chrome is, for the order: a cover put on or taken off, a picture, or nothing to note.
  const noted = (method: string, expression: string): string | undefined => {
    if (method === "Page.captureScreenshot") {
      return "picture";
    }
    if (method !== "Runtime.evaluate" || !expression.includes("data-cover")) {
      return undefined;
    }
    return expression.includes("createElement") ? "cover" : "uncover";
  };
  chrome.send = async (method, params, options) => {
    const expression = String(params?.expression ?? "");
    if (method === "Runtime.evaluate" && expression.includes("createTreeWalker")) {
      chrome.sent.push({ method, params: params ?? {}, sessionId: options?.sessionId });
      return { result: { type: "object", value: { fields: state.fields, texts: [] } } };
    }
    const what = noted(method, expression);
    if (what !== undefined) {
      state.order.push(what);
    }
    if (what === "cover") {
      state.covers.push(expression);
    }
    return send(method, params, options);
  };
  return state;
}

function world(options: { readonly filler?: boolean } = {}) {
  const chrome = new Page();
  const cdp = Object.assign(chrome, {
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
  const runtime = new ExtensionRuntime({
    cdp: cdp as unknown as DebuggerCdp,
    views,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    log: () => undefined,
    ...(options.filler === true ? { filler: {} as FillerCore } : {}),
  });
  const run = async (op: string, args: Record<string, unknown> = {}, minor = WHOLE): Promise<Ran> => {
    try {
      return { text: await runtime.run(call(op, args, minor)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  const at = (url: string): void => {
    const tab = chrome.targets.get("T1");
    if (tab !== undefined) {
      tab.url = url;
    }
  };
  return { chrome, views, runtime, run, at };
}

/** The person holds the browser through a view, and the call meets their hands. */
function personHolds(views: ScreencastViews): void {
  vi.spyOn(views, "control", "get").mockReturnValue("person");
  vi.spyOn(views, "meetsHands").mockResolvedValue(true);
}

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
  filledValues.forget();
  (globalThis as { chrome?: unknown }).chrome = undefined;
});

describe("the ops the paired Chrome lists", () => {
  it("are the cloud box's eyes and hands, so the edge sends them here as to the cloud box", () => {
    const listed = world().runtime.ops;
    for (const op of ["look", "look_part", "hover", "forward", "reload", "click_at", "drag", "extract"]) {
      expect(EXTENSION_OPS, op).toContain(op);
      expect(listed, op).toContain(op);
    }
  });

  it("leave out a kept key, the downloads and a read, which stay the cloud box's", () => {
    for (const op of ["keep", "downloads", "download_part", "download_end", "read"]) {
      expect(EXTENSION_OPS, op).not.toContain(op);
    }
  });
});

describe("the pointer and the history", () => {
  it("hands hover, forward, reload, a press at a point, a probe anywhere and a drag to the box's driver, and its answer or refusal is the call's", async () => {
    const { run } = world();
    const acted: string[] = [];
    vi.spyOn(BrowserDriver.prototype, "act").mockImplementation(async (each) => {
      acted.push(`${each.op}${each.args.probe === true ? ":probe" : ""}`);
      if (each.op === "reload" && each.args.resend !== true) {
        throw refused("wrong_kind", "resends_form");
      }
      return `Did ${each.op}.`;
    });
    expect(await run("hover", { ref: "e1", role: "button", name: "Menu" })).toEqual({ text: "Did hover." });
    expect(await run("forward")).toEqual({ text: "Did forward." });
    expect(await run("reload")).toMatchObject({ outcome: "refused", code: "wrong_kind", detail: "resends_form" });
    expect(await run("reload", { resend: true })).toEqual({ text: "Did reload." });
    expect(await run("click_at", { x: 20, y: 30 })).toEqual({ text: "Did click_at." });
    expect(await run("click_at", { x: 21, y: 30, role: "button", name: "Book now" })).toEqual({ text: "Did click_at." });
    // a probe is answered wherever it points, not only at the point the last refusal named
    expect(await run("click_at", { x: 400, y: 90, probe: true })).toEqual({ text: "Did click_at." });
    expect(await run("drag", { x: 10, y: 10, "to-x": 200, "to-y": 10 })).toEqual({ text: "Did drag." });
    expect(acted).toEqual(["hover", "forward", "reload", "reload", "click_at", "click_at", "click_at:probe", "drag"]);
  });

  it("are refused, unsent, while the person holds the window through a view, as every op that acts in a page is", async () => {
    const { run, views } = world();
    const act = vi.spyOn(BrowserDriver.prototype, "act").mockResolvedValue("Did it.");
    personHolds(views);
    for (const [op, args] of [
      ["hover", { ref: "e1", role: "button", name: "Menu" }],
      ["forward", {}],
      ["reload", {}],
      ["click_at", { x: 20, y: 30 }],
      ["drag", { x: 10, y: 10, "to-x": 200, "to-y": 10 }],
    ] as const) {
      expect(await run(op, args), op).toMatchObject({ outcome: "refused", code: "person_active" });
    }
    expect(act).not.toHaveBeenCalled();
  });
});

describe("a look", () => {
  it("blacks out a filled field before the picture, as the cloud box does, and takes the cover off after it", async () => {
    const { chrome, run, at } = world();
    at("https://shop.example.com/account");
    const scan = scanning(chrome);
    scan.fields = [[20, 20, 200, 30]];
    const looked = await run("look");
    expect(readBoxLook(String(looked.text))?.window).toBe("w1");
    expect(scan.order[0]).toBe("cover");
    expect(scan.order.at(-1)).toBe("uncover");
    expect(scan.order).toContain("picture");
    expect(scan.covers[0]).toContain("[20,20,200,30]");
  });

  it("is dropped when a filled field shows up while the picture is taken", async () => {
    const { chrome, run, at } = world();
    at("https://shop.example.com/account");
    const scan = scanning(chrome);
    scan.fields = [[20, 20, 200, 30]];
    chrome.onSend = (method) => {
      if (method === "Page.captureScreenshot") {
        scan.fields = [
          [20, 20, 200, 30],
          [20, 200, 200, 30],
        ];
      }
    };
    expect(await run("look")).toMatchObject({ outcome: "refused", code: "changed" });
  });

  it("never pictures a tab with a fill or a payment pending", async () => {
    const fill = world({ filler: true });
    scanning(fill.chrome);
    vi.spyOn(Filler.prototype, "places").mockReturnValue([{ field: { targetId: "T1" } }]);
    expect(await fill.run("look")).toMatchObject({ outcome: "refused", code: "secret_field" });
    vi.restoreAllMocks();
    const pay = world();
    scanning(pay.chrome);
    vi.spyOn(PayOps.prototype, "pendingTargets").mockReturnValue(["T1"]);
    expect(await pay.run("look")).toMatchObject({ outcome: "refused", code: "secret_field" });
  });

  it("is refused, and takes no picture, while the person holds the window", async () => {
    const { chrome, run, views } = world();
    const scan = scanning(chrome);
    personHolds(views);
    expect(await run("look")).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(scan.order).not.toContain("picture");
  });

  it("taken in parts is kept here and handed out part by part to the window it is of, and no other", async () => {
    const { chrome, run } = world();
    scanning(chrome);
    chrome.shotBytes = (width, quality) => Math.round(width * 40 * ((quality ?? 45) / 70));
    const kept = readBoxLookKept(String((await run("look", { parts: true })).text));
    expect(kept).toBeDefined();
    const parts: string[] = [];
    for (let part = 1; part <= (kept?.parts ?? 0); part++) {
      const answer = await run("look_part", { look: kept?.look, part });
      expect(answer.text, `part ${part}`).toBeDefined();
      parts.push(String(answer.text));
    }
    expect(parts.length).toBeGreaterThan(1);
    expect(await run("look_part", { look: kept?.look, part: (kept?.parts ?? 0) + 1 })).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("look_part", { look: "k99", part: 1 })).toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("an extract", () => {
  it("runs the box's constant function with the password field as a node, and writes what it found masked and wiped", async () => {
    const { chrome, run, at } = world();
    at("https://shop.example.com/list");
    filledValues.add("hunter2hunter2");
    chrome.rows = [["Order 1 for card 4111 1111 1111 1111 and hunter2hunter2", "/o/1"]];
    const answer = await run("extract", { rows: "li.order", fields: ["title=a@text", "link=a@href"] });
    const written = JSON.parse(String(answer.text)) as { rows: string[][]; more: number };
    expect(written.rows[0]?.[0]).toMatch(/^Order 1 for card /u);
    expect(written.rows[0]?.[0]).not.toMatch(/4111|hunter2/u);
    expect(written.rows[0]?.[1]).toBe("https://shop.example.com/o/1");
    const [sent] = chrome.sentOf("Runtime.callFunctionOn").filter((each) => each.params.functionDeclaration === EXTRACT_FUNCTION);
    expect(sent?.params.arguments).toContainEqual({ objectId: "node-21" });
    expect(JSON.stringify(sent?.params.arguments)).not.toContain("node-22");
  });

  it("is refused on a page only the person acts on, before anything of it is read", async () => {
    const { chrome, run, at } = world();
    at("https://accounts.google.com/signin/v2");
    expect(await run("extract", { rows: "li", fields: ["t=@text"] })).toMatchObject({ outcome: "refused", code: "secret_field", detail: "person_only" });
    expect(chrome.sentOf("Runtime.callFunctionOn").filter((each) => each.params.functionDeclaration === EXTRACT_FUNCTION)).toEqual([]);
  });

  it("is an op a connection below minor 39 does not have", async () => {
    const { run } = world();
    expect(await run("extract", { rows: "li", fields: ["t=@text"] }, 38)).toMatchObject({ outcome: "refused", code: "unsupported" });
  });
});
