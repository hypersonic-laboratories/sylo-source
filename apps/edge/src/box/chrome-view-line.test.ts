// The person's own Chrome gets the views' line beside the task's from box minor 27 (browser-box rule 17): a view call goes out to the extension
// while the task's `wait` is still running there, the view calls go one at a time among themselves, and a connection of an earlier minor takes
// every call in one line, as it always did. Real BoxBridge and real Hosts on a fake extension; the times here are real, none is waited for.
import type { Work } from "@sylo/loop/hosts";
import { BOX_MINOR, decodeFromSylo, encodeFromBox, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { BOX_CHROME_VIEW_LINE_MINOR, boxOps } from "@sylo/protocol/box/ops";
import { describe, expect, it, vi } from "vitest";
import { BoxBridge } from "../box-host.ts";
import { CHROME_HOSTS, CHROME_VIEW_LINE_MINOR } from "./mac-route.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const RUN = new AbortController().signal;
const WAIT_MS = 10_000;
const VIEW = "bbbbbbbbbbbbbbbbbbbbbb";
/** The minors of the extension that runs the views' line beside the task's, and the one before it: literals, so this file measures the line and not the constant. */
const LINED = 27;
const ONE_LINE = 26;

type Call = Extract<FromSyloFrame, { type: "host_call" }>;

/** The extension: says hello with `minor`, keeps every call it is sent, and answers only what the test lets it. */
class Extension {
  readonly calls: Call[] = [];
  readonly #socket: WebSocket;

  constructor(socket: WebSocket, minor: number) {
    this.#socket = socket;
    socket.accept();
    socket.addEventListener("message", (event) => {
      const text = String(event.data);
      if (JSON.parse(text).type === "box_open") {
        return;
      }
      const decoded = decodeFromSylo(text);
      if (decoded.ok && decoded.frame.type === "host_call") {
        // The health a new start is asked once (rule 58) is answered at once and is no part of what the test counts.
        if (decoded.frame.op === "health") {
          const said = '{"chrome":"155.0","sandbox":false,"logins":false,"tabs":1,"views":0,"control":"sylo"}';
          socket.send(encodeFromBox({ type: "host_result", callId: decoded.frame.callId, outcome: "done", text: said }));
          return;
        }
        this.calls.push(decoded.frame);
      }
    });
    socket.send(encodeFromBox({ type: "hello", minor, start: START, broker: "chrome/1", ops: [...boxOps] }));
  }

  ops(): string[] {
    return this.calls.map((call) => call.op);
  }

  answer(op: string): void {
    const call = this.calls.find((each) => each.op === op);
    if (call === undefined) {
      throw new Error(`no ${op} call`);
    }
    this.#socket.send(encodeFromBox({ type: "host_result", callId: call.callId, outcome: "done", text: `ran ${op}` }));
  }
}

function memoryKv(): { get(key: string): unknown; put(key: string, value: unknown): void } {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) };
}

function rig(minor: number): { readonly bridge: BoxBridge; readonly extension: () => Extension } {
  let extension: Extension | undefined;
  const bridge = new BoxBridge({
    port: {
      endpoint: () => ({
        start: START,
        upgrade: async () => {
          const pair = new WebSocketPair();
          extension = new Extension(pair[1], minor);
          return new Response(null, { status: 101, webSocket: pair[0] });
        },
      }),
    },
    kv: memoryKv(),
    policy: CHROME_HOSTS,
    viewLineMinor: CHROME_VIEW_LINE_MINOR,
    keysHeld: () => true,
    log: () => undefined,
  });
  return {
    bridge,
    extension: () => {
      if (extension === undefined) {
        throw new Error("no connection yet");
      }
      return extension;
    },
  };
}

const work = (id: string): Work => ({ id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined });
const ask = (bridge: BoxBridge, id: string, op: string, args: Record<string, string | number> = {}) =>
  bridge.browser(work(id)).call({ op, args }, { signal: RUN });

