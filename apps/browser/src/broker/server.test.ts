import { randomBytes } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { BOX_MINOR, decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { afterEach, describe, expect, it } from "vitest";
import { type BoxOps, Calls } from "./calls.ts";
import { createBrokerServer, type ViewConnections } from "./server.ts";
import type { ServerWebSocket } from "./websocket.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const SECRET = randomBytes(32).toString("base64url");
const ops: BoxOps = { ops: ["observe"], run: async () => "observed" };

const servers: { close(): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

class Views implements ViewConnections {
  readonly joined: ServerWebSocket[] = [];
  readonly open = new Set<string>(["v1"]);

  state(view: string): "none" | "open" | "joined" {
    if (!this.open.has(view)) {
      return "none";
    }
    return this.joined.length > 0 ? "joined" : "open";
  }

  join(_view: string, socket: ServerWebSocket): void {
    this.joined.push(socket);
    socket.listen({ message: (data) => socket.send(data), close: () => undefined });
  }
}

async function broker(views = new Views()): Promise<{ port: number; views: Views }> {
  const server = createBrokerServer({ secret: SECRET, calls: new Calls({ start: START, ops, log: () => undefined }), views, log: () => undefined });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, views };
}

// RFC 6455's sample key, "the sample nonce" in base64, which its section 1.3 answers with the accept value below: no secret.
const SAMPLE_KEY = Buffer.from("the sample nonce").toString("base64");
// biome-ignore lint/security/noSecrets: the RFC's sample answer.
const SAMPLE_ACCEPT = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": SAMPLE_KEY };

/** The status the broker answers a request with, upgrade or not. */
function status(port: number, path: string, headers: Record<string, string>, method = "GET"): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path, method, headers });
    sent.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    sent.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    sent.on("error", reject);
    sent.end();
  });
}

describe("the broker's port", () => {
  it("answers an upgrade with the first refusal that applies, in rule 7's order", async () => {
    const { port } = await broker();
    const auth = { authorization: `Bearer ${SECRET}` };
    const offer = { "sec-websocket-protocol": "sylo.box" };
    expect(await status(port, "/other", { ...upgrade, ...offer, ...auth, origin: "https://example.com" })).toBe(404);
    expect(await status(port, "/sylo/view/a%20b", { ...upgrade, ...offer, ...auth })).toBe(404);
    expect(await status(port, "/sylo", { ...upgrade, ...offer, ...auth, origin: "https://example.com" })).toBe(403);
    expect(await status(port, "/sylo", { ...upgrade, ...offer })).toBe(401);
    expect(await status(port, "/sylo", { ...upgrade, ...offer, authorization: `Bearer ${SECRET}x` })).toBe(401);
    expect(await status(port, "/sylo", { ...upgrade, ...offer, authorization: `Basic ${SECRET}` })).toBe(401);
    expect(await status(port, "/sylo", { ...upgrade, ...auth, "sec-websocket-protocol": "sylo" })).toBe(400);
    expect(await status(port, "/sylo", { ...auth })).toBe(400);
    expect(await status(port, "/sylo", { ...upgrade, ...offer, ...auth }, "POST")).toBe(400);
    expect(await status(port, "/sylo", { ...upgrade, ...offer, ...auth })).toBe(101);
  });

  it("refuses a view that isn't open with 404 and a second connection for one with 409", async () => {
    const { port } = await broker();
    const headers = { ...upgrade, "sec-websocket-protocol": "sylo.box", authorization: `Bearer ${SECRET}` };
    expect(await status(port, "/sylo/view/v2", headers)).toBe(404);
    expect(await status(port, "/sylo/view/v1", headers)).toBe(101);
    expect(await status(port, "/sylo/view/v1", headers)).toBe(409);
  });

  it("opens your Sylo's connection as a WebSocket naming sylo.box: hello, welcome, a call and its result", async () => {
    const { port } = await broker();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/sylo`, { protocols: ["sylo.box"], headers: { authorization: `Bearer ${SECRET}` } });
    const frames: unknown[] = [];
    const result = Promise.withResolvers<void>();
    socket.addEventListener("message", (event) => {
      const decoded = decodeFromBox(String(event.data));
      frames.push(decoded.ok ? decoded.frame : decoded.code);
      if (decoded.ok && decoded.frame.type === "hello") {
        socket.send(encodeFromSylo({ type: "welcome", minor: 0 }));
        socket.send(encodeFromSylo({ type: "host_call", callId: "c1", op: "observe", args: {}, budgetMs: 10_000, origin: "task", work: "w" }));
      }
      if (decoded.ok && decoded.frame.type === "host_result") {
        result.resolve();
      }
    });
    await result.promise;
    expect(socket.protocol).toBe("sylo.box");
    expect(frames).toEqual([
      { type: "hello", minor: BOX_MINOR, start: START, broker: "sylo-box/0.1.0", ops: ["observe"] },
      { type: "host_result", callId: "c1", outcome: "done", text: "observed" },
    ]);
    socket.close();
  });

  it("joins a view's connection, which carries text and bytes both ways as they come", async () => {
    const { port, views } = await broker();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/sylo/view/v1`, { protocols: ["sylo.box"], headers: { authorization: `Bearer ${SECRET}` } });
    socket.binaryType = "arraybuffer";
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    const echoed: unknown[] = [];
    const both = Promise.withResolvers<void>();
    socket.addEventListener("message", (event) => {
      echoed.push(typeof event.data === "string" ? event.data : [...new Uint8Array(event.data as ArrayBuffer)]);
      if (echoed.length === 2) {
        both.resolve();
      }
    });
    socket.send('{"event":"signal/offer"}');
    socket.send(new Uint8Array([1, 2, 3]));
    await both.promise;
    expect(echoed).toEqual(['{"event":"signal/offer"}', [1, 2, 3]]);
    expect(views.joined).toHaveLength(1);
    socket.close();
  });

  it("closes a connection that sends an unmasked frame with 1002", async () => {
    const { port } = await broker();
    const raw = connect(port, "127.0.0.1");
    const received: Buffer[] = [];
    raw.on("data", (chunk: Buffer) => received.push(chunk));
    const closed = new Promise((resolve) => raw.on("close", resolve));
    raw.write(
      [
        "GET /sylo HTTP/1.1",
        "Host: 127.0.0.1",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        `Sec-WebSocket-Key: ${SAMPLE_KEY}`,
        "Sec-WebSocket-Protocol: sylo.box",
        `Authorization: Bearer ${SECRET}`,
        "",
        "",
      ].join("\r\n"),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
    await closed;
    const all = Buffer.concat(received);
    expect(all.toString("latin1")).toContain(`Sec-WebSocket-Accept: ${SAMPLE_ACCEPT}`);
    // The last frame is a close carrying 1002.
    expect([...all.subarray(-4)]).toEqual([0x88, 0x02, 0x03, 0xea]);
  });
});
