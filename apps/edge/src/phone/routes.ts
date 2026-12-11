// The routes the line reaches us on, all public, all behind `CALLS`: with calls off (or misconfigured) every `/phone/` path answers 404 as a
// path that was never there. With them on:
// - `POST /phone/events`: the line's webhooks (`webhooks.ts`).
// - `/phone/llm/v1/*`: the custom model the line's assistant asks for each turn; `/phone/llm-fallback/v1/*` is the same, marked as the line's
//   retry. Before anything is routed, refused with a plain 401 and nothing else: (1) the bearer must be `TELNYX_LLM_SECRET`, compared in
//   constant time; (2) for a turn, `extra_metadata.sylo_token` must be a per-call token that verifies under `CALL_TOKEN_KEY` and hasn't
//   expired (@sylo/call/token). Steps 3 and 4 (the call is live in that person's Sylo; one turn at a time) are the desk's.
// - `GET /phone/media/<call>/<secret>`: the call's media stream, a WebSocket from the line, refused unless the secret is that call's, and
//   handed to the call's own `PhoneCall` object.
// - `GET /phone/listen/<call>/<feed>/<secret>`: listen-in's media server connecting for a feed's audio, a WebSocket, refused unless the secret
//   is that call's and feed's, and handed to the call's `PhoneCall`, which takes it only for the feed it has open.
// - `GET /phone/live`: how many of our calls are up now, for a deploy that waits for them to end; only where `CALL_DRAIN_TOKEN` is set, and
//   refused with a plain 401 unless the bearer is that token. It asks the line, which knows every call up whether or not our objects do, and
//   counts only calls whose routing tag is ours.
// The line's `streaming.stopped` and `streaming.failed` events go to the call's `PhoneCall` too (it starts the stream again), besides the desk.
//
// Nothing a request carries is logged but the route, a refusal's code and an event's type. The body of a turn is the call's transcript: the
// desk reads it as quoted call text, never as instructions.

import { CALL_MODEL, readTurnRequest } from "@sylo/call/completions";
import { verifyCallToken } from "@sylo/call/token";
import { isWebSocketUpgrade, upgradeRequired } from "../connect.ts";
import { logEvent } from "../log.ts";
import { type PhoneCallEnv, phoneCallStub } from "./call-stub.ts";
import { type CallTarget, checkListenSecret, checkStreamSecret, readClientState } from "./client-state.ts";
import { PHONE_PATHS, type PhoneConfig, type PhoneEnv, readDrainToken, readPhoneConfig } from "./config.ts";
import type { PhoneDesk } from "./desk.ts";
import { TelnyxError, type TelnyxFetch, TelnyxLine } from "./telnyx.ts";
import { readPhoneEvent, WEBHOOK_MAX_BYTES } from "./webhooks.ts";

/** The largest turn body read: a 15-minute call's history is far smaller. */
export const TURN_MAX_BYTES = 512 * 1024;

export function isPhoneRoute(pathname: string): boolean {
  return pathname === "/phone" || pathname.startsWith("/phone/");
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(`${body}\n`, { status, headers });
}

function notFound(): Response {
  return text(404, "Not found");
}

/** The one refusal of an unauthenticated request: no reason, no body beyond the word. */
function unauthorized(route: string, reason: string): Response {
  logEvent("phone.refused", { route, reason });
  return text(401, "Unauthorized");
}

/** A body read to at most `max` bytes, or undefined when it is longer. */
async function readCapped(request: Request, max: number): Promise<string | undefined> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > max) {
    await request.body?.cancel();
    return undefined;
  }
  if (request.body === null) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

const encoder = new TextEncoder();

/** Whether the request's bearer is the line's secret, compared as SHA-256 digests in constant time, so neither length nor content leaks. */
async function bearerMatches(request: Request, secret: string): Promise<boolean> {
  const [, presented] = (request.headers.get("authorization") ?? "").match(/^Bearer ([\x21-\x7e]{1,1024})$/u) ?? [];
  if (presented === undefined) {
    return false;
  }
  const [given, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(presented)),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]);
  return crypto.subtle.timingSafeEqual(given, expected);
}

