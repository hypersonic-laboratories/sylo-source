// Window views (the browser-box spec, change `window-views`) against a scripted Chrome of several windows and the real runtime: each view streams its own
// window's current tab by DevTools and is held on its own, with control per window, and neko, the relay and the display have nothing to do with it.
import { WINDOW_VIEWS_MINOR } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Neko } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import type { ServerWebSocket } from "./websocket.ts";
import { FakeChrome } from "./windows.fixtures.ts";

vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = WINDOW_VIEWS_MINOR): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor };
}

/** A JPEG of this size (its start-of-frame marker is all the broker reads of it) whose bytes differ with `tag`. */
function jpeg(w: number, h: number, tag = 0): Uint8Array {
  const bytes = new Uint8Array(900);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff]);
  bytes[40] = tag;
  bytes.set([0xff, 0xd9], bytes.length - 2);
  return bytes;
}

/** The view's connection as the broker sees it: what it was sent, and the person's messages into it. */
class Connection {
  readonly sent: (string | Uint8Array)[] = [];
  open = true;
  buffered = 0;
  #message: ((data: string | Uint8Array) => void) | undefined;
  #closed: (() => void) | undefined;
  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }
  close(): void {
    this.open = false;
  }
  listen(handlers: { message: (data: string | Uint8Array) => void; close: () => void }): void {
    this.#message = handlers.message;
    this.#closed = handlers.close;
  }
  /** The peer drops the connection: the view's own close handler runs. */
  drop(): void {
    this.open = false;
    this.#closed?.();
  }
  say(event: string, payload?: unknown): void {
    this.#message?.(JSON.stringify(payload === undefined ? { event } : { event, payload }));
  }
  /** The JSON events sent so far, as `[event, payload]`. */
  get events(): [string, Record<string, unknown>][] {
    return this.sent
      .filter((each): each is string => typeof each === "string")
      .map((each) => {
        const { event, payload } = JSON.parse(each) as { event: string; payload: Record<string, unknown> };
        return [event, payload];
      });
  }
  get pictures(): Uint8Array[] {
    return this.sent.filter((each): each is Uint8Array => typeof each !== "string");
  }
}

interface World {
  readonly runtime: BoxRuntime;
  readonly chrome: FakeChrome;
  readonly neko: { logins: string[] };
  run(op: string, args?: Record<string, unknown>, minor?: number): Promise<{ text?: string; outcome?: string; code?: string }>;
  /** A window view's connection, joined: `ask` also asks for its pictures. */
  join(view: string, ask?: boolean): Connection;
  /** The DevTools session of a window's tab, by the tab's target. */
  session(target: string): string;
}

async function world(options: { relay?: boolean } = {}): Promise<World> {
  const chrome = new FakeChrome();
  const logins: string[] = [];
  const neko = {
    start: async () => undefined,
    stop: async () => undefined,
    login: async (view: string) => {
      logins.push(view);
      return { id: view, token: view };
    },
    give: async () => undefined,
    clearClipboard: async () => undefined,
    reset: async () => undefined,
    remove: async () => undefined,
    relayCounts: () => undefined,
  };
  const runtime = new BoxRuntime({
    chrome: {
      start: async () => chrome as unknown as Cdp,
      stop: async () => undefined,
      running: true,
      version: "150.0",
      sandboxed: async () => true,
    } as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile: "/nowhere",
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    reach: async () => ({ udp: null, tls: null }),
  });
  await runtime.start();
  const run: World["run"] = async (op, args = {}, minor = WINDOW_VIEWS_MINOR) => {
    try {
      return { text: await runtime.run(call(op, args, minor)) };
    } catch (error) {
      const { outcome, code } = error as { outcome: string; code?: string };
      return { outcome, ...(code === undefined ? {} : { code }) };
    }
  };
  if (options.relay === true) {
    await run("relay_set", { urls: ["turn:turn.example.com:3478"], username: "u", credential: "c" });
  }
  return {
    runtime,
    chrome,
    neko: { logins },
    run,
    join: (view, ask = true) => {
      const connection = new Connection();
      runtime.views.join(view, connection as unknown as ServerWebSocket);
      if (ask) {
        connection.say("sylo/pictures", { on: true });
      }
      return connection;
    },
    session: (target) => chrome.targets.get(target)?.session ?? "",
  };
}

