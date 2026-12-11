// A window with no WebRTC watches and drives the cloud's browser by pictures (the browser-box spec, rule 126, `sylo/pictures`): the app's real
// NekoStream against the broker's real Views and Neko, joined through a real WebSocket server of the broker's own, with a tiny neko behind them (an HTTP
// server for its API and its screencast, and a WebSocket for its signalling). It lives here because it reaches both sides, which no one app may.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

const SRC = (path: string): string => new URL(`../../${path}`, import.meta.url).href;

interface Picture {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly seq: number;
}
interface Stream {
  readonly phase: string;
  readonly canDrive: boolean;
  start(): void;
  close(): void;
  send(messages: readonly ArrayBuffer[]): void;
}
interface Socket {
  open: boolean;
  send(data: string | Uint8Array): void;
  listen(events: { message(data: string | Uint8Array): void; close(code: number): void }): void;
}
interface BoxViews {
  setRelay(relay: { urls: string[]; username: string; credential: string }): Promise<string>;
  open(view: string): Promise<string>;
  join(view: string, socket: Socket): void;
  setControl(view: string, control: "person" | "sylo"): Promise<string>;
  close(view: string): Promise<string>;
  pictureCounts(view: string): { sent: number } | undefined;
}

const load = async (path: string): Promise<Record<string, unknown>> => (await import(SRC(path))) as Record<string, unknown>;
const appNeko = await load("apps/app/src/core/browser/neko.ts");
const appInput = await load("apps/app/src/core/browser/input.ts");
const brokerViews = await load("apps/browser/src/broker/views.ts");
const brokerNeko = await load("apps/browser/src/broker/neko.ts");
const brokerSocket = await load("apps/browser/src/broker/websocket.ts");

const NekoStream = appNeko.NekoStream as new (options: Record<string, unknown>) => Stream;
const nekoInput = appInput.nekoInput as {
  move(x: number, y: number): ArrayBuffer;
  button(code: number, down: boolean): ArrayBuffer;
  key(keysym: number, down: boolean): ArrayBuffer;
};
const BUTTON = appInput.BUTTON as { left: number };
const Views = brokerViews.Views as new (neko: unknown, probes: undefined, reach: () => Promise<{ udp: null; tls: null }>) => BoxViews;
const Neko = brokerNeko.Neko as new (options: Record<string, unknown>) => { start(): Promise<void>; stop(): Promise<void> };
const openWebSocket = brokerSocket.openWebSocket as (socket: Duplex, head: Uint8Array, key: string, protocol: string | undefined, maxMessage: number) => Socket;

const jpeg = (tag: number): Buffer => Buffer.from([0xff, 0xd8, 0xff, 0xe0, tag, ...Array.from({ length: 2000 }, (_, at) => at % 251), 0xff, 0xd9]);
const OFFER = { view: "a", runId: "run-1", session: "s".repeat(43), expires: 0, ice: [], iceExpires: 0 };
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) {
    await undo();
  }
});

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

/** A tiny neko: its API (login, give, reset, the screencast) and its signalling, which records what the view sent it and applies input only from the host. */
async function fakeNeko() {
  const state = {
    picture: jpeg(1),
    casts: 0,
    unauthorised: 0,
    heard: [] as { event: string; payload?: unknown }[],
    applied: [] as { event: string; payload?: unknown }[],
    host: false,
  };
  const signalling: Socket[] = [];
  const json = (response: ServerResponse, value: unknown): void => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(value));
  };
  const give = (response: ServerResponse): void => {
    state.host = true;
    for (const peer of signalling) {
      peer.send(JSON.stringify({ event: "control/host", payload: { has_host: true, host_id: "session-1" } }));
    }
    response.end();
  };
  const cast = (request: IncomingMessage, response: ServerResponse): void => {
    if (request.headers.authorization !== "Bearer token-1") {
      state.unauthorised += 1;
      response.statusCode = 401;
      response.end();
      return;
    }
    state.casts += 1;
    response.setHeader("content-type", "image/jpeg");
    response.end(state.picture);
  };
  const routes = new Map<string, (request: IncomingMessage, response: ServerResponse) => void>([
    ["POST /api/login", (_request, response) => json(response, { id: "session-1", token: "token-1" })],
    ["POST /api/room/control/reset", (_request, response) => response.end()],
    ["POST /api/room/clipboard", (_request, response) => response.end()],
    ["GET /api/room/screen/cast.jpg", cast],
  ]);
  const server = createServer((request, response) => {
    const url = request.url ?? "";
    const route = routes.get(`${request.method} ${url}`);
    if (request.method === "POST" && url.startsWith("/api/room/control/give/")) {
      give(response);
    } else if (route === undefined) {
      response.statusCode = 404;
      response.end();
    } else {
      route(request, response);
    }
  });
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const key = request.headers["sec-websocket-key"] ?? "";
    if (!(request.url ?? "").startsWith("/api/ws?token=token-1")) {
      socket.destroy();
      return;
    }
    const ws = openWebSocket(socket, head, key, undefined, 1 << 20);
    signalling.push(ws);
    ws.listen({
      message: (data) => {
        const message = JSON.parse(String(data)) as { event: string; payload?: unknown };
        state.heard.push(message);
        if (message.event.startsWith("control/") && state.host) {
          state.applied.push(message);
        }
      },
      close: () => undefined,
    });
    ws.send(
      JSON.stringify({
        event: "system/init",
        payload: { session_id: "session-1", control_host: { has_host: false }, screen_size: { width: 1280, height: 800, rate: 30 } },
      }),
    );
  });
  return { state, port: await listen(server) };
}

