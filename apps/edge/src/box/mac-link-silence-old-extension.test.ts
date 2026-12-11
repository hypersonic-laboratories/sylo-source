// review-1672 r2: the edge holds a browser connection with a view on it to 5 s of silence. Only an extension of this change pings every 2 s while it holds a view;
// every extension in the field (0.1.3 and earlier) pings every 20 s and sends nothing while a view's picture does not flow (a sealed handshake that is slow, a tab
// closed with the phone in the background, a capture that stalls). Such an extension lists no `windows` in its box_admit (it never reads `sync`).
import { describe, expect, it, vi } from "vitest";
import { type LinkHost, MacLink } from "./mac-link.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const SECRET = "s".repeat(43);

class Sockets implements LinkHost {
  readonly all: { readonly socket: WebSocket; kept: unknown }[] = [];
  link: MacLink | undefined;
  acceptWebSocket(socket: WebSocket): void {
    socket.accept();
    const entry = { socket, kept: undefined as unknown };
    this.all.push(entry);
    Object.defineProperty(socket, "serializeAttachment", {
      value: (value: unknown): void => {
        entry.kept = value;
      },
    });
    Object.defineProperty(socket, "deserializeAttachment", { value: (): unknown => entry.kept });
    socket.addEventListener("message", (event) => void this.link?.message(socket, event.data));
  }
  getWebSockets(): WebSocket[] {
    return this.all.map((entry) => entry.socket);
  }
}

async function silentFor(admit: Record<string, unknown>, ms: number): Promise<{ closed: number | undefined; logs: unknown[] }> {
  const sockets = new Sockets();
  const logs: unknown[] = [];
  const link = new MacLink({ ctx: sockets, admit: async () => true, viewing: () => true, now: () => Date.now(), log: (_k, v) => void logs.push(v) });
  sockets.link = link;
  const pair = new WebSocketPair();
  sockets.acceptWebSocket(pair[1]);
  const browser = pair[0];
  let closed: number | undefined;
  browser.addEventListener("close", (event) => {
    closed = event.code;
  });
  browser.accept();
  browser.send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, start: START, ...admit }));
  await vi.waitFor(() => expect(link.connected("chrome-a")).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, ms));
  return { closed, logs };
}

describe("the 5 s silence rule and extensions that do not ping every 2 s", () => {
  it("does not drop the link of an extension in the field (admission lists views but no windows) after 6.5 s without a frame while a view is open", {
    timeout: 20_000,
  }, async () => {
    const { closed, logs } = await silentFor({ views: [] }, 6500);
    expect({ closed, silent: logs.some((v) => (v as { result?: string }).result === "silent") }).toEqual({ closed: undefined, silent: false });
  });

  it("(control) drops the link of an extension of this change (admission lists windows) after 6.5 s without a frame or ping", { timeout: 20_000 }, async () => {
    const { closed } = await silentFor({ views: [], windows: [] }, 6500);
    expect(closed).toBe(1013);
  });
});
