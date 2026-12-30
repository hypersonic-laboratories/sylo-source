// The desktop app's window at the chats' routes (docs/specs/chats/v1.md, rules 37 and 54, from 1.4), and from 1.7 the app's page in a browser (rule 55): their
// two sockets take the pass or proof offered as a subprotocol from the window's two origins and the deployment's app origin alone, answer `sylo.chat` and never
// the credential, and log nothing of it; such an upgrade reads past a cookie and hands none on, and every other request still refuses one; their requests are
// answered across origins, for those origins alone; and a phone's header goes on as it went.
import { env } from "cloudflare:workers";
import {
  CHAT_PASS_HEADER,
  CHAT_PASS_OFFER,
  CHAT_SUBPROTOCOL,
  CHATS_PROOF_HEADER,
  CHATS_PROOF_OFFER,
  type ChatFrame,
  MAX_CHAT_OFFER,
  WINDOW_ORIGINS,
} from "@sylo/protocol/chat";
import { PING_WIRE, PONG_WIRE } from "@sylo/protocol/client/frames";
import { PRODUCTION_APP_ORIGIN, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN } from "@sylo/protocol/deployments-dev";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialShaped, logLine, REDACTED } from "../log.ts";
import worker, { type EdgeEnv } from "../main.ts";
import { type OwnChatRouteEnv, ownChatRoute } from "./own-routes.ts";
import { chatRoute } from "./routes.ts";
import { atNoon, b64u, eventually, random } from "./test-chat.ts";
import { friends } from "./test-own-world.ts";

const CHAT = `d.${"A".repeat(43)}`;
const ACCOUNT = b64u(random(32));
const edge = env as unknown as EdgeEnv;
const staging = { ...edge, SYLO_ENV: "staging" } as EdgeEnv;
/** The pages of another origin that staging answers: the window's two, and from 1.7 the app's. */
const PAGES = [...WINDOW_ORIGINS, STAGING_APP_ORIGIN];
const ELSEWHERE = [
  PRODUCTION_APP_ORIGIN,
  DEV_APP_ORIGIN,
  STAGING_APP_ORIGIN.replace("https:", "http:"),
  `${STAGING_APP_ORIGIN}.evil.example`,
  `${STAGING_APP_ORIGIN}:8443`,
  STAGING_KEY_PAGE,
  "https://evil.example",
  "http://tauri.localhost",
  "tauri://localhost:8080",
  "https://tauri.localhost.evil.example",
  "tauri://localhost/",
  "null",
  "https://edge.example.com",
  "",
];

/** What was written to the console while a test ran. */
let written: string[] = [];

