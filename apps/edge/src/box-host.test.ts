// The box host in workerd against a fake broker: the connection your Sylo opens, hello and welcome, health asked on a new start, calls and
// their answers, a box of another start refused, and a dropped connection that gets its result again by callId with nothing run twice.
import type { Work } from "@sylo/loop/hosts";
import { decodeFromSylo, encodeFromBox, type FromSyloFrame } from "@sylo/protocol/box/frames";
import { boxOps } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { BoxEndpoint } from "./box/platform.ts";
import { BoxBridge, type BoxPort, chromeUnreachable, type LinkFailure, NO_BOX_PORT } from "./box-host.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER_START = "BBBBBBBBBBBBBBBBBBBBBB";
const RUN = new AbortController().signal;

function task(id = "run-1"): Work {
  return { id, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
}

function memoryKv(): { get(key: string): unknown; put(key: string, value: unknown): void } {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) };
}

/**
 * A box's life and its broker as small as a test needs: an endpoint while the box runs, a broker that says hello for its start, keeps each
 * result by callId and answers a repeat from what it kept, and can drop a connection before it answers.
 */
class FakeBroker implements BoxPort {
  /** The paths your Sylo upgraded. */
  readonly upgrades: string[] = [];
  readonly runs: string[] = [];
  readonly received: FromSyloFrame[] = [];
  /** The close codes your Sylo closed the broker's connections with. */
  readonly closes: number[] = [];
  readonly #kept = new Map<string, string>();
  readonly #start: string;
  /** Ops whose connection drops as the call arrives, once each; the call still runs. */
  readonly dropOn = new Set<string>();

  constructor(start = START) {
    this.#start = start;
  }

  // The box life's endpoint, of which the bridge uses only the start and the upgrade: the rest refuses, so a use of it would show.
  endpoint(): BoxEndpoint {
    return {
      start: START,
      secret: "never read by the bridge",
      port: 8790,
      fetch: () => Promise.reject(new Error("the bridge only upgrades")),
      upgrade: async (path = "/sylo") => this.#upgrade(path),
    };
  }

