// The sealed view's chunks on the browser's link, in workerd: a `view_msg` frame goes to the views and never to the box bridge, and the edge
// writes one to the browser outside the bridge's pair.
import { encodeViewMsg, viewGoneWire } from "@sylo/protocol/box/view";
import { describe, expect, it, vi } from "vitest";
import { ChromeSessions } from "./chrome-session.ts";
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

describe("a view_msg on the browser's link", () => {
  it("reaches the views' hook and not the bridge, and the edge can write one to the browser", async () => {
    const sockets = new Sockets();
    const chunks: [string, string][] = [];
    const link = new MacLink({
      ctx: sockets,
      admit: async () => true,
      viewFrame: (text, start) => void chunks.push([text, start]),
      now: () => Date.now(),
      log: () => undefined,
    });
    sockets.link = link;
    const pair = new WebSocketPair();
    sockets.acceptWebSocket(pair[1]);
    const browser = pair[0];
    const got: string[] = [];
    browser.addEventListener("message", (event) => {
      got.push(String(event.data));
    });
    browser.accept();
    browser.send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, start: START }));
    await vi.waitFor(() => expect(link.connected("chrome-a")).toBe(true));

    const bridgeSide = (await link.endpoint("chrome-a")?.upgrade())?.webSocket;
    const toBridge: string[] = [];
    bridgeSide?.accept();
    bridgeSide?.addEventListener("message", (event) => {
      toBridge.push(String(event.data));
    });
    const chunk = encodeViewMsg({ view: "c1", more: false, data: new Uint8Array([1, 2, 3]) });
    browser.send(chunk);
    browser.send('{"v":1,"type":"ping"}');
    await vi.waitFor(() => expect(toBridge).toEqual(['{"v":1,"type":"ping"}']));
    // The hook is told which connection the chunk came on, so a view can take only its own browser's.
    expect(chunks).toEqual([[chunk, START]]);

    expect(link.sendRaw(chunk, START)).toBe(true);
    await vi.waitFor(() => expect(got).toContain(chunk));
    // A write for another connection reaches no one: the view is not that browser's.
    expect(link.sendRaw(chunk, "another-start")).toBe(false);
  });

  it("hands the windows an admission lists to the admitted hook, leaves out a list that names no window, and takes a view_gone note for the views and not the bridge", async () => {
    const sockets = new Sockets();
    const admissions: unknown[] = [];
    const gone: [string, string, string][] = [];
    const link = new MacLink({
      ctx: sockets,
      admit: async () => true,
      admitted: (hostId, _machine, start, views, windows) => void admissions.push([hostId, start, views, windows]),
      viewGone: (hostId, start, view) => void gone.push([hostId, start, view]),
      now: () => Date.now(),
      log: () => undefined,
    });
    sockets.link = link;
    const pair = new WebSocketPair();
    sockets.acceptWebSocket(pair[1]);
    const browser = pair[0];
    browser.accept();
    browser.send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, start: START, views: [], windows: ["w1", "w2"] }));
    await vi.waitFor(() => expect(link.connected("chrome-a")).toBe(true));
    expect(admissions).toEqual([["chrome-a", START, [], ["w1", "w2"]]]);

    const bridgeSide = (await link.endpoint("chrome-a")?.upgrade())?.webSocket;
    const toBridge: string[] = [];
    bridgeSide?.accept();
    bridgeSide?.addEventListener("message", (event) => {
      toBridge.push(String(event.data));
    });
    browser.send(viewGoneWire("cAAAAAAAAAAAAAAAA"));
    browser.send('{"v":1,"type":"ping"}');
    await vi.waitFor(() => expect(toBridge).toEqual(['{"v":1,"type":"ping"}']));
    expect(gone).toEqual([["chrome-a", START, "cAAAAAAAAAAAAAAAA"]]);

    // a list that names something that is no window is left out: the browser is admitted, and the edge rebuilds nothing from it
    const other = new WebSocketPair();
    sockets.acceptWebSocket(other[1]);
    other[0].accept();
    other[0].send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-b", secret: SECRET, start: START, windows: ["w1", "../x"] }));
    await vi.waitFor(() => expect(link.connected("chrome-b")).toBe(true));
    expect(admissions.at(-1)).toEqual(["chrome-b", START, undefined, undefined]);
  });

  it("tells which connection stopped standing: one that closed, and one a newer connection of the same browser replaced", async () => {
    const sockets = new Sockets();
    const ended: string[] = [];
    const lost: [string, boolean][] = [];
    const link = new MacLink({
      ctx: sockets,
      admit: async () => true,
      away: (start, final) => void ended.push(`${start}${final ? " final" : ""}`),
      lost: (hostId, remaining) => void lost.push([hostId, remaining]),
      now: () => Date.now(),
      replaceAfterMs: 0,
      log: () => undefined,
    });
    sockets.link = link;
    const connect = async (start: string): Promise<WebSocket> => {
      const pair = new WebSocketPair();
      sockets.acceptWebSocket(pair[1]);
      pair[0].accept();
      pair[0].send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, start }));
      return pair[0];
    };
    const Second = "BBBBBBBBBBBBBBBBBBBBBB";
    await connect(START);
    await vi.waitFor(() => expect(link.connected("chrome-a")).toBe(true));
    // the browser comes back before the edge has seen its old connection go (a link that dropped with a 1006): the newer replaces the older
    await connect(Second);
    await vi.waitFor(() => expect(ended).toEqual([START]));
    // a replaced connection is never reported lost (a newer one stands), which is why its views are paused by `away`
    expect(lost).toEqual([]);
    const second = sockets.all.find((entry) => (entry.kept as { start?: string } | undefined)?.start === Second);
    if (second === undefined) {
      throw new Error("the second connection is not kept");
    }
    await link.closed(second.socket);
    expect(ended).toEqual([START, Second]);
    expect(lost).toEqual([["chrome-a", false]]);
  });

  it("tells whether the browser that went away holds its views for the session: only one that said calls", async () => {
    const sockets = new Sockets();
    const sessions: [string, boolean][] = [];
    const link = new MacLink({
      ctx: sockets,
      admit: async () => true,
      away: (start, _final, _keeps, session) => void sessions.push([start, session]),
      now: () => Date.now(),
      replaceAfterMs: 0,
      log: () => undefined,
    });
    sockets.link = link;
    const connect = async (hostId: string, start: string, calls: boolean): Promise<void> => {
      const pair = new WebSocketPair();
      sockets.acceptWebSocket(pair[1]);
      pair[0].accept();
      pair[0].send(JSON.stringify({ v: 1, type: "box_admit", hostId, secret: SECRET, start, ...(calls ? { calls: true } : {}) }));
      await vi.waitFor(() => expect(link.connected(hostId)).toBe(true));
    };
    const Second = "BBBBBBBBBBBBBBBBBBBBBB";
    await connect("chrome-a", START, true);
    await connect("chrome-b", Second, false);
    for (const entry of [...sockets.all]) {
      await link.closed(entry.socket);
    }
    expect(sessions).toContainEqual([START, true]);
    expect(sessions).toContainEqual([Second, false]);
  });

  it("tells the old connection is away before the new one is admitted when the replacing connection has the same start, as the extension's reconnect has", async () => {
    const sockets = new Sockets();
    const order: string[] = [];
    const link = new MacLink({
      ctx: sockets,
      admit: async () => true,
      away: (start) => void order.push(`away ${start}`),
      admitted: (_host, _machine, start) => void order.push(`admitted ${start}`),
      lost: (hostId, remaining) => void order.push(`lost ${hostId} ${remaining}`),
      now: () => Date.now(),
      replaceAfterMs: 0,
      log: () => undefined,
    });
    sockets.link = link;
    const connect = (): void => {
      const pair = new WebSocketPair();
      sockets.acceptWebSocket(pair[1]);
      pair[0].accept();
      pair[0].send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, start: START }));
    };
    connect();
    await vi.waitFor(() => expect(link.connected("chrome-a")).toBe(true));
    connect();
    await vi.waitFor(() => expect(order).toEqual([`admitted ${START}`, `away ${START}`, `admitted ${START}`]));
    // the one that replaced it still stands and is the one a view is served on
    expect(link.connected("chrome-a")).toBe(true);
    expect(link.sendRaw("x", START)).toBe(true);
    // the replaced socket's own close arrives later: it ends nothing, as the start it carries is now the newer connection's
    await link.closed(sockets.all[0]?.socket as WebSocket);
    expect(order).toEqual([`admitted ${START}`, `away ${START}`, `admitted ${START}`]);
    expect(link.connected("chrome-a")).toBe(true);
  });

  it("is written to no browser while none is admitted", () => {
    const link = new MacLink({ ctx: new Sockets(), admit: async () => true, now: () => Date.now(), log: () => undefined });
    expect(link.sendRaw("x")).toBe(false);
  });
});