describe("the views' line to the person's own Chrome", () => {
  it("claims the minor the extension speaks when it runs a view beside a task's call", () => {
    expect(CHROME_VIEW_LINE_MINOR).toBe(BOX_CHROME_VIEW_LINE_MINOR);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(BOX_CHROME_VIEW_LINE_MINOR);
    expect(CHROME_HOSTS.line?.("view_open")).toBe("views");
    expect(CHROME_HOSTS.line?.("view_control")).toBe("views");
    expect(CHROME_HOSTS.line?.("view_close")).toBe("views");
    expect(CHROME_HOSTS.line?.("wait")).toBeUndefined();
    expect(CHROME_HOSTS.line?.("click")).toBeUndefined();
  });

  it("sends view_open to the extension while the task's wait of 30 seconds is still running there", async () => {
    const { bridge, extension } = rig(LINED);
    const waiting = ask(bridge, "task-1", "wait", { seconds: 30 });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait"]), { timeout: WAIT_MS });
    const opening = ask(bridge, "views-1", "view_open", { view: VIEW, run: VIEW });
    // The extension is sent the view's call with the wait unanswered: nothing waited for the task.
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "view_open"]), { timeout: WAIT_MS });
    extension().answer("view_open");
    expect(await opening).toMatchObject({ outcome: "done" });
    extension().answer("wait");
    expect(await waiting).toMatchObject({ outcome: "done" });
  });

  it("sends the view calls one at a time among themselves, in the order they came, beside the task's call", async () => {
    const { bridge, extension } = rig(LINED);
    const waiting = ask(bridge, "task-1", "wait", { seconds: 30 });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait"]), { timeout: WAIT_MS });
    const opening = ask(bridge, "views-1", "view_open", { view: VIEW, run: VIEW });
    const giving = ask(bridge, "views-2", "view_control", { view: VIEW, control: "person" });
    const closing = ask(bridge, "views-3", "view_close", { view: VIEW });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "view_open"]), { timeout: WAIT_MS });
    // The second view call is held back by the first, not sent beside it.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(extension().ops()).toEqual(["wait", "view_open"]);
    extension().answer("view_open");
    await opening;
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "view_open", "view_control"]), { timeout: WAIT_MS });
    extension().answer("view_control");
    await giving;
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "view_open", "view_control", "view_close"]), { timeout: WAIT_MS });
    extension().answer("view_close");
    await closing;
    extension().answer("wait");
    await waiting;
  });

  it("holds a task's next call behind the task's wait, as ever: the task's line is still one at a time", async () => {
    const { bridge, extension } = rig(LINED);
    const waiting = ask(bridge, "task-1", "wait", { seconds: 30 });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait"]), { timeout: WAIT_MS });
    const observing = ask(bridge, "task-1", "observe");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(extension().ops()).toEqual(["wait"]);
    extension().answer("wait");
    await waiting;
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "observe"]), { timeout: WAIT_MS });
    extension().answer("observe");
    await observing;
  });

  it("still sends two tasks' calls one at a time across tasks: a second task's call waits for the first task's wait (the task line is the Chrome's, not a task's)", async () => {
    const { bridge, extension } = rig(LINED);
    const waiting = ask(bridge, "task-1", "wait", { seconds: 30 });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait"]), { timeout: WAIT_MS });
    const other = ask(bridge, "task-2", "observe");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(extension().ops()).toEqual(["wait"]);
    extension().answer("wait");
    await waiting;
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "observe"]), { timeout: WAIT_MS });
    extension().answer("observe");
    await other;
  });

  it("keeps one line for an extension of an earlier minor, which never runs a view call beside a task's", async () => {
    const { bridge, extension } = rig(ONE_LINE);
    const waiting = ask(bridge, "task-1", "wait", { seconds: 30 });
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait"]), { timeout: WAIT_MS });
    const opening = ask(bridge, "views-1", "view_open", { view: VIEW, run: VIEW });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(extension().ops()).toEqual(["wait"]);
    extension().answer("wait");
    await waiting;
    await vi.waitFor(() => expect(extension().ops()).toEqual(["wait", "view_open"]), { timeout: WAIT_MS });
    extension().answer("view_open");
    await opening;
  });
});
