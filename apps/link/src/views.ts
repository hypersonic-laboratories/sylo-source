// Page views of the public site, counted without knowing anyone: a view is one data point of closed values (a page from a fixed list, the
// referring site's domain, three campaign tags, a screen-width bucket) and a visitor hash that changes every UTC day (day-salt.ts). The
// address and User-Agent that make the hash, and the day's salt, are used here and never kept, sent on or logged. This is the only module
// that writes the dataset.
import type { DaySalt } from "./day-salt.ts";
import { pageOf } from "./paths.ts";

export interface ViewsEnv {
  /** The Analytics Engine dataset of views, bound per environment (wrangler.jsonc). */
  readonly VIEWS?: AnalyticsEngineDataset;
  readonly DAY_SALT?: DurableObjectNamespace<DaySalt>;
}

/** What a view is, every member already closed: a value from a list, a hostname or a short tag. */
export interface View {
  readonly page: string;
  readonly referrer: string;
  readonly source: string;
  readonly medium: string;
  readonly campaign: string;
  readonly screen: string;
}

const BOT = /bot|crawl|spider|headless|preview/i;
const TAG = /^[a-z0-9._-]{1,32}$/;
const HOSTNAME = /^(?=.{1,100}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const SITE = /(?:^|\.)sylo\.im$/;
/** Origins whose pages are counted, besides the Worker's own: the public site's. */
const SITE_ORIGINS: readonly string[] = ["https://sylo.im", "https://www.sylo.im"];

/** True for a visitor who asked not to be counted (Do Not Track, Global Privacy Control) or a client that says it is a robot. */
export function notCounted(headers: Headers): boolean {
  return headers.get("dnt") === "1" || headers.get("sec-gpc") === "1" || BOT.test(headers.get("user-agent") ?? "");
}

/** The request's origin when it is one whose pages are counted. */
export function countedOrigin(request: Request): string | undefined {
  const origin = request.headers.get("origin");
  return origin !== null && [new URL(request.url).origin, ...SITE_ORIGINS].includes(origin) ? origin : undefined;
}

function tag(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    return "";
  }
  const lower = value.toLowerCase();
  return TAG.test(lower) ? lower : "other";
}

function referrerDomain(value: unknown): string {
  if (typeof value !== "string" || value === "") {
    return "";
  }
  const host = (value.includes("/") ? URL.parse(value)?.hostname : value.toLowerCase())?.replace(/^www\./, "") ?? "";
  return HOSTNAME.test(host) && !SITE.test(host) ? host : "";
}

/** The width as the bucket it falls in; a number that isn't a plausible width is "". */
export function screenBucket(width: unknown): string {
  if (typeof width !== "number" || !Number.isFinite(width) || width < 0 || width > 20_000) {
    return "";
  }
  if (width < 600) {
    return "<600";
  }
  if (width < 1024) {
    return "600-1024";
  }
  return width < 1600 ? "1024-1600" : "1600+";
}

/** The view a beacon's body describes, or undefined when it isn't one. Every member is validated here, whatever the sender claims. */
export function readView(body: unknown): View | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return undefined;
  }
  const sent = body as Record<string, unknown>;
  if (typeof sent.p !== "string") {
    return undefined;
  }
  return {
    page: pageOf(sent.p),
    referrer: referrerDomain(sent.r),
    source: tag(sent.s),
    medium: tag(sent.m),
    campaign: tag(sent.c),
    screen: screenBucket(sent.w),
  };
}

/** The visitor: the first 32 hex digits of SHA-256 over the day's salt, the address and the User-Agent. */
export async function visitorHash(salt: string, address: string, userAgent: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}${address}${userAgent}`));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

/** The one shape written: the visitor hash is the dataset's only index. */
export function dataPoint(visitor: string, view: View): AnalyticsEngineDataPoint {
  return { indexes: [visitor], blobs: [view.page, view.referrer, view.source, view.medium, view.campaign, view.screen], doubles: [1] };
}

/** Counts one view, unless the visitor opted out, the client is a robot or the environment has no dataset. Returns whether a point was written. */
export async function recordView(request: Request, env: ViewsEnv, view: View, now: Date): Promise<boolean> {
  const address = request.headers.get("cf-connecting-ip");
  if (env.VIEWS === undefined || env.DAY_SALT === undefined || address === null || notCounted(request.headers)) {
    return false;
  }
  const day = now.toISOString().slice(0, 10);
  const salt = await env.DAY_SALT.get(env.DAY_SALT.idFromName(day)).salt(day);
  env.VIEWS.writeDataPoint(dataPoint(await visitorHash(salt, address, request.headers.get("user-agent") ?? ""), view));
  return true;
}