beforeEach(() => {
  written = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    written.push(String(line));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** An object's answer to an upgrade, as the chat's object and the own object give it: a socket, naming no subprotocol. */
function opened(): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  return new Response(null, { status: 101, webSocket: client });
}

/** Objects that keep what they were handed, and answer an upgrade with a socket and anything else with `{}`. */
function spies() {
  const asked: Request[] = [];
  const answer = (handed: Request): Promise<Response> => {
    asked.push(handed);
    return Promise.resolve(handed.headers.get("upgrade") === "websocket" ? opened() : Response.json({}));
  };
  const namespace = { idFromName: (name: string) => name, get: () => ({ fetch: answer }), jurisdiction: () => namespace };
  const bindings = { ...staging, CHAT: namespace } as unknown as EdgeEnv;
  return {
    asked,
    chat: (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://edge.example.com/chat/${CHAT}/${path}`, init), bindings),
    own: (path: string, init: RequestInit = {}, pastLimit = false) =>
      ownChatRoute(new Request(`https://edge.example.com/chats/${ACCOUNT}/${path}`, init), staging as OwnChatRouteEnv, {
        own: () => ({ fetch: answer }),
        pastLimit: () => Promise.resolve(pastLimit),
        retryMs: 7000,
      }),
  };
}

function upgrade(headers: Record<string, string>): RequestInit {
  return { headers: { upgrade: "websocket", ...headers } };
}

async function said(response: Response): Promise<readonly [number, unknown]> {
  return [response.status, await response.json()];
}

/** The answer's headers, the socket closed. */
function headersOf(response: Response): Record<string, string> {
  response.webSocket?.accept();
  response.webSocket?.close(1000);
  return Object.fromEntries(response.headers);
}

/** Each socket: its route, the header a phone puts its credential in, the window's prefix, a credential of its form, and the code for none. */
const SOCKETS = [
  { socket: "a chat's", header: CHAT_PASS_HEADER, prefix: CHAT_PASS_OFFER, good: () => b64u(random(32)), bad: b64u(random(31)), code: "no_pass" },
  { socket: "the list's", header: CHATS_PROOF_HEADER, prefix: CHATS_PROOF_OFFER, good: () => b64u(random(300)), bad: "?".repeat(40), code: "unauthenticated" },
] as const;

type Socket = (typeof SOCKETS)[number];

/** Opens `socket` through the Worker with these headers. */
function open(rig: ReturnType<typeof spies>, socket: Socket, headers: Record<string, string>): Promise<Response> {
  return socket.header === CHAT_PASS_HEADER ? rig.chat("live", upgrade(headers)) : rig.own("live", upgrade(headers));
}

describe.each(SOCKETS)("$socket socket from the desktop window and the app's page", (socket) => {
  it.each(PAGES)("takes the offer of the page at %s beside `sylo.chat`, hands the object the header, and answers `sylo.chat` alone", async (origin) => {
    const rig = spies();
    const credential = socket.good();
    const answer = await open(rig, socket, { origin, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}` });
    expect(answer.status).toBe(101);
    const headers = headersOf(answer);
    expect(headers["sec-websocket-protocol"]).toBe(CHAT_SUBPROTOCOL);
    // Never echoed, in any header of the answer.
    expect(JSON.stringify(headers)).not.toContain(credential);
    const [handed] = rig.asked;
    expect(Object.fromEntries(handed?.headers ?? [])).toEqual({ [socket.header]: credential, upgrade: "websocket" });
    expect(written.filter((line) => line.includes(credential) || credentialShaped(line))).toEqual([]);
  });

  it("takes an offer of 4096 bytes, and refuses one longer", async () => {
    const rig = spies();
    const credential = socket.good();
    const offer = `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}, x`;
    const padded = (length: number) => `${offer}${"x".repeat(length - offer.length)}`;
    const origin = WINDOW_ORIGINS[0] ?? "";
    const fits = await open(rig, socket, { origin, "sec-websocket-protocol": padded(MAX_CHAT_OFFER) });
    expect([fits.status, headersOf(fits)["sec-websocket-protocol"]]).toEqual([101, CHAT_SUBPROTOCOL]);
    expect(rig.asked.splice(0)).toHaveLength(1);
    const over = await open(rig, socket, { origin, "sec-websocket-protocol": padded(MAX_CHAT_OFFER + 1) });
    expect(await said(over)).toEqual([401, { error: socket.code }]);
    expect(rig.asked).toEqual([]);
  });

  it("refuses an offer from any other origin, or with none, as one with no credential, and wakes no object", async () => {
    const rig = spies();
    const credential = socket.good();
    const offer = `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}`;
    for (const origin of [...ELSEWHERE, undefined]) {
      const answer = await open(rig, socket, { ...(origin === undefined ? {} : { origin }), "sec-websocket-protocol": offer });
      expect([origin, answer.headers.get("sec-websocket-protocol"), ...(await said(answer))]).toEqual([origin, null, 401, { error: socket.code }]);
      // A page of another origin is allowed nothing here.
      expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(rig.asked).toEqual([]);
    expect(written.filter((line) => line.includes(credential) || credentialShaped(line))).toEqual([]);
    // The origin alone made the difference: the same offer from the window is taken.
    expect((await open(rig, socket, { origin: WINDOW_ORIGINS[0] ?? "", "sec-websocket-protocol": offer })).status).toBe(101);
  });

  it("refuses, from the window too, an offer beside the header, two offers, one without `sylo.chat`, and one of another form", async () => {
    const rig = spies();
    const credential = socket.good();
    const origin = WINDOW_ORIGINS[1] ?? "";
    for (const headers of [
      { "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}`, [socket.header]: credential },
      { "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}, ${socket.prefix}${credential}` },
      { "sec-websocket-protocol": `${socket.prefix}${credential}` },
      { "sec-websocket-protocol": `sylo, ${socket.prefix}${credential}` },
      { "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${socket.bad}` },
      { "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}` },
    ]) {
      expect(await said(await open(rig, socket, { origin, ...headers }))).toEqual([401, { error: socket.code }]);
    }
    expect(rig.asked).toEqual([]);
  });

  it("counts an offer for nothing on any request but the socket's upgrade", async () => {
    const rig = spies();
    const credential = socket.good();
    const origin = WINDOW_ORIGINS[0] ?? "";
    const offer = { origin, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}` };
    const asks =
      socket.header === CHAT_PASS_HEADER
        ? [rig.chat("messages", { headers: offer }), rig.chat("messages", upgrade(offer)), rig.chat("live", { headers: offer })]
        : [rig.own("list", { headers: offer }), rig.own("list", upgrade(offer)), rig.own("live", { headers: offer })];
    for (const answer of await Promise.all(asks)) {
      expect(await said(answer)).toEqual([401, { error: socket.code }]);
    }
    expect(rig.asked).toEqual([]);
    // The same offer on the socket's upgrade is taken.
    expect((await open(rig, socket, offer)).status).toBe(101);
  });

  it("goes on taking a phone's header, from no origin or the edge's own, and answers a phone's upgrade with no subprotocol and nothing for another origin", async () => {
    const rig = spies();
    const credential = socket.good();
    for (const origin of [undefined, "https://edge.example.com"]) {
      const answer = await open(rig, socket, { ...(origin === undefined ? {} : { origin }), [socket.header]: credential });
      expect(answer.status).toBe(101);
      const headers = headersOf(answer);
      expect([headers["sec-websocket-protocol"], headers["access-control-allow-origin"], headers.vary]).toEqual([undefined, undefined, undefined]);
      expect(Object.fromEntries(rig.asked.splice(0)[0]?.headers ?? [])).toEqual({ [socket.header]: credential, upgrade: "websocket" });
    }
    // An upgrade that offers `sylo.chat` beside the header is answered with it, as the rule says of every upgrade that offers it.
    const named = await open(rig, socket, { [socket.header]: credential, "sec-websocket-protocol": CHAT_SUBPROTOCOL });
    expect([named.status, headersOf(named)["sec-websocket-protocol"]]).toEqual([101, CHAT_SUBPROTOCOL]);
  });
});

describe("a preflight", () => {
  const paths = [`/chat/${CHAT}/messages`, `/chat/${CHAT}/live`, `/chats/${ACCOUNT}/pass`, `/chats/${ACCOUNT}/live`];

  it.each(PAGES)("from the page at %s is answered with its origin, the two headers and a body's type, GET and POST, and no credentials", async (origin) => {
    const headers = { origin, "access-control-request-method": "POST", "access-control-request-headers": "sylo-pass, content-type" };
    for (const path of paths) {
      const answer = await worker.fetch(new Request(`https://edge.example.com${path}`, { method: "OPTIONS", headers }), staging);
      expect([path, answer.status]).toEqual([path, 204]);
      expect(Object.fromEntries(answer.headers)).toEqual({
        "access-control-allow-origin": origin,
        "access-control-allow-headers": "sylo-pass, sylo-proof, content-type",
        "access-control-allow-methods": "GET, POST",
        "access-control-expose-headers": "retry-after",
        "access-control-max-age": "600",
        vary: "Origin",
      });
    }
  });

  it("from any other origin, or with none, is answered as any request of no route, with nothing for its page", async () => {
    for (const origin of [...ELSEWHERE, undefined]) {
      const headers = { ...(origin === undefined ? {} : { origin }), "access-control-request-method": "GET" };
      for (const path of paths) {
        const answer = await worker.fetch(new Request(`https://edge.example.com${path}`, { method: "OPTIONS", headers }), staging);
        expect([origin, path, ...(await said(answer))]).toEqual([origin, path, 404, { error: "not_found" }]);
        expect([...answer.headers.keys()].filter((name) => name.startsWith("access-control-") || name === "vary")).toEqual([]);
      }
    }
    // The origin alone made the difference: the window's is answered.
    const window = await worker.fetch(
      new Request(`https://edge.example.com${paths[0]}`, { method: "OPTIONS", headers: { origin: "tauri://localhost" } }),
      staging,
    );
    expect(window.status).toBe(204);
  });

  it("where chats are closed, is refused as every request is, in an answer the window's page may read", async () => {
    const origin = WINDOW_ORIGINS[0] ?? "";
    const answer = await worker.fetch(new Request(`https://edge.example.com/chat/${CHAT}/messages`, { method: "OPTIONS", headers: { origin } }), {
      ...edge,
      SYLO_ENV: "production",
    } as EdgeEnv);
    expect(await said(answer)).toEqual([403, { error: "not_available" }]);
    expect(answer.headers.get("access-control-allow-origin")).toBe(origin);
  });
});

