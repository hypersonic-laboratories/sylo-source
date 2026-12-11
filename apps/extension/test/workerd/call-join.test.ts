// The join the builder named as untested. It runs in the edge's workerd project with the extension's tests, as the bridge
// uses a WebSocketPair. The edge's real Chrome bridge (`BoxBridge` with `CHROME_HOSTS`,
// the real `Hosts` under it) against the extension's real call machinery (`Calls` from the broker, which the extension runs, behind the extension's own
// `Wire`), over a workerd WebSocketPair. Only Chrome itself (the ops) is a fake that counts what ran.
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { boxOps, checkBoxArgs } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { type BoxOps, Calls, type RunningCall } from "../../../browser/src/broker/calls.ts";
import { CHROME_HOSTS, CHROME_VIEW_LINE_MINOR } from "../../../edge/src/box/mac-route.ts";
import type { BoxEndpoint } from "../../../edge/src/box/platform.ts";
import { BoxBridge, type BoxPort, chromeRestarted, chromeUnreachable } from "../../../edge/src/box-host.ts";
import { Wire } from "../../src/bridge.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const NEW_START = "CCCCCCCCCCCCCCCCCCCCCC";
const HOST_END = '{"v":1,"type":"host_end"';
const BOX_OPEN = '{"v":1,"type":"box_open"}';
const HEALTH = '{"chrome":"155.0","sandbox":true,"logins":false,"tabs":1,"views":0,"control":"sylo"}';

function memoryKv(): { get(key: string): unknown; put(key: string, value: unknown): void } {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) };
}

type Work = Parameters<BoxBridge["browser"]>[0];

