// "Link your Sylo": `GET /slack/link/start` and `GET /slack/link/callback`, the browser half of the link (spec 2.6; the device's half is the backend's
// link routes, rule 219).
// - The app opens the start with the single-use state its signed-in device was given and shows the device's one-time code; the start page asks for
//   that code (five wrong tries burn the state), and only then remembers the state and a fresh nonce in a cookie bound to this browser and sends
//   the browser to Sign in with Slack.
// - The callback needs that cookie, the query's state to match it, and Slack's code. The code is exchanged server-side, the ID token verified
//   (identity.ts), and the workspace and person it names are stored as the Slack half under the state's hash: once, for a live state. That is all this
//   route does: it writes no link and resolves no account. The device confirms, and only then does the backend write the row.
// Nothing here logs an id, a state, a code or a name; a refusal logs its reason alone.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { logEvent } from "../log.ts";
import type { InstallConfig, SlackConfig } from "./config.ts";
import { verifyIdToken } from "./identity.ts";
import { exchangeIdentity, type SlackFetch } from "./installs.ts";
import type { LinkStore } from "./links.ts";
import { cookieValue, FRAMING, hashOf, page, STATE_SECONDS } from "./oauth.ts";

export const LINK_COOKIE = "__Host-slack_link";
const STATE_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
const NONCE_SHAPE = /^[A-Za-z0-9_-]{22}$/u;
const CODE_SHAPE = /^[A-Za-z0-9._-]{1,256}$/u;

export interface LinkRuntime {
  readonly slack: SlackConfig;
  readonly install: Pick<InstallConfig, "clientId" | "clientSecret">;
  readonly links: Pick<LinkStore, "putHalf" | "verify" | "label">;
  readonly send?: SlackFetch;
  readonly now: number;
}

