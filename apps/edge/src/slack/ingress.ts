// `POST /slack/events`: the app's events, from Slack. Checked before anything reads them, in this order, and refused with a plain 401 otherwise:
// 1. The signature: `v0=` and the hex HMAC-SHA256, under the app's signing secret, of `v0:<timestamp>:<raw body>`, compared in constant time.
// 2. The timestamp, within five minutes of our clock either way, so a captured request can't be replayed later.
// Only then is the body read: `url_verification` is answered with its challenge, an event for another app is refused, and an event the app takes is
// acknowledged at once (Slack waits 3 seconds) and handled in `waitUntil`. Slack retries a slow or failed delivery; the desk dedupes by `event_id`.
// Nothing of an event is logged but its kind and the outcome code: its text is a person's words.

import { logEvent } from "../log.ts";
import { readInstallConfig, readSlackConfig, type SlackConfig, type SlackEnv } from "./config.ts";
import { readSlackEvent, type SlackInbound } from "./events.ts";
import type { InstallStore, SlackFetch } from "./installs.ts";
import { type LinkRuntime, slackLinkCallback, slackLinkStart } from "./link.ts";
import type { LinkStore } from "./links.ts";
import { type InstallRuntime, removeInstall, slackInstall, slackOauthCallback } from "./oauth.ts";

/** How far a request's timestamp may be from our clock, seconds: Slack's own libraries' replay window. */
export const SLACK_WINDOW_SECONDS = 300;
/** The largest event body read: Slack's events are a few kilobytes. */
export const SLACK_EVENT_MAX_BYTES = 256 * 1024;

export const SIGNATURE_HEADER = "x-slack-signature";
export const TIMESTAMP_HEADER = "x-slack-request-timestamp";

export type SignatureVerdict = "ok" | "unsigned" | "stale" | "forged";

const encoder = new TextEncoder();