const started = (chrome: FakeChrome, session: string): boolean => chrome.sentOf("Page.startScreencast").some((each) => each.sessionId === session);
const inputs = (chrome: FakeChrome): { method: string; sessionId: string | undefined; params: Readonly<Record<string, unknown>> }[] =>
  chrome.sent.filter((each) => each.method.startsWith("Input.")).map(({ method, sessionId, params }) => ({ method, sessionId, params }));

afterEach(() => {
  vi.useRealTimers();
});

/** Three windows (w1 in front, w2 and w3 behind), a window view on each, their connections joined, and a first picture in each. */
async function three(): Promise<{ w: World; conns: Connection[] }> {
  const w = await world();
  await w.run("window_new");
  await w.run("window_new");
  const conns: Connection[] = [];
  for (const [view, window] of [
    ["va", "w1"],
    ["vb", "w2"],
    ["vc", "w3"],
  ] as const) {
    expect(await w.run("view_open", { view, window, screencast: true })).toEqual({ text: `{"view":"${view}","window":"${window}"}` });
    conns.push(w.join(view));
  }
  await vi.waitFor(() => expect(["T1", "T2", "T3"].every((target) => started(w.chrome, w.session(target)))).toBe(true), { timeout: 3000 });
  // every window's page has its own size, so a view's input is scaled by its own window's picture
  w.chrome.screencastFrame("T1", jpeg(640, 400, 1), { width: 1280, height: 800 });
  w.chrome.screencastFrame("T2", jpeg(500, 500, 2), { width: 1000, height: 1000 });
  w.chrome.screencastFrame("T3", jpeg(300, 600, 3), { width: 300, height: 600 });
  await vi.waitFor(() => expect(conns.every((each) => each.pictures.length > 0)).toBe(true), { timeout: 3000 });
  return { w, conns };
}