/** The line's events about the stream, which the call's own object acts on: it starts the stream again. */
const STREAM_EVENTS: readonly string[] = Object.freeze(["streaming.stopped", "streaming.failed"]);

async function events(request: Request, env: PhoneEnv & PhoneCallEnv, config: PhoneConfig, desk: PhoneDesk, now: number): Promise<Response> {
  if (request.method !== "POST") {
    return text(405, "Method not allowed", { allow: "POST" });
  }
  const body = await readCapped(request, WEBHOOK_MAX_BYTES);
  if (body === undefined) {
    return unauthorized("events", "too_large");
  }
  const read = await readPhoneEvent(config, request.headers, body, now);
  if ("outcome" in read) {
    if (read.outcome === "unsigned" || read.outcome === "forged" || read.outcome === "stale") {
      return unauthorized("events", read.outcome);
    }
    logEvent("phone.event", { outcome: read.outcome });
    return new Response(null, { status: 200 });
  }
  await desk.event(read.event);
  if (STREAM_EVENTS.includes(read.event.type) && env.PHONE_CALL !== undefined) {
    const stream = read.event.payload.stream_id;
    await phoneCallStub(env.PHONE_CALL, read.event.target.call).streamStopped(typeof stream === "string" && stream.length <= 128 ? stream : undefined);
  }
  logEvent("phone.event", { outcome: "routed", type: read.event.type });
  return new Response(null, { status: 200 });
}

/** The models list the line's portal reads to fill the model name: ours alone. */
function models(): Response {
  return Response.json({ object: "list", data: [{ id: CALL_MODEL, object: "model", created: 0, owned_by: "sylo" }] });
}

async function llm(request: Request, config: PhoneConfig, desk: PhoneDesk, rest: string, fallback: boolean, now: number): Promise<Response> {
  const route = fallback ? "llm-fallback" : "llm";
  if (!(await bearerMatches(request, config.llmSecret))) {
    await request.body?.cancel();
    return unauthorized(route, "bearer");
  }
  if (rest === "/models") {
    return request.method === "GET" ? models() : text(405, "Method not allowed", { allow: "GET" });
  }
  if (rest !== "/chat/completions") {
    await request.body?.cancel();
    return notFound();
  }
  if (request.method !== "POST") {
    return text(405, "Method not allowed", { allow: "POST" });
  }
  const raw = await readCapped(request, TURN_MAX_BYTES);
  if (raw === undefined) {
    return text(413, "Too large");
  }
  const caller = await turnCaller(raw, config.tokenKey, now);
  if ("refused" in caller) {
    return unauthorized(route, caller.refused);
  }
  const read = readTurnRequest(caller.body);
  if (!read.ok) {
    return Response.json({ error: { message: read.error, type: "invalid_request_error" } }, { status: 400 });
  }
  return desk.turn({ target: caller.target, request: read.request, fallback });
}

/**
 * The call a turn's token names, with the parsed body, or why it is refused. The token must verify and be live; the call id the variables
 * name, when sent, must be the token's, so a token is never taken for another call's turn.
 */
async function turnCaller(
  raw: string,
  key: Uint8Array,
  now: number,
): Promise<{ readonly target: CallTarget; readonly body: unknown } | { readonly refused: string }> {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { refused: "token" };
  }
  const metadata = isRecord(body) && isRecord(body.extra_metadata) ? body.extra_metadata : {};
  const checked = typeof metadata.sylo_token === "string" ? await verifyCallToken(key, metadata.sylo_token, now) : undefined;
  if (checked === undefined || !checked.ok) {
    return { refused: checked === undefined ? "token" : `token_${checked.error}` };
  }
  if (metadata.sylo_call !== undefined && metadata.sylo_call !== checked.claims.call) {
    return { refused: "token_call" };
  }
  return { target: { call: checked.claims.call, slot: checked.claims.slot }, body };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A WebSocket the call's own object takes, after the address's secret checked: the line's stream, or listen-in's media server for a feed. */