  #upgrade(path: string): Response {
    this.upgrades.push(path);
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    server.addEventListener("message", (event) => this.#message(server, String(event.data)));
    server.addEventListener("close", (event) => {
      this.closes.push(event.code);
    });
    server.send(encodeFromBox({ type: "hello", minor: 0, start: this.#start, broker: "fake/1", ops: [...boxOps] }));
    return new Response(null, { status: 101, webSocket: client });
  }

  #message(server: WebSocket, text: string): void {
    const decoded = decodeFromSylo(text);
    if (!decoded.ok) {
      throw new Error(`the broker would refuse your Sylo's frame: ${decoded.code}`);
    }
    const frame = decoded.frame;
    this.received.push(frame);
    if (frame.type !== "host_call") {
      return;
    }
    const kept = this.#kept.get(frame.callId);
    if (kept !== undefined) {
      server.send(kept);
      return;
    }
    this.runs.push(frame.op);
    const answer = encodeFromBox(this.#answer(frame.callId, frame.op));
    this.#kept.set(frame.callId, answer);
    if (this.dropOn.delete(frame.op)) {
      server.close(1011);
      return;
    }
    server.send(answer);
  }

  #answer(callId: string, op: string): Parameters<typeof encodeFromBox>[0] {
    if (op === "health") {
      return { type: "host_result", callId, outcome: "done", text: '{"chrome":"155.0","sandbox":true,"logins":false,"tabs":1,"views":0,"control":"sylo"}' };
    }
    if (op === "back") {
      return { type: "host_result", callId, outcome: "refused", code: "person_active" };
    }
    return { type: "host_result", callId, outcome: "done", text: `ran ${op}` };
  }

  calls(): Extract<FromSyloFrame, { type: "host_call" }>[] {
    return this.received.flatMap((frame) => (frame.type === "host_call" ? [frame] : []));
  }
}

function bridgeOn(port: BoxPort): BoxBridge {
  return new BoxBridge({ port, kv: memoryKv(), keysHeld: () => true, log: () => undefined });
}

describe("the box host", () => {
  it("opens the broker's connection at /sylo through the box's endpoint, welcomes it, and asks health on a new start", async () => {
    const broker = new FakeBroker();
    const bridge = bridgeOn(broker);
    const answer = await bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    expect(answer).toEqual({ outcome: "done", text: "ran observe" });
    expect(broker.upgrades).toEqual(["/sylo"]);
    expect(broker.received[0]).toEqual({ type: "welcome", minor: 0 });
    expect(broker.runs).toEqual(["health", "observe"]);
    expect(bridge.health).toEqual({ start: START, chrome: "155.0", sandbox: true, logins: false });
    await bridge.browser(task()).call({ op: "tabs_list", args: {} }, { signal: RUN });
    expect(broker.runs).toEqual(["health", "observe", "tabs_list"]);
    expect(bridge.hosts.listed()).toEqual([]);
  });

  it("says the box linked, with the minor it speaks, once its hello opened the connection, and never for a box of another start; and its places", async () => {
    const linked: number[] = [];
    const bridge = new BoxBridge({ port: new FakeBroker(), kv: memoryKv(), keysHeld: () => true, linked: (minor) => linked.push(minor), log: () => undefined });
    // Before any hello, the box is the one this deployment builds, which takes four tasks; this one speaks no windows, so one.
    expect(bridge.minor).toBeUndefined();
    expect(bridge.slots).toBe(4);
    await bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    await bridge.browser(task()).call({ op: "observe", args: {} }, { signal: RUN });
    expect(linked).toEqual([0]);
    expect(bridge.minor).toBe(0);
    expect(bridge.slots).toBe(1);

    const refused: number[] = [];
    const other = new BoxBridge({ port: new FakeBroker(OTHER_START), kv: memoryKv(), keysHeld: () => true, linked: (minor) => refused.push(minor) });
    await expect(other.browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({ error: { code: "browser_unreachable" } });
    expect(refused).toEqual([]);
  });

  it("passes the box's refusals on as they came, and refuses what the box would without sending it", async () => {
    const broker = new FakeBroker();
    const browser = bridgeOn(broker).browser(task());
    expect(await browser.call({ op: "back", args: {} }, { signal: RUN })).toEqual({ outcome: "refused", code: "person_active" });
    expect(await browser.call({ op: "open", args: { url: "file:///etc/passwd" } }, { signal: RUN })).toEqual({ outcome: "refused", code: "invalid_args" });
    expect(broker.runs).toEqual(["health", "back"]);
  });

  it("closes a box of another start with 1008 and says the browser can't be reached", async () => {
    const broker = new FakeBroker(OTHER_START);
    await expect(bridgeOn(broker).browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({
      error: { code: "browser_unreachable" },
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broker.closes).toEqual([1008]);
    expect(broker.runs).toEqual([]);
  });

  it("says the browser can't be reached when no box runs, and to try once more", async () => {
    await expect(bridgeOn(NO_BOX_PORT).browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({
      error: { code: "browser_unreachable", hint: "Try once more; if it fails again, tell them." },
    });
  });

  it("gets a call's result again by callId after a dropped connection, with nothing run twice", async () => {
    const broker = new FakeBroker();
    broker.dropOn.add("click");
    const answer = await bridgeOn(broker)
      .browser(task())
      .call({ op: "click", args: { ref: "e1", role: "button", name: "Next" } }, { signal: RUN, key: "run-1:step-3" });
    expect(answer).toEqual({ outcome: "done", text: "ran click" });
    const clicks = broker.calls().filter((call) => call.op === "click");
    expect(clicks).toHaveLength(2);
    expect(clicks[1]?.callId).toBe(clicks[0]?.callId);
    expect(broker.runs).toEqual(["health", "click"]);
    expect(broker.upgrades).toHaveLength(2);
  });

  describe("a person's own Chrome that doesn't answer", () => {
    const Bison = "Bison";
    const logged: { event: string; fields: Record<string, unknown> }[] = [];
    const log = (event: string, fields: Record<string, unknown> = {}): void => void logged.push({ event, fields });
    const chromeBridge = (port: BoxPort, why: (LinkFailure | "dropped" | "restarted")[] = []): BoxBridge =>
      new BoxBridge({
        port,
        kv: memoryKv(),
        keysHeld: () => true,
        log,
        helloMs: 100,
        unreachable: (failure) => {
          why.push(failure);
          return chromeUnreachable(Bison);
        },
      });
    const silent: BoxPort = {
      endpoint: () => ({
        start: START,
        upgrade: async () => {
          const { 0: client, 1: server } = new WebSocketPair();
          server.accept();
          return new Response(null, { status: 101, webSocket: client });
        },
      }),
    };

    it("fails with its own code and the computer's name, not the cloud browser's code, and asks neither for Chrome to be opened nor for a later try", async () => {
      logged.length = 0;
      const why: (LinkFailure | "dropped")[] = [];
      const error = await chromeBridge(silent, why)
        .browser(task("run-9"))
        .call({ op: "observe", args: {} }, { signal: RUN })
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ error: { code: "chrome_unreachable", message: "Chrome on Bison didn't answer, so nothing more was done." } });
      const words = JSON.stringify((error as { error: unknown }).error);
      expect(words).not.toMatch(/browser_unreachable|agent|assistant|bot\b|\u2014/i);
      expect(why).toEqual(["no_hello"]);
      expect(chromeUnreachable(undefined).error.message).toBe("Their Chrome didn't answer, so nothing more was done.");
    });

    it("logs which branch failed, on the run the call was for: no way in, an upgrade that threw, one that was refused, and no hello", async () => {
      const refused: BoxPort = { endpoint: () => ({ start: START, upgrade: async () => new Response(null, { status: 403 }) }) };
      const threw: BoxPort = { endpoint: () => ({ start: START, upgrade: () => Promise.reject(new Error("down")) }) };
      const cases: [string, BoxPort][] = [
        ["no_box", NO_BOX_PORT],
        ["unreachable", threw],
        ["refused", refused],
        ["no_hello", silent],
      ];
      for (const [branch, port] of cases) {
        logged.length = 0;
        const why: (LinkFailure | "dropped")[] = [];
        await expect(chromeBridge(port, why).browser(task("run-7")).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({
          error: { code: "chrome_unreachable" },
        });
        expect(why).toEqual([branch]);
        expect(logged).toContainEqual({ event: "box.link", fields: expect.objectContaining({ result: branch, run: "run-7" }) });
        expect(logged).toContainEqual({ event: "box.link", fields: { result: "failed", why: branch, run: "run-7" } });
      }
    });

    it("refreshes the link once when a way in was there and nothing answered, and connects on the fresh one", async () => {
      const broker = new FakeBroker();
      let refreshed = 0;
      let fresh = false;
      const port: BoxPort = {
        endpoint: () => (fresh ? broker.endpoint() : silent.endpoint()),
        refresh: async () => {
          refreshed += 1;
          fresh = true;
        },
      };
      logged.length = 0;
      const answer = await chromeBridge(port).browser(task("run-3")).call({ op: "observe", args: {} }, { signal: RUN });
      expect(answer).toEqual({ outcome: "done", text: "ran observe" });
      expect(refreshed).toBe(1);
      expect(logged).toContainEqual({ event: "box.link", fields: { result: "refresh", after: "no_hello", run: "run-3" } });
    });

    it("refreshes only once, and never for a link that is not there at all", async () => {
      let refreshed = 0;
      const refresh = async (): Promise<void> => {
        refreshed += 1;
      };
      await expect(
        chromeBridge({ ...silent, refresh })
          .browser(task())
          .call({ op: "observe", args: {} }, { signal: RUN }),
      ).rejects.toMatchObject({
        error: { code: "chrome_unreachable" },
      });
      expect(refreshed).toBe(1);
      refreshed = 0;
      await expect(
        chromeBridge({ ...NO_BOX_PORT, refresh })
          .browser(task())
          .call({ op: "observe", args: {} }, { signal: RUN }),
      ).rejects.toMatchObject({
        error: { code: "chrome_unreachable" },
      });
      expect(refreshed).toBe(0);
    });

    it("keeps the cloud browser's own words for a bridge that names none", async () => {
      const plain = new BoxBridge({ port: silent, kv: memoryKv(), keysHeld: () => true, log: () => undefined, helloMs: 100 });
      await expect(plain.browser(task()).call({ op: "observe", args: {} }, { signal: RUN })).rejects.toMatchObject({
        error: { code: "browser_unreachable" },
      });
    });
  });
});