describe("window views: a view of one window, served by the broker", () => {
  it("opens with no relay and no neko session, answers view_show as shown, and tells the client what neko would", async () => {
    const w = await world();
    expect(await w.run("view_open", { view: "v1", window: "w1", screencast: true })).toEqual({ text: '{"view":"v1","window":"w1"}' });
    // a neko view still needs the relay
    expect(await w.run("view_open", { view: "n1" })).toMatchObject({ outcome: "refused", code: "no_relay" });
    expect(w.neko.logins).toEqual([]);
    // a window that is not there is refused before the view opens
    expect(await w.run("view_open", { view: "v2", window: "w9", screencast: true })).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await w.run("view_open", { view: "v1", window: "w1", screencast: true })).toMatchObject({ outcome: "refused", code: "exists" });
    expect(await w.run("view_show", { view: "v1" }, 36)).toEqual({ text: '{"view":"v1","shown":true}' });
    const connection = w.join("v1");
    const [first] = connection.events;
    expect(first?.[0]).toBe("system/init");
    expect(first?.[1]).toMatchObject({ session_id: "window-v1", control_host: { has_host: false } });
    expect(first?.[1]?.screen_size).toMatchObject({ width: expect.any(Number), height: expect.any(Number) });
    expect(w.chrome.sentOf("Page.startScreencast").map((each) => each.sessionId)).toEqual([w.session("T1")]);
    expect(await w.run("health", {}, 36)).toMatchObject({ text: expect.stringContaining('"views":1') });
  });

  it("holds each window on its own: A holds w1 and B holds w2, input lands in its own tab alone, and only w1 and w2 refuse", async () => {
    const { w, conns } = await three();
    const [a, b] = conns as [Connection, Connection, Connection];
    expect(await w.run("view_control", { view: "va", control: "person" })).toEqual({
      text: '{"view":"va","control":"person","holder":"va","holders":{"w1":"va"}}',
    });
    expect(await w.run("view_control", { view: "vb", control: "person" })).toEqual({
      text: '{"view":"vb","control":"person","holder":"vb","holders":{"w1":"va","w2":"vb"}}',
    });
    expect(w.runtime.views.windows.holders()).toEqual({ w1: "va", w2: "vb" });
    const before = inputs(w.chrome).length;
    a.say("control/move", { x: 100, y: 50 });
    b.say("control/move", { x: 100, y: 50 });
    a.say("control/buttondown", { code: 1 });
    a.say("control/buttonup", { code: 1 });
    await vi.waitFor(() => expect(inputs(w.chrome).length).toBeGreaterThanOrEqual(before + 4));
    const sent = inputs(w.chrome).slice(before);
    // A's input is w1's tab's alone (scaled picture px to CSS px: 640 to 1280 is twice), B's is w2's alone (500 to 1000 is twice too)
    expect(sent.filter((each) => each.sessionId === w.session("T1")).map((each) => `${each.params.type}@${each.params.x},${each.params.y}`)).toEqual([
      "mouseMoved@200,100",
      "mousePressed@200,100",
      "mouseReleased@200,100",
    ]);
    expect(sent.filter((each) => each.sessionId === w.session("T2")).map((each) => `${each.params.type}@${each.params.x},${each.params.y}`)).toEqual([
      "mouseMoved@200,100",
    ]);
    expect(sent.filter((each) => each.sessionId === w.session("T3"))).toEqual([]);
    expect(new Set(sent.map((each) => each.method))).toEqual(new Set(["Input.dispatchMouseEvent"]));
    // rule 51 per held window: a call in w1 or w2 waits for the person, one in w3 runs
    expect(await w.run("press", { window: "w1", keys: "tab" }, 36)).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await w.run("press", { window: "w2", keys: "tab" }, 36)).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await w.run("press", { window: "w3", keys: "tab" }, 36)).toHaveProperty("text");
    expect(await w.run("window_close", { window: "w1" }, 36)).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await w.run("health", {}, 36)).toMatchObject({ text: expect.stringContaining('"control":"person"') });
    // A hands back: w1 runs again, and w2 is still B's
    expect(await w.run("view_control", { view: "va", control: "sylo" })).toEqual({
      text: '{"view":"va","control":"sylo","holder":null,"holders":{"w2":"vb"}}',
    });
    expect(await w.run("press", { window: "w1", keys: "tab" }, 36)).toHaveProperty("text");
    expect(await w.run("press", { window: "w2", keys: "tab" }, 36)).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("drops the input of a view that does not hold its window, and of one that holds another", async () => {
    const { w, conns } = await three();
    const [a, b] = conns as [Connection, Connection, Connection];
    await w.run("view_open", { view: "vd", window: "w1", screencast: true });
    const d = w.join("vd");
    await w.run("view_control", { view: "vb", control: "person" });
    const before = inputs(w.chrome).length;
    // A holds nothing, D (a second view of w1) nothing: neither is heard, and neither is B's hold of w2
    for (const view of [a, d]) {
      view.say("control/move", { x: 10, y: 10 });
      view.say("control/buttondown", { code: 1 });
      view.say("control/keydown", { keysym: 0x61 });
      view.say("clipboard/set", { text: "x" });
      view.say("sylo/viewport", { width: 360, height: 640 });
    }
    b.say("control/move", { x: 10, y: 10 });
    await vi.waitFor(() => expect(inputs(w.chrome).length).toBe(before + 1));
    expect(
      inputs(w.chrome)
        .slice(before)
        .map((each) => each.sessionId),
    ).toEqual([w.session("T2")]);
    expect(w.chrome.sentOf("Emulation.setDeviceMetricsOverride")).toEqual([]);
  });

  it("moves a window another view holds to the view that takes it, telling the first at once, in the same step", async () => {
    const w = await world();
    await w.run("view_open", { view: "va", window: "w1", screencast: true });
    await w.run("view_open", { view: "vb", window: "w1", screencast: true });
    const a = w.join("va", false);
    const b = w.join("vb", false);
    await w.run("view_control", { view: "va", control: "person" });
    expect(a.events.at(-1)).toEqual(["control/host", { has_host: true, host_id: "window-va" }]);
    const answer = await w.run("view_control", { view: "vb", control: "person" });
    // A's connection heard B's session before the answer to B's take came back
    expect(a.events.at(-1)).toEqual(["control/host", { has_host: true, host_id: "window-vb" }]);
    expect(b.events.at(-1)).toEqual(["control/host", { has_host: true, host_id: "window-vb" }]);
    expect(answer).toEqual({ text: '{"view":"vb","control":"person","holder":"vb","holders":{"w1":"vb"}}' });
    // A hands back what it no longer holds: it changes nothing, and B keeps the window
    expect(await w.run("view_control", { view: "va", control: "sylo" })).toEqual({
      text: '{"view":"va","control":"sylo","holder":"vb","holders":{"w1":"vb"}}',
    });
    // closing the holder tells the other that nobody holds
    expect(await w.run("view_close", { view: "vb" })).toEqual({ text: '{"view":"vb","closed":true,"holder":null,"holders":{}}' });
    expect(a.events.at(-1)).toEqual(["control/host", { has_host: false }]);
  });

  it("streams a window behind the front one on that window's own current tab, and moves to the tab the window switches to", async () => {
    const w = await world();
    await w.run("window_new");
    expect(w.chrome.active).toBe(1);
    const activations = w.chrome.sentOf("Target.activateTarget").length;
    await w.run("view_open", { view: "vb", window: "w2", screencast: true });
    w.join("vb");
    await vi.waitFor(() => expect(started(w.chrome, w.session("T2"))).toBe(true), { timeout: 3000 });
    // the front window's tab is never streamed for it, and nothing is activated to do it
    expect(started(w.chrome, w.session("T1"))).toBe(false);
    expect(w.chrome.sentOf("Target.activateTarget").length).toBe(activations);
    // w2 gets a second tab, and shows it: the screencast follows
    await w.run("tabs_new", { window: "w2" }, 36);
    await w.run("tabs_switch", { window: "w2", tab: "t3" }, 36);
    const second = [...w.chrome.targets.values()].find((each) => each.window === 2 && each.id !== "T2");
    expect(second).toBeDefined();
    await vi.waitFor(() => expect(started(w.chrome, second?.session ?? "none")).toBe(true), { timeout: 3000 });
    expect(w.chrome.sentOf("Page.stopScreencast").some((each) => each.sessionId === w.session("T2"))).toBe(true);
    // and back
    await w.run("tabs_switch", { window: "w2", tab: "t2" }, 36);
    await vi.waitFor(() => expect(w.chrome.sentOf("Page.startScreencast").filter((each) => each.sessionId === w.session("T2")).length).toBe(2), {
      timeout: 3000,
    });
    // the screencast stops when the last view of the window stops asking
    const stops = w.chrome.sentOf("Page.stopScreencast").length;
    await w.run("view_close", { view: "vb" });
    expect(w.chrome.sentOf("Page.stopScreencast").length).toBeGreaterThan(stops);
  });

  it("stops the screencast when the only watching connection drops or is replaced, and the view stays open", async () => {
    const w = await world();
    await w.run("window_new");
    await w.run("view_open", { view: "vb", window: "w2", screencast: true });
    const first = w.join("vb");
    await vi.waitFor(() => expect(started(w.chrome, w.session("T2"))).toBe(true), { timeout: 3000 });
    const stops = (): number => w.chrome.sentOf("Page.stopScreencast").filter((each) => each.sessionId === w.session("T2")).length;
    const before = stops();
    first.drop();
    expect(stops()).toBeGreaterThan(before);
    expect(w.runtime.views.state("vb")).toBe("open");
    // a connection that joins and asks starts it again, and one that replaces it without asking leaves it stopped
    const second = w.join("vb");
    await vi.waitFor(() => expect(w.chrome.sentOf("Page.startScreencast").filter((each) => each.sessionId === w.session("T2")).length).toBe(2), {
      timeout: 3000,
    });
    const running = stops();
    w.join("vb", false);
    expect(stops()).toBeGreaterThan(running);
    expect(second.open).toBe(false);
  });

  it("keeps the screencast while another connection of the window still asks", async () => {
    const w = await world();
    await w.run("window_new");
    await w.run("view_open", { view: "va", window: "w2", screencast: true });
    await w.run("view_open", { view: "vb", window: "w2", screencast: true });
    const a = w.join("va");
    w.join("vb");
    await vi.waitFor(() => expect(started(w.chrome, w.session("T2"))).toBe(true), { timeout: 3000 });
    const stops = w.chrome.sentOf("Page.stopScreencast").length;
    a.drop();
    expect(w.chrome.sentOf("Page.stopScreencast").length).toBe(stops);
  });

  it("lets one window's hand-back pass another window's waiting take without cancelling it, and a task beside a take must not act in that window", async () => {
    const { w } = await three();
    const take1 = call("view_control", { view: "va", control: "person" });
    const back2 = call("view_control", { view: "vb", control: "sylo" });
    const back1 = call("view_control", { view: "va", control: "sylo" });
    const close1 = call("view_close", { view: "va" });
    // w2's hand-back neither cancels w1's take nor waits behind it; w1's own hand-back and close still do cancel it
    expect(w.runtime.overtakes(back2, take1)).toBe(false);
    expect(w.runtime.passes(back2, take1)).toBe(true);
    expect(w.runtime.overtakes(back1, take1)).toBe(true);
    expect(w.runtime.overtakes(close1, take1)).toBe(true);
    expect(w.runtime.passes(back1, take1)).toBe(false);
    // a click in w1 does not start beside the take before the hold exists; one that only looks, or acts in w2's own Chrome window, does
    expect(w.runtime.overlaps(take1, call("click", { window: "w1", ref: "e1", role: "button" }), "task")).toBe(false);
    expect(w.runtime.overlaps(take1, call("observe", { window: "w1" }), "task")).toBe(true);
    expect(w.runtime.overlaps(take1, call("click", { window: "w2", ref: "e1", role: "button" }), "task")).toBe(true);
  });

  it("sends the newest picture, tells the picture's size first, and keeps a still page fresh with a capture a second", async () => {
    const w = await world();
    await w.run("view_open", { view: "v1", window: "w1", screencast: true });
    const connection = w.join("v1");
    await vi.waitFor(() => expect(started(w.chrome, w.session("T1"))).toBe(true), { timeout: 3000 });
    const ack = w.chrome.screencastFrame("T1", jpeg(640, 400, 1), { width: 1280, height: 800 });
    await vi.waitFor(() => expect(connection.pictures.length).toBe(1));
    expect(connection.events.map(([event]) => event)).toContain("screen/updated");
    expect(connection.events.find(([event]) => event === "screen/updated")?.[1]).toMatchObject({ width: 640, height: 400 });
    // Chrome sends no more frames to a connection that has not acknowledged: the broker does, for the frame it was sent
    await vi.waitFor(() => expect(w.chrome.sentOf("Page.screencastFrameAck").map((each) => each.params.sessionId)).toContain(ack));
    // no frame: one capture of the same tab at least a second on
    await vi.waitFor(() => expect(w.chrome.sentOf("Page.captureScreenshot").length).toBeGreaterThan(0), { timeout: 4000 });
    expect(w.chrome.sentOf("Page.captureScreenshot").every((each) => each.sessionId === w.session("T1"))).toBe(true);
  });

  it("ignores sylo/viewport from the view that holds the window: no Emulation command is sent, in the hold or on its end", async () => {
    const { w, conns } = await three();
    const [a] = conns as [Connection, Connection, Connection];
    await w.run("view_control", { view: "va", control: "person" });
    const before = inputs(w.chrome).length;
    const emulation = (): string[] => w.chrome.sent.filter((each) => each.method.startsWith("Emulation.")).map((each) => each.method);
    const known = emulation();
    a.say("sylo/viewport", { width: 390, height: 844 });
    a.say("sylo/viewport", { width: 844, height: 390 });
    // (a note after them is heard, so they were read)
    a.say("control/move", { x: 10, y: 10 });
    await vi.waitFor(() => expect(inputs(w.chrome).length).toBe(before + 1));
    await w.run("view_control", { view: "va", control: "sylo" });
    expect(emulation()).toEqual(known);
    expect(w.chrome.sentOf("Emulation.setDeviceMetricsOverride")).toEqual([]);
    expect(w.chrome.sentOf("Emulation.clearDeviceMetricsOverride")).toEqual([]);
  });

  it("types keys into the held tab alone, pastes the device's clipboard with Control or Meta and V, and drops keys outside its list", async () => {
    const { w, conns } = await three();
    const [a] = conns as [Connection, Connection, Connection];
    await w.run("view_control", { view: "va", control: "person" });
    const before = inputs(w.chrome).length;
    const key = (keysym: number): void => {
      a.say("control/keydown", { keysym });
      a.say("control/keyup", { keysym });
    };
    key(0x61); // a
    key(0xff0d); // Return
    key(0xe9); // é (Latin-1), a character no key of a US keyboard types
    key(0x01000000 + 0x20ac); // € (a Unicode keysym)
    key(0xfe03); // ISO_Level3_Shift: not in the list
    a.say("clipboard/set", { text: "pasted text" });
    a.say("control/keydown", { keysym: 0xffe3 });
    key(0x76); // v
    a.say("control/keyup", { keysym: 0xffe3 });
    await vi.waitFor(() => expect(inputs(w.chrome).some((each) => each.method === "Input.insertText" && each.params.text === "pasted text")).toBe(true));
    const sent = inputs(w.chrome).slice(before);
    expect(sent.every((each) => each.sessionId === w.session("T1"))).toBe(true);
    expect(sent.map((each) => `${each.method}:${each.params.type ?? ""}:${each.params.key ?? each.params.text ?? ""}`)).toEqual([
      "Input.dispatchKeyEvent:keyDown:a",
      "Input.dispatchKeyEvent:keyUp:a",
      "Input.dispatchKeyEvent:keyDown:Enter",
      "Input.dispatchKeyEvent:keyUp:Enter",
      "Input.insertText::é",
      "Input.insertText::€",
      "Input.dispatchKeyEvent:rawKeyDown:Control",
      "Input.insertText::pasted text",
      "Input.dispatchKeyEvent:keyUp:Control",
    ]);
    // nothing but the four input methods is ever sent
    expect(new Set(sent.map((each) => each.method))).toEqual(new Set(["Input.dispatchKeyEvent", "Input.insertText"]));
  });
});