function task(id = "run-chrome"): Work {
  return { id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
}

/** Args for an acting op that pass both ends' checks at the minor the extension speaks. */
function clickArgs(): Record<string, string> {
  for (const args of [
    { ref: "e1", role: "button", name: "Pay now" },
    { ref: "e1", role: "button", name: "Pay now", window: "w1" },
    { ref: "e1" },
    { ref: "e1", window: "w1" },
  ]) {
    if (checkBoxArgs("click", args, BOX_MINOR).ok) {
      return args;
    }
  }
  throw new Error("no click args pass checkBoxArgs");
}

/** The person's Chrome: one extension worker (`start`, its own `Calls`), its link up or away, and a count of what Chrome actually did. */
class ChromeEnd implements BoxPort {
  start = START;
  calls: Calls;
  up = true as boolean;
  readonly ran: string[] = [];
  gate = Promise.withResolvers<void>();
  #server: { readonly socket: WebSocket; readonly wire: Wire } | undefined;
  readonly #ops: BoxOps = {
    ops: [...boxOps],
    run: async (call: RunningCall) => {
      this.ran.push(`${this.start.slice(0, 1)}:${call.op}:${call.callId}`);
      if (call.op === "health") {
        return HEALTH;
      }
      if (call.op === "click") {
        await this.gate.promise;
      }
      return `ran ${call.op}`;
    },
  };

  constructor() {
    this.calls = new Calls({ start: START, ops: this.#ops, log: () => undefined });
  }

  /** Chrome exited and started again: a new worker, a new start, nothing of the old one's answers. */
  restart(): void {
    this.start = NEW_START;
    this.calls = new Calls({ start: NEW_START, ops: this.#ops, log: () => undefined });
  }

  endpoint(): BoxEndpoint | undefined {
    if (!this.up) {
      return undefined;
    }
    return {
      start: this.start,
      secret: "unused",
      port: 0,
      fetch: () => Promise.reject(new Error("upgrade only")),
      upgrade: async () => this.#upgrade(),
    } as BoxEndpoint;
  }

  #upgrade(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const calls = this.calls;
    const wire = new Wire(() => calls, { send: (text) => server.send(text), close: (code) => server.close(code) }, HOST_END);
    server.addEventListener("message", (event) => wire.route(String(event.data)));
    server.addEventListener("close", () => wire.closed(1006));
    this.#server = { socket: server, wire };
    // the edge opens the box on the link (`box_open`): the extension's calls send hello
    wire.route(BOX_OPEN);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** The link goes away (Wi-Fi blip, or Chrome quitting). */
  drop(): void {
    this.up = false;
    const server = this.#server;
    this.#server = undefined;
    server?.wire.closed(1006);
    try {
      server?.socket.close(1011);
    } catch {
      // closed
    }
  }

  clicks(): string[] {
    return this.ran.filter((each) => each.includes(":click:"));
  }
}

function bridgeFor(end: ChromeEnd, budgetMs?: number): BoxBridge {
  return new BoxBridge({
    port: end,
    kv: memoryKv(),
    policy: budgetMs === undefined ? CHROME_HOSTS : { ...CHROME_HOSTS, budgetMs: () => budgetMs },
    keysHeld: () => true,
    unreachable: (failure) => (failure === "restarted" ? chromeRestarted("Bison") : chromeUnreachable("Bison", failure === "dropped")),
    viewLineMinor: CHROME_VIEW_LINE_MINOR,
    helloMs: 2000,
    log: () => undefined,
  });
}

async function until(check: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error("timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the edge asking a call again by its id, and the extension's Calls answering it", () => {
  it("same worker: a click out when the link dropped is asked again by the same key once back, and Chrome clicks once", async () => {
    const end = new ChromeEnd();
    const bridge = bridgeFor(end);
    const key = "chrome:probe-same";
    const first = bridge
      .browser(task())
      .call({ op: "click", args: clickArgs() }, { signal: new AbortController().signal, key })
      .then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error: String(error) }),
      );
    await until(() => end.clicks().length === 1);
    end.drop();
    await settle();
    // the click finishes in Chrome while the link is away: its answer is kept by its id
    end.gate.resolve();
    await settle();
    end.up = true;
    // what PR B's `admitted` does for a worker that said `calls`
    bridge.resume();
    // and what PR B's #triedChrome does: ask again with the same key
    const again = await bridge.browser(task()).call({ op: "click", args: clickArgs() }, { signal: new AbortController().signal, key });
    await first;
    expect(again).toMatchObject({ outcome: "done" });
    expect(end.clicks()).toHaveLength(1);
  });

  it("new worker (Chrome restarted, so its session storage is empty): a click the link carried must not be sent to the new start", async () => {
    const end = new ChromeEnd();
    const bridge = bridgeFor(end);
    const key = "chrome:probe-restart";
    const stopFirst = new AbortController();
    const first = bridge
      .browser(task())
      .call({ op: "click", args: clickArgs() }, { signal: stopFirst.signal, key })
      .then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error: String(error) }),
      );
    // the click reached Chrome and is running when Chrome quits
    await until(() => end.clicks().length === 1);
    end.drop();
    end.restart();
    end.up = true;
    bridge.resume();
    await settle(200);
    // the first ask ends with no answer (in production its budget runs out and it comes back `lost`; here it is ended so the probe is quick)
    stopFirst.abort(new Error("first ask ended with no answer"));
    await first;
    // `lost` across an away, from a Chrome that said `calls` -> unreachable(sent) -> not "never again" -> asked again with the same key
    const again = await bridge
      .browser(task())
      .call({ op: "click", args: clickArgs() }, { signal: AbortSignal.timeout(3000), key })
      .then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error }),
      );
    end.gate.resolve();
    await settle();
    // The broker's `Calls` of a new worker has no record of the id: only the extension runtime's SeenCalls (chrome.storage.session, cleared when Chrome
    // restarts or the extension reloads or updates) stands between this and a second click. The edge binds a sent call to the start it went to.
    expect(end.clicks()).toHaveLength(1);
    expect(again).toMatchObject({ error: { error: { code: "chrome_unreachable", message: expect.stringContaining("restarted") } } });
  });
});