function hex(text: string): Uint8Array | undefined {
  if (!/^(?:[0-9a-f]{2})+$/u.test(text)) {
    return undefined;
  }
  return Uint8Array.from(text.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
}

/**
 * Checks a request's signature and timestamp against its raw body, as received: never a re-serialized one. The timestamp is checked after the
 * signature, so a forger learns nothing from which of the two failed.
 */
export async function verifySlack(signingSecret: string, headers: Headers, body: string, now: number): Promise<SignatureVerdict> {
  const timestamp = headers.get(TIMESTAMP_HEADER) ?? "";
  const [, given] = (headers.get(SIGNATURE_HEADER) ?? "").match(/^v0=([0-9a-f]{64})$/u) ?? [];
  const signature = given === undefined ? undefined : hex(given);
  if (!/^[1-9]\d{0,11}$/u.test(timestamp) || signature === undefined) {
    return "unsigned";
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(signingSecret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  // `verify` compares in constant time.
  if (!(await crypto.subtle.verify("HMAC", key, signature, encoder.encode(`v0:${timestamp}:${body}`)))) {
    return "forged";
  }
  return Math.abs(now / 1000 - Number(timestamp)) > SLACK_WINDOW_SECONDS ? "stale" : "ok";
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

/** What the door does with an event it has accepted; the principal and the desk are behind it. */
export type SlackHandler = (inbound: SlackInbound) => Promise<void>;

export interface SlackIngress {
  readonly config: SlackConfig;
  readonly handle: SlackHandler;
  readonly waitUntil: (work: Promise<unknown>) => void;
  readonly now: number;
  /** Where installs are kept, with what an uninstall also removes: when set, an uninstalled or revoked workspace's install is deleted before anything else. */
  readonly installs?: Pick<InstallRuntime, "store" | "onRemoved">;
}

/** The store the install flow keeps its installs in, and the hooks around it. Without one, the install routes are not there. */
export interface SlackInstalls {
  readonly store: InstallStore;
  readonly onRemoved?: (teamId: string) => Promise<void>;
  readonly send?: SlackFetch;
  /** Where links are kept: with one, the link routes are there too. */
  readonly links?: Pick<LinkStore, "putHalf" | "verify" | "label">;
}

function refused(reason: string): Response {
  logEvent("slack.refused", { route: "events", reason });
  return new Response("Unauthorized\n", { status: 401 });
}

export async function slackEvents(request: Request, ingress: SlackIngress): Promise<Response> {
  if (request.method !== "POST") {
    await request.body?.cancel();
    return new Response("Method not allowed\n", { status: 405, headers: { allow: "POST" } });
  }
  const body = await readCapped(request, SLACK_EVENT_MAX_BYTES);
  if (body === undefined) {
    return refused("too_large");
  }
  const verdict = await verifySlack(ingress.config.signingSecret, request.headers, body, ingress.now);
  if (verdict !== "ok") {
    return refused(verdict);
  }
  const read = readSlackEvent(body, ingress.config.appId);
  if (read.outcome === "challenge") {
    return new Response(read.challenge, { status: 200, headers: { "content-type": "text/plain" } });
  }
  if (read.outcome === "wrong_app") {
    return refused("wrong_app");
  }
  if (read.outcome !== "event") {
    logEvent("slack.event", { outcome: read.outcome });
    return new Response(null, { status: 200 });
  }
  logEvent("slack.event", { outcome: "taken", kind: read.inbound.kind });
  const { inbound } = read;
  const work =
    ingress.installs !== undefined && (inbound.kind === "uninstalled" || inbound.kind === "revoked")
      ? removeInstall(ingress.installs, inbound.teamId, inbound.eventTime)
      : ingress.handle(inbound);
  ingress.waitUntil(
    work.catch(() => {
      logEvent("slack.event", { outcome: "failed", kind: read.inbound.kind });
    }),
  );
  return new Response(null, { status: 200 });
}

/** The gateway's routes, or 404 while its secrets are not set. */
export async function slackRoute(
  request: Request,
  env: SlackEnv,
  handle: SlackHandler,
  waitUntil: (work: Promise<unknown>) => void,
  now: number = Date.now(),
  installs?: SlackInstalls,
): Promise<Response> {
  const config = readSlackConfig(env);
  const { pathname } = new URL(request.url);
  if (config !== undefined && pathname === "/slack/events") {
    return slackEvents(request, { config, handle, waitUntil, now, ...(installs === undefined ? {} : { installs }) });
  }
  const install = installs === undefined ? undefined : readInstallConfig(env);
  if (config !== undefined && installs !== undefined && install !== undefined) {
    const found = await installRoute(request, pathname, { slack: config, install, now, ...installs });
    if (found !== undefined) {
      return found;
    }
    const linked = linkRoute(request, pathname, installs.links, {
      slack: config,
      install,
      now,
      ...(installs.send === undefined ? {} : { send: installs.send }),
    });
    if (linked !== undefined) {
      return linked;
    }
  }
  await request.body?.cancel();
  return new Response("Not found\n", { status: 404 });
}

function installRoute(request: Request, pathname: string, runtime: InstallRuntime): Promise<Response> | undefined {
  if (pathname === "/slack/install") {
    return slackInstall(request, runtime);
  }
  return pathname === "/slack/oauth/callback" ? slackOauthCallback(request, runtime) : undefined;
}

function linkRoute(
  request: Request,
  pathname: string,
  links: Pick<LinkStore, "putHalf" | "verify" | "label"> | undefined,
  base: Omit<LinkRuntime, "links">,
): Response | Promise<Response> | undefined {
  if (links === undefined) {
    return undefined;
  }
  if (pathname === "/slack/link/start") {
    return slackLinkStart(request, { ...base, links });
  }
  return pathname === "/slack/link/callback" ? slackLinkCallback(request, { ...base, links }) : undefined;
}

export function isSlackRoute(pathname: string): boolean {
  return pathname === "/slack" || pathname.startsWith("/slack/");
}