describe("window views and a neko view in one box", () => {
  it("lets a neko view take the box only after every window hold has come back, each holder told, and the other way round", async () => {
    const w = await world({ relay: true });
    await w.run("window_new");
    await w.run("view_open", { view: "va", window: "w1", screencast: true });
    await w.run("view_open", { view: "vb", window: "w2", screencast: true });
    const a = w.join("va", false);
    const b = w.join("vb", false);
    await w.run("view_control", { view: "va", control: "person" });
    await w.run("view_control", { view: "vb", control: "person" });
    expect(await w.run("view_open", { view: "n1" })).toEqual({ text: '{"view":"n1","window":"w1"}' });
    expect(w.neko.logins).toEqual(["n1"]);
    // the neko view's take is box-wide: both window holds come back first
    const taken = await w.run("view_control", { view: "n1", control: "person" }, 36);
    expect(taken).toMatchObject({ text: expect.stringContaining('"holder":"n1"') });
    expect(JSON.parse(taken.text ?? "{}").holders).toEqual({ w1: "n1" });
    expect(a.events.at(-1)).toEqual(["control/host", { has_host: false }]);
    expect(b.events.at(-1)).toEqual(["control/host", { has_host: false }]);
    expect(w.runtime.views.windows.holders()).toEqual({});
    // a window view's take first takes the neko hold back
    const back = await w.run("view_control", { view: "vb", control: "person" }, 36);
    expect(JSON.parse(back.text ?? "{}")).toEqual({ view: "vb", control: "person", holder: "vb", holders: { w2: "vb" } });
    expect(w.runtime.views.holder).toBeNull();
    // an older connection's answers carry no `holders`
    expect(await w.run("view_control", { view: "vb", control: "sylo" }, 35)).toEqual({ text: '{"view":"vb","control":"sylo","holder":null}' });
  });

  it("lets go of a held window that is gone, so it refuses nothing", async () => {
    const w = await world();
    await w.run("window_new");
    await w.run("view_open", { view: "vb", window: "w2", screencast: true });
    const b = w.join("vb", false);
    await w.run("view_control", { view: "vb", control: "person" });
    expect(await w.run("press", { window: "w2", keys: "tab" }, 36)).toMatchObject({ code: "person_active" });
    w.chrome.destroy("T2");
    expect(await w.run("press", { keys: "tab" }, 36)).toHaveProperty("text");
    await vi.waitFor(() => expect(b.events.at(-1)).toEqual(["control/host", { has_host: false }]));
    expect(await w.run("view_control", { view: "vb", control: "person" })).toMatchObject({ outcome: "refused", code: "not_found" });
  });
});
