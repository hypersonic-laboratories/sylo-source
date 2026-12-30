// A desktop build from before its window had chats, at the edge that answers the window at the chats' routes (docs/specs/chats/v1.md, rules 37 and 54, from 1.4;
// multiplayer phase 3, PR 14i). Such a build asks nothing of the chats' routes: its window speaks to the edge through its connection to its Sylo, a home's
// tunnel, a view and the health check, as it did. Those are answered from the window's two origins exactly as from no origin at all, with nothing of the
// chats' answers to the window (its CORS headers, `sylo.chat`): those are the chats' routes' alone, which the last test shows live. The test fails if the
// chats' window code (./window.ts `pageOrigin`, `toWindow`, `socketAnswer`) answered any other route.
import { env } from "cloudflare:workers";
import { CHAT_PASS_OFFER, CHAT_SUBPROTOCOL, WINDOW_ORIGINS } from "@sylo/protocol/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOME_PATH_PREFIX, VIEW_ROUTE } from "../connect.ts";
import worker, { type EdgeEnv } from "../main.ts";
import { b64u, random } from "./test-chat.ts";

const staging = { ...(env as unknown as EdgeEnv), SYLO_ENV: "staging" } as EdgeEnv;
const ACCOUNT = b64u(random(32));

beforeEach(() => {
  // the refusals log a line each, which says nothing here
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** What a desktop build from before chats sends the edge from its window, with the window's `Origin` where one is given. */
function asked(origin: string | undefined): readonly { readonly name: string; readonly request: Request }[] {
  const from = origin === undefined ? {} : { origin };
  const upgrade = { ...from, upgrade: "websocket" };
  const at = (path: string, init: RequestInit = {}) => new Request(`https://edge.example.com${path}`, init);
  return [
    // its connection to its Sylo, its edge token offered as the window's web view offers it, with no header
    { name: "its connection", request: at("/connect", { headers: { ...upgrade, "sec-websocket-protocol": `sylo.v1, sylo.bearer.${b64u(random(48))}` } }) },
    // a home's tunnel, which refuses a cookie as before, and a view of the person's Sylo
    { name: "a home's tunnel", request: at(`${HOME_PATH_PREFIX}${ACCOUNT}`, { headers: { ...upgrade, cookie: "__cf_bm=x" } }) },
    { name: "a view", request: at(VIEW_ROUTE, { headers: upgrade }) },
    { name: "the health check", request: at("/health", { headers: from }) },
    // a preflight of a route of none of the chats', and an offer of `sylo.chat` there, which counts for nothing
    { name: "a preflight", request: at("/connect", { method: "OPTIONS", headers: { ...from, "access-control-request-method": "GET" } }) },
    {
      name: "an offer elsewhere",
      request: at(VIEW_ROUTE, { headers: { ...upgrade, "sec-websocket-protocol": `${CHAT_SUBPROTOCOL}, ${CHAT_PASS_OFFER}${b64u(random(32))}` } }),
    },
  ];
}

/** An answer as the window's page could tell it from another: its status, its body, and the headers a page reads. */
async function seen(response: Response): Promise<{ readonly status: number; readonly body: string; readonly headers: Record<string, string> }> {
  response.webSocket?.accept();
  response.webSocket?.close(1000);
  const headers = Object.fromEntries([...response.headers].filter(([name]) => name !== "date"));
  return { status: response.status, body: response.status === 101 ? "" : await response.text(), headers };
}

describe("a desktop build from before chats, at the edge that answers the window at the chats' routes", () => {
  it.each(WINDOW_ORIGINS)("is answered from %s as from no origin, everywhere it asks", async (origin) => {
    const plain = asked(undefined);
    const window = asked(origin);
    for (const [at, { name, request }] of window.entries()) {
      const answer = await seen(await worker.fetch(request, staging));
      const before = await seen(await worker.fetch(plain[at]?.request ?? request, staging));
      expect([name, answer], name).toEqual([name, before]);
      // nothing of the chats' answers to the window: no CORS header, no `Vary: Origin` and no `sylo.chat`
      expect(
        Object.keys(answer.headers).filter((header) => header.startsWith("access-control-") || header === "vary"),
        name,
      ).toEqual([]);
      expect(answer.headers["sec-websocket-protocol"], name).toBeUndefined();
    }
  });

  it("asks the chats' routes nothing, where the window's origin is answered as the chats' own (the control: their code is live)", async () => {
    const [origin = ""] = WINDOW_ORIGINS;
    const preflight = await worker.fetch(
      new Request(`https://edge.example.com/chats/${ACCOUNT}/pass`, { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } }),
      staging,
    );
    expect([preflight.status, preflight.headers.get("access-control-allow-origin")]).toEqual([204, origin]);
  });
});