describe("an answer to the window or the app's page", () => {
  it("names its origin and lets its page read `Retry-After`, a refusal's too; an answer to any other origin names none", async () => {
    const rig = spies();
    const pass = b64u(random(32));
    for (const origin of PAGES) {
      for (const answer of [
        await rig.chat("messages", { headers: { origin, [CHAT_PASS_HEADER]: pass } }),
        await rig.chat("messages", { headers: { origin } }),
        await rig.own("list", { headers: { origin } }, true),
      ]) {
        expect([answer.headers.get("access-control-allow-origin"), answer.headers.get("access-control-expose-headers"), answer.headers.get("vary")]).toEqual([
          origin,
          "retry-after",
          "Origin",
        ]);
        expect(answer.headers.get("access-control-allow-credentials")).toBeNull();
      }
    }
    const limited = await rig.own("list", { headers: { origin: WINDOW_ORIGINS[0] ?? "" } }, true);
    expect([limited.status, limited.headers.get("retry-after")]).toEqual([429, "7"]);
    for (const origin of [...ELSEWHERE, undefined]) {
      const answer = await rig.chat("messages", { headers: { ...(origin === undefined ? {} : { origin }), [CHAT_PASS_HEADER]: pass } });
      expect([answer.status, answer.headers.get("access-control-allow-origin"), answer.headers.get("vary")]).toEqual([200, null, null]);
    }
  });
});