const clearCookie = `${LINK_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;

function refusal(reason: string, line = "Your Slack account was not linked. Start again from Sylo."): Response {
  logEvent("slack.refused", { route: "link", reason });
  return page(400, "Not linked", line, { "set-cookie": clearCookie });
}

const redirectUri = (request: Request): string => new URL("/slack/link/callback", request.url).toString();

const CODE_SHAPE_DIGITS = /^[0-9]{8}$/u;
const FORM_MAX_BYTES = 512;
export const CSRF_COOKIE = "__Host-slack_link_csrf";
const GONE_LINE = "This link was already used, has expired or took too many wrong codes. Start again from Sylo.";

/** The page that asks for the code the Sylo app shows. The state is in the URL and a hidden field; the code is only ever typed here and posted, never in a URL. */
function codeForm(state: string, label: string, status: number, line: string): Response {
  const esc = (text: string) => text.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
  const csrf = encodeBase64url(crypto.getRandomValues(new Uint8Array(24)));
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link your Sylo</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">Link your Sylo</h1><p>${line}</p><p>You are linking this Sylo account: <strong>${esc(label)}</strong>. If you do not recognise it, close this page.</p><form method="post" action="/slack/link/start"><input type="hidden" name="state" value="${state}"><input type="hidden" name="csrf" value="${csrf}"><p><input name="code" inputmode="numeric" autocomplete="off" pattern="[0-9]{8}" maxlength="8" required autofocus style="font:inherit;padding:.5rem;width:10rem"></p><p><button style="font:inherit;padding:.5rem 1rem">Continue to Slack</button></p></form>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      ...FRAMING,
      // A fresh token per rendered form, in a cookie only this site's own pages send back and echoed in the form: a page of another site cannot post one.
      "set-cookie": `${CSRF_COOKIE}=${csrf}; Max-Age=${STATE_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Strict`,
    },
  });
}

/** Constant-time equality of two short strings. */
function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** Whether a POST came from this site's own form: the browser's own fetch metadata and origin, when sent, must say same-origin, and the token must match. */
function sameSiteForm(request: Request, csrf: string): boolean {
  const site = request.headers.get("sec-fetch-site");
  const origin = request.headers.get("origin");
  if ((site !== null && site !== "same-origin") || (origin !== null && origin !== new URL(request.url).origin)) {
    return false;
  }
  const cookie = cookieValue(request, CSRF_COOKIE) ?? "";
  return cookie !== "" && sameText(cookie, csrf);
}

function toSlack(request: Request, state: string, runtime: Pick<LinkRuntime, "install">): Response {
  const nonce = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
  const authorize = new URL("https://slack.com/openid/connect/authorize");
  authorize.search = new URLSearchParams({
    response_type: "code",
    scope: "openid profile",
    client_id: runtime.install.clientId,
    redirect_uri: redirectUri(request),
    state,
    nonce,
  }).toString();
  logEvent("slack.event", { outcome: "link_started" });
  return new Response(null, {
    status: 303,
    headers: {
      location: authorize.toString(),
      "cache-control": "no-store",
      // The cookie exists only once the code was right in this browser: the callback needs it.
      "set-cookie": `${LINK_COOKIE}=${state}.${nonce}; Max-Age=${STATE_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`,
    },
  });
}

/** The code form for a state, or the refusal when the state is gone: the label comes from the backend's row for the state, never from the request. */
async function formFor(state: string, links: Pick<LinkStore, "label">, status: number, line: string): Promise<Response> {
  const label = await links.label(await hashOf(state));
  return label === undefined ? refusal("code_gone", GONE_LINE) : codeForm(state, label, status, line);
}

/** The state and code a start page's form posted, read from a body of at most a few hundred bytes. */
async function readForm(request: Request): Promise<{ state: string; code: string; csrf: string } | undefined> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (!Number.isFinite(declared) || declared > FORM_MAX_BYTES) {
    await request.body?.cancel();
    return undefined;
  }
  const form = new URLSearchParams((await request.text()).slice(0, FORM_MAX_BYTES));
  return { state: form.get("state") ?? "", code: form.get("code") ?? "", csrf: form.get("csrf") ?? "" };
}

/**
 * `GET /slack/link/start?state=...` asks for the one-time code the signed-in device shows, naming the account it would join; `POST` checks the code and
 * only then sends the browser to Sign in with Slack. A link forwarded to someone else gets them the form and nothing more: without the code, no Slack
 * identity can reach the state.
 */
export async function slackLinkStart(request: Request, runtime: Pick<LinkRuntime, "install" | "links">): Promise<Response> {
  if (request.method === "GET") {
    const state = new URL(request.url).searchParams.get("state") ?? "";
    return STATE_SHAPE.test(state) ? formFor(state, runtime.links, 200, "Type the code Sylo shows on your device.") : refusal("state");
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET, POST" } });
  }
  const posted = await readForm(request);
  if (posted === undefined) {
    return refusal("too_large");
  }
  const { state, code, csrf } = posted;
  if (!STATE_SHAPE.test(state)) {
    return refusal("state");
  }
  // Before the state's code is looked at, so a forged post burns nothing.
  if (!sameSiteForm(request, csrf)) {
    return refusal("csrf", "That did not come from the Sylo page. Start again from Sylo.");
  }
  if (!CODE_SHAPE_DIGITS.test(code)) {
    return formFor(state, runtime.links, 400, "That is not a code. Type the 8 digits Sylo shows.");
  }
  const verdict = await runtime.links.verify(await hashOf(state), code);
  if (verdict === "ok") {
    return toSlack(request, state, runtime);
  }
  if (verdict === "gone") {
    return refusal("code_gone", GONE_LINE);
  }
  logEvent("slack.refused", { route: "link", reason: "code" });
  return formFor(state, runtime.links, 400, "That code is not right. Check Sylo and try again.");
}

/** `GET /slack/link/callback`. */
export async function slackLinkCallback(request: Request, runtime: LinkRuntime): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET" } });
  }
  const query = new URL(request.url).searchParams;
  const state = query.get("state") ?? "";
  const [cookieState = "", nonce = ""] = (cookieValue(request, LINK_COOKIE) ?? "").split(".");
  // The state must be the one this browser started with.
  if (!STATE_SHAPE.test(state) || state !== cookieState || !NONCE_SHAPE.test(nonce)) {
    return refusal("state");
  }
  const code = query.get("code") ?? "";
  if (query.has("error") || !CODE_SHAPE.test(code)) {
    return refusal("denied", "Your Slack account was not linked.");
  }
  const answer = await exchangeIdentity(runtime.install, code, redirectUri(request), runtime.send);
  if (!answer.ok) {
    return refusal("exchange");
  }
  const identity = await verifyIdToken(answer.id_token, {
    clientId: runtime.install.clientId,
    nonce,
    now: runtime.now,
    ...(runtime.send === undefined ? {} : { send: runtime.send }),
  });
  if (typeof identity === "string") {
    return refusal(identity);
  }
  // The workspace and the person are the ID token's own claims; a `team` or `user` in this request's query is never read.
  const stored = await runtime.links.putHalf(await hashOf(state), {
    teamId: identity.teamId,
    slackUser: identity.slackUser,
    slackName: identity.name,
    teamName: identity.teamName,
  });
  if (!stored) {
    return refusal("state_spent", "This link was already used or has expired. Start again from Sylo.");
  }
  logEvent("slack.event", { outcome: "link_half" });
  return page(
    200,
    "Now confirm in Sylo",
    "Go back to Sylo and confirm the link. If you did not start this in Sylo, close this page: nothing is linked until it is confirmed there.",
    {
      "set-cookie": clearCookie,
    },
  );
}