/** The broker's side: real Views and Neko against `fakeNeko`, behind a WebSocket server that joins each connection to the view as the box's does. */
async function box(nekoPort: number) {
  class TestNeko extends Neko {
    override async start(): Promise<void> {}
    override async stop(): Promise<void> {}
  }
  const neko = new TestNeko({ binary: "none", args: [], env: {}, port: nekoPort, logFile: undefined });
  const views = new Views(neko, undefined, async () => ({ udp: null, tls: null }));
  await views.setRelay({ urls: ["turn:x"], username: "u", credential: "c" });
  await views.open("a");
  const server = createServer();
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const key = request.headers["sec-websocket-key"] ?? "";
    views.join("a", openWebSocket(socket, head, key, "sylo.view", 1 << 20));
  });
  return { views, port: await listen(server) };
}

function viewer(port: number, extra: Record<string, unknown> = {}) {
  const pictures: Picture[] = [];
  const phases: string[] = [];
  const hosts: boolean[] = [];
  let peers = 0;
  const stream = new NekoStream({
    url: `ws://127.0.0.1:${port}/view`,
    token: "device-token",
    offer: OFFER,
    pictures: true,
    socket: (url: string, protocols: string[]) => new WebSocket(url, protocols),
    peer: () => {
      peers += 1;
      throw new Error("a window with no WebRTC has no peer");
    },
    events: {
      phase: (phase: string) => phases.push(phase),
      stream: () => undefined,
      frame: () => undefined,
      host: (holds: boolean) => hosts.push(holds),
      screen: () => undefined,
      clipboard: () => undefined,
      focus: () => undefined,
      picture: (picture: Picture) => pictures.push(picture),
    },
    ...extra,
  });
  cleanup.push(() => stream.close());
  return { stream, pictures, phases, hosts, peers: () => peers };
}

const until = async (what: string, ready: () => boolean, ms = 5000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("pictures end to end: the app's NekoStream, the broker's Views and Neko, and a neko behind them", () => {
  it("asks for pictures, gets each new JPEG whole and at the screen's size, and never sets up a peer or a signal/request", async () => {
    const neko = await fakeNeko();
    const broker = await box(neko.port);
    const view = viewer(broker.port);
    view.stream.start();
    await until("the first picture", () => view.pictures.length > 0);
    expect(view.pictures[0]).toMatchObject({ width: 1280, height: 800, seq: 1 });
    expect(Buffer.from(view.pictures[0]?.jpeg ?? [])).toEqual(jpeg(1));
    expect(view.stream.phase).toBe("live");
    expect(view.peers()).toBe(0);
    expect(neko.state.unauthorised).toBe(0);
    // what neko's signalling heard from the view: no signal/request, no broker event
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(neko.state.heard.map((message) => message.event).filter((event) => event !== "client/heartbeat")).toEqual([]);

    // a new picture arrives; an unchanged one is not sent again
    const before = neko.state.casts;
    neko.state.picture = jpeg(2);
    await until("the second picture", () => view.pictures.length >= 2);
    expect(Buffer.from(view.pictures[1]?.jpeg ?? [])).toEqual(jpeg(2));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(view.pictures).toHaveLength(2);
    expect(neko.state.casts).toBeGreaterThan(before + 2);
    expect(broker.views.pictureCounts("a")?.sent).toBe(2);
  });

  it("drives the box with the view's input only once its session holds control, and neko applies it from the host alone", async () => {
    const neko = await fakeNeko();
    const broker = await box(neko.port);
    const view = viewer(broker.port);
    view.stream.start();
    await until("the first picture", () => view.pictures.length > 0);

    view.stream.send([nekoInput.move(1, 2)]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(neko.state.heard.filter((message) => message.event.startsWith("control/"))).toEqual([]);

    await broker.views.setControl("a", "person");
    await until("control", () => view.stream.canDrive);
    view.stream.send([nekoInput.move(640, 400), nekoInput.button(BUTTON.left, true), nekoInput.button(BUTTON.left, false), nekoInput.key(0xff0d, true)]);
    await until("the input", () => neko.state.applied.length >= 4);
    expect(neko.state.applied).toEqual([
      { event: "control/move", payload: { x: 640, y: 400 } },
      { event: "control/buttondown", payload: { code: 1 } },
      { event: "control/buttonup", payload: { code: 1 } },
      { event: "control/keydown", payload: { keysym: 0xff0d } },
    ]);
    expect(view.hosts).toContain(true);
  });

  it("stops asking neko for pictures when the view's connection closes, and sends a new connection nothing until it asks", async () => {
    const neko = await fakeNeko();
    const broker = await box(neko.port);
    const view = viewer(broker.port);
    view.stream.start();
    await until("the first picture", () => view.pictures.length > 0);
    view.stream.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const asked = neko.state.casts;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(neko.state.casts).toBe(asked);
    expect(broker.views.pictureCounts("a")).toBeUndefined();
  });
});