describe("the session record at an admission", () => {
  const viewId = `c${"1".repeat(16)}`;
  const unknownId = `c${"2".repeat(16)}`;

  function link(sessions: ChromeSessions, admissions: unknown[]) {
    const sockets = new Sockets();
    const made = new MacLink({
      ctx: sockets,
      sessions,
      admit: async () => true,
      admitted: (hostId, _machine, start, views, _windows, resumed) => void admissions.push([hostId, start, views, resumed]),
      now: () => 1000,
      replaceAfterMs: 0,
      log: () => undefined,
    });
    sockets.link = made;
    return { sockets, link: made };
  }

  function admitAs(world: ReturnType<typeof link>, body: Record<string, unknown>): string[] {
    const pair = new WebSocketPair();
    const told: string[] = [];
    world.sockets.acceptWebSocket(pair[1]);
    pair[0].addEventListener("message", (event) => told.push(String(event.data)));
    pair[0].accept();
    pair[0].send(JSON.stringify({ v: 1, type: "box_admit", hostId: "chrome-a", secret: SECRET, ...body }));
    return told;
  }

  function kept() {
    const map = new Map<string, unknown>();
    return {
      get: (key: string) => map.get(key),
      put: (key: string, value: unknown) => void map.set(key, structuredClone(value)),
      delete: (key: string) => map.delete(key),
    };
  }

  it("keeps the worker admitted last in the record, resumes the same worker of an extension that says it resumes, even for a link of a restarted object, and not an extension that does not", async () => {
    const store = kept();
    const sessions = new ChromeSessions(store);
    const admissions: unknown[] = [];
    const first = link(sessions, admissions);
    admitAs(first, { start: START, views: [], resumes: true, calls: true });
    await vi.waitFor(() => expect(admissions).toHaveLength(1));
    expect(admissions[0]).toEqual(["chrome-a", START, [], false]);
    expect(first.link.session("chrome-a")).toEqual({ start: START, calls: true });
    // the view is the edge's, and the object restarts: a new link over the same storage finds the worker and resumes it
    sessions.openView("chrome-a", viewId, { runId: "run-1", holder: "person" });
    const restarted = link(new ChromeSessions(store), admissions);
    expect(restarted.link.session("chrome-a")).toEqual({ start: START, calls: true });
    admitAs(restarted, { start: START, views: [viewId, unknownId], resumes: true, calls: true });
    await vi.waitFor(() => expect(admissions).toHaveLength(2));
    expect(admissions[1]).toEqual(["chrome-a", START, [viewId, unknownId], true]);
    // (the view it lists that the edge has no record of is left out of the desired state, which closes it)
    expect(sessions.desired("chrome-a").views.map((view) => view.id)).toEqual([viewId]);
    expect(Object.keys(sessions.get("chrome-a")?.views ?? {})).toEqual([viewId]);
    // an extension that does not say it resumes is told nothing resumed, and the same worker's views it lists are kept, as they paused through a blink before
    const old = link(new ChromeSessions(store), admissions);
    admitAs(old, { start: START, views: [viewId] });
    await vi.waitFor(() => expect(admissions).toHaveLength(3));
    expect(admissions[2]).toEqual(["chrome-a", START, [viewId], false]);
    expect(Object.keys(sessions.get("chrome-a")?.views ?? {})).toEqual([viewId]);
  });
});
