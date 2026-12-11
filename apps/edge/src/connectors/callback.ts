// The edge's callback (connectors spec, rules 17, 18 and 73): `GET /oauth/callback`, where a provider, or Composio, sends the browser back. It
// takes no credentials: only a nonce the person's Sylo recorded and hasn't used does anything, once. It reaches that Sylo by the route part of
// `state` and redirects only to the environment's own return addresses. Its logs hold the status alone, never the state, the code, an error's
// text or an account.
import { parseForm } from "@sylo/connectors/form";
import { RETURN_SCHEME } from "@sylo/protocol/client/frames";
import { logEvent } from "../log.ts";
import { syloFromString } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import type { CallbackQuery } from "./connectors.ts";
import { ConnectSettings, returnLocation } from "./settings.ts";

export const CALLBACK_PATH = "/oauth/callback";

// `<route>.<nonce>`, and `.<scheme>` after them where the flow named one: the person's Sylo's id in base64url's alphabet, 32 random bytes in
// base64url, and the asking build's URL scheme (rule 14).
const ROUTE = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

const UNUSABLE = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sylo</title>
<p style="font: 17px/1.5 system-ui, sans-serif; margin: 2rem">This link can’t be used. Go back to the app and try connecting the account again.</p>
`;

/** Handles the callback: 303 to the flow's return address once your Sylo matched its nonce, 400 with a page saying the link can't be used otherwise. */
export async function oauthCallback(request: Request, env: SyloEnv): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET" } });
  }
  const pairs = parseForm(new URL(request.url).search.slice(1));
  const once = (name: string): string | undefined => {
    const values = pairs.filter(([key]) => key === name);
    return values.length === 1 ? values[0]?.[1] : undefined;
  };
  const [route = "", nonce = "", scheme, ...rest] = (once("state") ?? "").split(".");
  const shaped = ROUTE.test(route) && NONCE.test(nonce) && rest.length === 0 && (scheme === undefined || RETURN_SCHEME.test(scheme));
  const found = shaped ? syloFromString(env, route) : undefined;
  if (found === undefined) {
    return unusable();
  }
  const taken = { code: once("code"), error: once("error"), status: once("status"), account: once("connected_account_id"), iss: once("iss") };
  const query: CallbackQuery = { nonce, ...Object.fromEntries(Object.entries(taken).filter(([, value]) => value !== undefined)) };
  const answer = await found.namespace
    .get(found.id)
    .oauthCallback(query)
    .catch(() => ({ ok: false }) as const);
  // The scheme is the state's, which a browser could have changed on the way: it picks among this deployment's own return addresses, no more.
  const address = answer.ok ? new ConnectSettings(env).returnAddress(answer.returnKind, scheme) : undefined;
  if (!answer.ok || address === undefined) {
    return unusable();
  }
  logEvent("oauth.callback", { status: 303 });
  return new Response(null, { status: 303, headers: { location: returnLocation(address, answer.connectId), ...PRIVATE } });
}

const PRIVATE = Object.freeze({ "cache-control": "no-store", "referrer-policy": "no-referrer" });

function unusable(): Response {
  logEvent("oauth.callback", { status: 400 });
  return new Response(UNUSABLE, { status: 400, headers: { "content-type": "text/html; charset=utf-8", ...PRIVATE } });
}
