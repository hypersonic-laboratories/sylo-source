// The home's calls go to the box while a sealed Sylo holds no keys (the browser-box spec, rules 171 to 180): a park with no device online
// still backs the home up with the scope's public key alone. Every other call still waits for keys.
import type { Work } from "@sylo/loop/hosts";
import { decodeFromSylo, encodeFromBox } from "@sylo/protocol/box/frames";
import { boxOps } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { BoxEndpoint } from "./box/platform.ts";
import { BoxBridge, type BoxPort } from "./box-host.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const SIGNAL = new AbortController().signal;
const WORK: Work = { id: "box-home-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };

/** A broker that says hello for its start with every op of this build, and answers each call it runs. */
class Broker implements BoxPort {
  readonly runs: string[] = [];

  endpoint(): BoxEndpoint {
    return {
      start: START,
      secret: "never read by the bridge",
      port: 8790,
      fetch: () => Promise.reject(new Error("the bridge only upgrades")),
      upgrade: async () => {
        const { 0: client, 1: server } = new WebSocketPair();
        server.accept();
        server.addEventListener("message", (event) => {
          const decoded = decodeFromSylo(String(event.data));
          if (decoded.ok && decoded.frame.type === "host_call") {
            const { callId, op } = decoded.frame;
            this.runs.push(op);
            server.send(
              encodeFromBox({
                type: "host_result",
                callId,
                outcome: "done",
                text: op === "health" ? '{"chrome":"155.0","sandbox":true,"logins":false}' : "{}",
              }),
            );
          }
        });
        server.send(encodeFromBox({ type: "hello", minor: 22, start: START, broker: "fake/1", ops: [...boxOps] }));
        return new Response(null, { status: 101, webSocket: client });
      },
    };
  }
}

describe("the box host while a sealed Sylo holds no keys", () => {
  it("sends the home's calls and the health they need, and no other", async () => {
    const broker = new Broker();
    const kept = new Map<string, unknown>();
    const bridge = new BoxBridge({
      port: broker,
      kv: { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) },
      keysHeld: () => false,
      log: () => undefined,
    });
    for (const op of ["home_status", "home_key"]) {
      expect(await bridge.browser(WORK).call({ op, args: {} }, { signal: SIGNAL })).toEqual({ outcome: "done", text: "{}" });
    }
    await expect(bridge.browser(WORK).call({ op: "observe", args: {} }, { signal: SIGNAL })).rejects.toMatchObject({ error: { code: "browser_unreachable" } });
    await expect(bridge.browser(WORK).call({ op: "logins_save", args: {} }, { signal: SIGNAL })).rejects.toMatchObject({
      error: { code: "browser_unreachable" },
    });
    expect(broker.runs).toEqual(["health", "home_status", "home_key"]);
    expect(bridge.keysHeld()).toBe(false);
  });
});