describe("the app's origin, by deployment (from 1.7)", () => {
  const preflightOn = (bindings: Partial<EdgeEnv>, origin: string) =>
    worker.fetch(new Request(`https://edge.example.com/chats/${ACCOUNT}/pass`, { method: "OPTIONS", headers: { origin } }), {
      ...edge,
      ...bindings,
    } as EdgeEnv);

  it("is staging's fixed one, a local deployment's as its `APP_ORIGIN` names it, and none on production or where nothing names one", async () => {
    expect((await preflightOn({ SYLO_ENV: "staging", APP_ORIGIN: "https://elsewhere.example" }, STAGING_APP_ORIGIN)).status).toBe(204);
    expect((await preflightOn({ SYLO_ENV: "staging", APP_ORIGIN: "https://elsewhere.example" }, "https://elsewhere.example")).status).toBe(404);
    const local = "http://localhost:8081";
    const answered = await preflightOn({ SYLO_ENV: "local", APP_ORIGIN: local }, local);
    expect([answered.status, answered.headers.get("access-control-allow-origin")]).toEqual([204, local]);
    for (const [named, origin] of [
      [undefined, local],
      [`${local}/`, local],
      ["http://example.com", "http://example.com"],
      [local, "http://localhost:8082"],
      [local, STAGING_APP_ORIGIN],
    ] as const) {
      const answer = await preflightOn({ SYLO_ENV: "local", ...(named === undefined ? {} : { APP_ORIGIN: named }) }, origin);
      expect([named, origin, ...(await said(answer))]).toEqual([named, origin, 404, { error: "not_found" }]);
    }
    // Production has none while rule 4 keeps chats closed there: every request is `not_available` first, and names no app's origin.
    for (const origin of [PRODUCTION_APP_ORIGIN, STAGING_APP_ORIGIN]) {
      const answer = await preflightOn({ SYLO_ENV: "production", APP_ORIGIN: origin }, origin);
      expect([origin, ...(await said(answer)), answer.headers.get("access-control-allow-origin")]).toEqual([origin, 403, { error: "not_available" }, null]);
    }
  });
});