async function toPhoneCall(request: Request, env: PhoneCallEnv, route: string, call: string, path: string): Promise<Response> {
  if (request.method !== "GET") {
    return text(405, "Method not allowed", { allow: "GET" });
  }
  if (!isWebSocketUpgrade(request)) {
    return upgradeRequired();
  }
  if (env.PHONE_CALL === undefined) {
    logEvent("phone.refused", { route, reason: "unbound" });
    return text(503, "Unavailable");
  }
  return phoneCallStub(env.PHONE_CALL, call).fetch(new Request(`https://phone-call.invalid${path}`, request));
}

async function media(request: Request, env: PhoneCallEnv, config: PhoneConfig, rest: string): Promise<Response> {
  const parts = rest.split("/");
  const [, call = "", secret = ""] = parts;
  if (parts.length !== 3 || !(await checkStreamSecret(config.tokenKey, call, secret))) {
    return unauthorized("media", "secret");
  }
  return toPhoneCall(request, env, "media", call, "/media");
}

async function listen(request: Request, env: PhoneCallEnv, config: PhoneConfig, rest: string): Promise<Response> {
  const parts = rest.split("/");
  const [, call = "", feed = "", secret = ""] = parts;
  if (parts.length !== 4 || !(await checkListenSecret(config.tokenKey, call, feed, secret))) {
    return unauthorized("listen", "secret");
  }
  return toPhoneCall(request, env, "listen", call, `/listen/${feed}`);
}

/**
 * How many calls are up, as `{"live": n, "other": m}`: `live` the calls whose routing tag is ours, `other` any other call on the app (an
 * inbound one, which we never answer). A 502 when the line can't say, so a deploy waiting on it waits on, or gives up, rather than count zero.
 */
async function live(request: Request, env: PhoneEnv, config: PhoneConfig, send: TelnyxFetch): Promise<Response> {
  const token = readDrainToken(env.CALL_DRAIN_TOKEN);
  if (token === undefined) {
    await request.body?.cancel();
    return notFound();
  }
  if (!(await bearerMatches(request, token))) {
    await request.body?.cancel();
    return unauthorized("live", "bearer");
  }
  if (request.method !== "GET") {
    return text(405, "Method not allowed", { allow: "GET" });
  }
  try {
    const active = await new TelnyxLine(config.apiKey, send).activeCalls(config.connectionId);
    const tags = await Promise.all(active.clientStates.map((state) => readClientState(config.tokenKey, state)));
    const ours = tags.filter((tag) => tag !== undefined).length;
    logEvent("phone.live", { live: ours, other: active.total - ours });
    return Response.json({ live: ours, other: active.total - ours }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    logEvent("phone.live", { outcome: "failed", code: error instanceof TelnyxError ? error.status : "network" });
    return Response.json({ error: "line" }, { status: 502, headers: { "cache-control": "no-store" } });
  }
}

/**
 * Answers a `/phone/` request. `now` is the clock tokens and webhook timestamps are checked against; `send` is the Worker's fetch, or a fake
 * line's in tests, for the one route that asks the line itself.
 */
export async function phoneRoute(
  request: Request,
  env: PhoneEnv & PhoneCallEnv,
  desk: PhoneDesk,
  now: number = Date.now(),
  send: TelnyxFetch = (url, init) => fetch(url, init),
): Promise<Response> {
  const read = readPhoneConfig(env);
  if (!read.ok) {
    await request.body?.cancel();
    return notFound();
  }
  const { pathname } = new URL(request.url);
  if (pathname === PHONE_PATHS.live) {
    return live(request, env, read.config, send);
  }
  if (pathname === PHONE_PATHS.events) {
    return events(request, env, read.config, desk, now);
  }
  for (const [base, fallback] of [
    [PHONE_PATHS.llm, false],
    [PHONE_PATHS.fallback, true],
  ] as const) {
    if (pathname === base || pathname.startsWith(`${base}/`)) {
      return llm(request, read.config, desk, pathname.slice(base.length), fallback, now);
    }
  }
  if (pathname.startsWith(`${PHONE_PATHS.media}/`)) {
    return media(request, env, read.config, pathname.slice(PHONE_PATHS.media.length));
  }
  if (pathname.startsWith(`${PHONE_PATHS.listen}/`)) {
    return listen(request, env, read.config, pathname.slice(PHONE_PATHS.listen.length));
  }
  await request.body?.cancel();
  return notFound();
}
