// The edge's `/view` route (the client protocol, rules 340 and 345): a live view's connection, its token checked as a client connection's is,
// a browser's refused, handed to the person's Sylo with the one-time session alone (or, with none, to be presented on the offer); the Sylo answers `sylo.view` and closes a connection
// whose session it never offered with 1008.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { accountOf, keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

let key: SessionKey;
let keys: string;

beforeAll(async () => {
  key = await sessionKey("session-1");
  keys = keysSecret(key);
});

const SESSION = encodeBase64url(new Uint8Array(32).fill(4));

function edgeEnv(): EdgeEnv {
  return { ...env, SESSION_TOKEN_KEYS: keys };
}

function view(protocols: string | undefined, init: { readonly method?: string; readonly upgrade?: boolean } = {}): Promise<Response> {
  const headers: Record<string, string> = init.upgrade === false ? {} : { upgrade: "websocket" };
  if (protocols !== undefined) {
    headers["sec-websocket-protocol"] = protocols;
  }
  return worker.fetch(new Request("https://edge.example.com/view", { method: init.method ?? "GET", headers }), edgeEnv());
}

describe("the edge's /view route", () => {
  it("hands a full device's connection to its Sylo, which answers sylo.view and closes one whose session it never offered with 1008", async () => {
    const token = await mintToken(key, { acct: accountOf(41) });
    const response = await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION}`);
    expect(response.status).toBe(101);
    expect(response.headers.get("sec-websocket-protocol")).toBe("sylo.view");
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("no WebSocket");
    }
    const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
    socket.accept();
    expect(await closed).toBe(1008);
  });

  it("hands a browser's connection to its Sylo as it does a device's: the session it names is the only right it brings (rule 727)", async () => {
    const browser = await mintToken(key, { acct: accountOf(43), grant: encodeBase64url(new Uint8Array(32).fill(9)), dev: undefined });
    const response = await view(`sylo.view, sylo.bearer.${browser}, sylo.viewer.${SESSION}`);
    expect(response.status).toBe(101);
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("no WebSocket");
    }
    const closed = new Promise<number>((resolve) => socket.addEventListener("close", (event) => resolve(event.code)));
    socket.accept();
    // No view of that session was offered, so its Sylo shuts it, as it does a device's.
    expect(await closed).toBe(1008);
  });

  it("vault_token_refused_on_view_route: a web device's token is a vault connection's alone (backend API spec, rule 148), refused 403", async () => {
    const token = await mintToken(key, { acct: accountOf(44), vault: true, dev: undefined });
    const answer = await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION}`);
    expect([answer.status, await answer.text()]).toEqual([403, "This sign-in opens only the Vault\n"]);
  });

  it("parks an offer with no session even when no connection of the account is open (it is bound at its join, to a view whose opener speaks view_late_session), and passes nothing", async () => {
    const token = await mintToken(key, { acct: accountOf(45) });
    const response = await view(`sylo.view, sylo.bearer.${token}`);
    expect(response.status).toBe(101);
    expect(response.headers.get("sec-websocket-protocol")).toBe("sylo.view");
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error("no WebSocket");
    }
    const heard: unknown[] = [];
    socket.addEventListener("message", (event) => heard.push(event.data));
    socket.accept();
    socket.close(1000);
    expect(heard).toEqual([]);
  });

  it("refuses a missing or unknown token, and an offer without sylo.view", async () => {
    const account = accountOf(42);
    const token = await mintToken(key, { acct: account });
    const stranger = await mintToken(await sessionKey("session-1"), { acct: account });
    expect((await view(`sylo.view, sylo.viewer.${SESSION}`)).status).toBe(401);
    expect((await view(`sylo.view, sylo.bearer.${stranger}, sylo.viewer.${SESSION}`)).status).toBe(401);
    expect((await view(`sylo, sylo.bearer.${token}, sylo.viewer.${SESSION}`)).status).toBe(400);
    expect((await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION.slice(1)}`)).status).toBe(400);
    expect((await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION}, sylo.viewer.${SESSION}`)).status).toBe(400);
    expect((await view(undefined)).status).toBe(400);
    expect((await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION}`, { method: "POST" })).status).toBe(405);
    expect((await view(`sylo.view, sylo.bearer.${token}, sylo.viewer.${SESSION}`, { upgrade: false })).status).toBe(426);
  });
});