describe("a cookie (rule 37, from 1.7)", () => {
  const siteCookie = "__cf_bm=a-sylo-im-wide-cookie; theme=dusk";
  const cookieLines = (): string[] => written.filter((line) => line.includes("sylo-im-wide") || line.includes("dusk"));

  describe.each(SOCKETS)("on $socket socket's upgrade", (socket) => {
    it.each(PAGES)("is read past when the page at %s offers its credential and the offer is taken, and no object is handed it", async (origin) => {
      const rig = spies();
      const credential = socket.good();
      const answer = await open(rig, socket, { origin, cookie: siteCookie, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}` });
      expect([answer.status, headersOf(answer)["sec-websocket-protocol"]]).toEqual([101, CHAT_SUBPROTOCOL]);
      expect(Object.fromEntries(rig.asked[0]?.headers ?? [])).toEqual({ [socket.header]: credential, upgrade: "websocket" });
      expect(cookieLines()).toEqual([]);
    });

    it("is `credential_sent` where the offer isn't taken, as is an `Authorization` header where it is", async () => {
      const rig = spies();
      const credential = socket.good();
      const offer = `${CHAT_SUBPROTOCOL}, ${socket.prefix}${credential}`;
      const origin = STAGING_APP_ORIGIN;
      for (const headers of [
        ...[...ELSEWHERE, undefined].map((other) => ({
          ...(other === undefined ? {} : { origin: other }),
          cookie: siteCookie,
          "sec-websocket-protocol": offer,
        })),
        // No offer at all: a phone's header, or nothing.
        { origin, cookie: siteCookie, [socket.header]: credential },
        { origin, cookie: siteCookie },
        { origin, cookie: siteCookie, "sec-websocket-protocol": CHAT_SUBPROTOCOL },
        // An offer that isn't taken: beside the header, without `sylo.chat`, past 4096 bytes.
        { origin, cookie: siteCookie, "sec-websocket-protocol": offer, [socket.header]: credential },
        { origin, cookie: siteCookie, "sec-websocket-protocol": `${socket.prefix}${credential}` },
        { origin, cookie: siteCookie, "sec-websocket-protocol": `${offer}, ${"x".repeat(MAX_CHAT_OFFER)}` },
        { origin, authorization: "Bearer x", "sec-websocket-protocol": offer },
      ]) {
        expect(await said(await open(rig, socket, headers))).toEqual([400, { error: "credential_sent" }]);
      }
      expect(rig.asked).toEqual([]);
      // The offer being taken alone made the difference.
      expect((await open(rig, socket, { origin, cookie: siteCookie, "sec-websocket-protocol": offer })).status).toBe(101);
    });
  });

  it("is `credential_sent` on every other request, the app's page's and the window's among them, an offer beside it counting for nothing", async () => {
    const rig = spies();
    for (const origin of PAGES) {
      for (const socket of SOCKETS) {
        const headers = { origin, cookie: siteCookie, [socket.header]: socket.good() };
        const offered = { origin, cookie: siteCookie, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${socket.good()}` };
        const asks =
          socket.header === CHAT_PASS_HEADER
            ? [rig.chat("messages", { headers }), rig.chat("messages", upgrade(offered)), rig.chat("live", { headers: offered })]
            : [rig.own("list", { headers }), rig.own("list", upgrade(offered)), rig.own("live", { headers: offered })];
        for (const answer of await Promise.all(asks)) {
          expect([origin, ...(await said(answer))]).toEqual([origin, 400, { error: "credential_sent" }]);
          // Still an answer its page may read.
          expect(answer.headers.get("access-control-allow-origin")).toBe(origin);
        }
      }
    }
    expect(rig.asked).toEqual([]);
    // The same cookie on the socket's upgrade with the offer taken is read past.
    const [socket] = SOCKETS;
    const taken = { origin: STAGING_APP_ORIGIN, cookie: siteCookie, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${socket.prefix}${socket.good()}` };
    expect((await open(rig, socket, taken)).status).toBe(101);
  });
});

describe("a log line that holds an offer", () => {
  it("is redacted, a pass's and a proof's alike", () => {
    for (const value of [`${CHAT_SUBPROTOCOL}, ${CHAT_PASS_OFFER}${b64u(random(32))}`, `${CHAT_SUBPROTOCOL}, ${CHATS_PROOF_OFFER}${b64u(random(300))}`]) {
      expect(credentialShaped(value)).toBe(true);
      expect(logLine("chat.route", { code: value })).toBe(`{"event":"chat.route","code":"${REDACTED}"}`);
    }
  });
});

describe("the window's sockets on the real objects", () => {
  const world = globalThis as { chatWorld?: { readonly real: boolean } | undefined };
  beforeEach(() => {
    atNoon();
    world.chatWorld = { real: true };
  });
  afterEach(() => {
    vi.useRealTimers();
    world.chatWorld = undefined;
  });

  it("open by a pass and a proof offered, the chat's socket giving its first frame and the list's its pong, and log neither", async () => {
    const { a, b, chat } = await friends();
    const pass = b64u((await a.pass(b)).bytes);
    const offer = `${CHAT_SUBPROTOCOL}, ${CHAT_PASS_OFFER}${pass}`;
    const live = await chatRoute(
      new Request(`https://edge.test/chat/${chat.chat}/live`, upgrade({ origin: "tauri://localhost", "sec-websocket-protocol": offer })),
      env,
    );
    expect([live.status, live.headers.get("sec-websocket-protocol")]).toEqual([101, CHAT_SUBPROTOCOL]);
    const frames: ChatFrame[] = [];
    live.webSocket?.addEventListener("message", ({ data }) => {
      frames.push(JSON.parse(String(data)) as ChatFrame);
    });
    live.webSocket?.accept();
    await eventually(() => expect(frames.map(({ type }) => type)).toContain("now"));
    live.webSocket?.close(1000);

    const proof = a.proof("GET", `/chats/${a.id}/live`, "");
    const headers = upgrade({ origin: "https://tauri.localhost", "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${CHATS_PROOF_OFFER}${proof}` }).headers;
    const list = await a.fetch("GET", "live", undefined, { proof: null, headers: headers as Record<string, string> });
    expect([list.status, list.headers.get("sec-websocket-protocol")]).toEqual([101, CHAT_SUBPROTOCOL]);
    const heard: string[] = [];
    list.webSocket?.addEventListener("message", ({ data }) => {
      heard.push(String(data));
    });
    list.webSocket?.accept();
    list.webSocket?.send(PING_WIRE);
    await eventually(() => expect(heard).toContain(PONG_WIRE));
    list.webSocket?.close(1000);

    expect(written.filter((line) => line.includes(pass) || line.includes(proof))).toEqual([]);
  });
});
