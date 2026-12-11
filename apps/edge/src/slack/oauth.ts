// "Add to Slack": `GET /slack/install` and `GET /slack/oauth/callback`, and what an uninstall removes.
// - The install sets a single-use `state` (10 minutes), kept by its hash in the store and bound to the browser by a cookie, and redirects to Slack.
// - The callback needs the cookie, the query's state to match it, and the store to hand the state out once. Then the `code` is exchanged server-side;
//   the workspace is the `team.id` in Slack's answer and never a `team` in the query; an enterprise install and another app's `app_id` are refused.
//   The token is sealed under that team id and stored, replacing that workspace's row alone.
// Nothing here logs a token, a code, a state or a workspace's name.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { logEvent } from "../log.ts";
import type { InstallConfig, SlackConfig } from "./config.ts";
import { exchangeCode, type InstallStore, type SlackFetch, sealToken } from "./installs.ts";
import manifest from "./manifest.json" with { type: "json" };

export const STATE_COOKIE = "__Host-slack_install";
export const STATE_SECONDS = 600;
const STATE_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
const CODE_SHAPE = /^[A-Za-z0-9._-]{1,256}$/u;
const TEAM = /^T[A-Z0-9]{2,20}$/u;
const BOT_USER = /^[UW][A-Z0-9]{2,20}$/u;
const encoder = new TextEncoder();

export interface InstallRuntime {
  readonly slack: SlackConfig;
  readonly install: InstallConfig;
  readonly store: InstallStore;
  /** What an uninstall also removes: slice 3 adds the workspace's links here. */
  readonly onRemoved?: (teamId: string) => Promise<void>;
  readonly send?: SlackFetch;
  readonly now: number;
}

export async function hashOf(state: string): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(state))));
}

/** No page of the install or link flow may be framed: a code or a click inside someone else's page is clickjacking. */
export const FRAMING = Object.freeze({ "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" });

export function page(status: number, title: string, line: string, headers: Record<string, string> = {}): Response {
  const esc = (text: string) => text.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1 style="font-size:1.25rem">${esc(title)}</h1><p>${esc(line)}</p>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", ...FRAMING, ...headers },
  });
}

const clearCookie = `${STATE_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`;

function refusal(reason: string, line = "Sylo could not be added to Slack. Start again from Sylo."): Response {
  logEvent("slack.refused", { route: "oauth", reason });
  return page(400, "Not added", line, { "set-cookie": clearCookie });
}

export function cookieValue(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return rest.join("=");
    }
  }
  return undefined;
}

/** `GET /slack/install`. */
export async function slackInstall(request: Request, runtime: InstallRuntime): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET" } });
  }
  const state = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
  await runtime.store.issueState(await hashOf(state), runtime.now + STATE_SECONDS * 1000);
  const authorize = new URL("https://slack.com/oauth/v2/authorize");
  authorize.search = new URLSearchParams({
    client_id: runtime.install.clientId,
    scope: manifest.oauth_config.scopes.bot.join(","),
    redirect_uri: new URL("/slack/oauth/callback", request.url).toString(),
    state,
  }).toString();
  logEvent("slack.event", { outcome: "install_started" });
  return new Response(null, {
    status: 302,
    headers: {
      location: authorize.toString(),
      "cache-control": "no-store",
      "set-cookie": `${STATE_COOKIE}=${state}; Max-Age=${STATE_SECONDS}; Path=/; Secure; HttpOnly; SameSite=Lax`,
    },
  });
}

interface Verified {
  readonly teamId: string;
  readonly teamName: string;
  readonly botUserId: string;
  readonly token: string;
  readonly scopes: readonly string[];
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** What Slack's `oauth.v2.access` answer must hold for this app, or the reason it is refused. The workspace is the answer's `team.id`. */
function verified(answer: Readonly<Record<string, unknown>>, appId: string): Verified | string {
  const team = obj(answer.team);
  const { access_token: token, bot_user_id: botUserId } = answer;
  if (answer.is_enterprise_install === true || (answer.enterprise !== null && answer.enterprise !== undefined)) {
    return "enterprise";
  }
  if (answer.app_id !== appId) {
    return "wrong_app";
  }
  if (
    typeof team?.id !== "string" ||
    !TEAM.test(team.id) ||
    typeof token !== "string" ||
    !token.startsWith("xoxb-") ||
    typeof botUserId !== "string" ||
    !BOT_USER.test(botUserId)
  ) {
    return "malformed";
  }
  const scopes = typeof answer.scope === "string" ? answer.scope.split(",").filter((one) => one !== "") : [];
  return { teamId: team.id, teamName: typeof team.name === "string" ? team.name.slice(0, 200) : "", botUserId, token, scopes };
}

/** `GET /slack/oauth/callback`. */
export async function slackOauthCallback(request: Request, runtime: InstallRuntime): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "GET" } });
  }
  const query = new URL(request.url).searchParams;
  const state = query.get("state") ?? "";
  const cookie = cookieValue(request, STATE_COOKIE) ?? "";
  // The state must be the one this browser was given, still unspent: the cookie proves the browser, the store proves single use.
  if (!STATE_SHAPE.test(state) || state !== cookie || !(await runtime.store.takeState(await hashOf(state), runtime.now))) {
    return refusal("state");
  }
  const code = query.get("code") ?? "";
  if (query.has("error") || !CODE_SHAPE.test(code)) {
    return refusal("denied", "Sylo was not added to Slack.");
  }
  const answer = await exchangeCode(runtime.install, code, new URL("/slack/oauth/callback", request.url).toString(), runtime.send);
  if (!answer.ok) {
    return refusal("exchange");
  }
  // Any `team` in this request's query is ignored: the workspace is the one Slack's own answer names.
  const read = verified(answer, runtime.slack.appId);
  if (typeof read === "string") {
    return refusal(read);
  }
  await runtime.store.put({
    teamId: read.teamId,
    teamName: read.teamName,
    appId: runtime.slack.appId,
    botUserId: read.botUserId,
    botTokenCt: await sealToken(runtime.install.tokenKey, read.teamId, read.token),
    scopes: read.scopes,
    installedAt: runtime.now,
  });
  logEvent("slack.event", { outcome: "installed" });
  return page(200, `Sylo is in ${read.teamName || "your workspace"}`, "Link your account in Sylo: Settings, Connections, Slack.", {
    "set-cookie": clearCookie,
  });
}

/** What `app_uninstalled` and `tokens_revoked` do: the workspace's install goes, and with it whatever `onRemoved` removes (its links, from slice 3). */
export async function removeInstall(runtime: Pick<InstallRuntime, "store" | "onRemoved">, teamId: string, eventTime: number): Promise<void> {
  // A replayed removal that Slack made before the current install was made cannot delete a fresh reinstall.
  const current = await runtime.store.get(teamId);
  if (current !== undefined && current.installedAt > eventTime) {
    logEvent("slack.event", { outcome: "uninstall_stale" });
    return;
  }
  await runtime.store.remove(teamId);
  await runtime.onRemoved?.(teamId);
  logEvent("slack.event", { outcome: "uninstalled" });
}
