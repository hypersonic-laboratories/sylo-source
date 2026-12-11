// The end-to-end tests' Sylo side against a server that takes the connection and then drops it: a call waiting on it fails at once, naming
// the drop, and so does the hello, where before both waited out the test's own timeout and every test after it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sylo } from "./e2e.ts";
import { acceptKey } from "./websocket.ts";

let server: Server | undefined;

afterEach(() => {
  server?.close();
  server = undefined;
});

// Takes each WebSocket upgrade, then destroys the socket after `dropMs` without a frame or a close.
async function dropping(dropMs: number): Promise<string> {
  server = createServer();
  server.on("upgrade", (request, socket) => {
    const key = String(request.headers["sec-websocket-key"]);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\nSec-WebSocket-Protocol: sylo.box\r\n\r\n`,
    );
    setTimeout(() => socket.destroy(), dropMs);
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("the end-to-end tests' Sylo side", () => {
  it("fails a call and the hello when the connection drops, instead of waiting for ever", async () => {
    const sylo = new Sylo(await dropping(300), "secret");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    await expect(sylo.call("observe")).rejects.toThrow(/dropped \(code 1006\) with 1 calls unanswered/);
    await expect(sylo.hello).rejects.toThrow(/dropped/);
    expect(Date.now() - started).toBeLessThan(5000);
    // A call after the drop fails too.
    await expect(sylo.call("observe")).rejects.toThrow(/dropped/);
  });

  it("fails a call the box never answers once its budget and the grace have passed", async () => {
    const sylo = new Sylo(await dropping(60_000), "secret");
    await new Promise((resolve) => setTimeout(resolve, 100));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const unanswered = expect(sylo.call("observe", {}, 1000)).rejects.toThrow(/observe had no answer 31000 ms after it was sent/);
      vi.advanceTimersByTime(31_000);
      await unanswered;
    } finally {
      vi.useRealTimers();
    }
    sylo.close();
  });
});
