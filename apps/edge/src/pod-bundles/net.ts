// `net.fetch` for a pod app (spec 2.4): a request from the cloud, through the guarded fetch (public addresses only, checked at every redirect), to the origins the app's
// manifest lists and the person allowed. GET only in this version. The origin is checked at every hop, so a redirect to another origin is refused as the first request to it would be.
// A request may carry the app's keys as markers (`netSend`, spec A.2.5): the value is put in only here, only for an origin the key lists, and every place it could come back in the
// answer is blanked before the app sees it. Kept apart so that is the one place a key's value is handled.
import { FetchError, type GuardedFetch } from "@sylo/cli/guarded-fetch";
import { MIN_SECRET_FIND } from "../hub-apps/ai.ts";
import { pathValue, withPath } from "./secrets.ts";
import { PodLocked, PodUnreadable } from "./store.ts";

/** The most bytes of a body an app is handed, and the calls an app may make in a minute and a day. */
export const NET_MAX_BYTES = 1024 * 1024;
export const NET_CALLS_A_MINUTE = 60;
export const NET_CALLS_A_DAY = 2000;
/** The most characters of a body an app is handed: what a frame holds with its envelope. A JSON answer longer than this is refused, as a cut one would not parse. */
export const NET_TEXT_MAX = 256 * 1024 - 4096;

export interface NetResult {
  readonly status: number;
  readonly type: string;
  readonly body: unknown;
  readonly truncated?: true;
}

/**
 * Why a request did not go, as the app is told: `not_allowed` for an origin it did not list or a key it did not declare (`denied` inside), `no_key` for a declared key the
 * person has not typed in yet (the name stays with the app, never a value), `unavailable` for the network, `fetch_too_large` for a JSON answer over `NET_TEXT_MAX`.
 */
export class NetRefusal extends Error {
  readonly code: "not_allowed" | "invalid" | "unavailable" | "denied" | "no_key" | "fetch_too_large";
  constructor(code: NetRefusal["code"], options?: ErrorOptions) {
    super(`net refused: ${code}`, options);
    this.name = "NetRefusal";
    this.code = code;
  }
}

/** The origin of an https address with no user or password, or undefined. */
export function originOf(address: string): string | undefined {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The words a failed fetch is told as. */
function refusalOf(error: FetchError): NetRefusal {
  if (error.code === "host_not_allowed") {
    return new NetRefusal("not_allowed");
  }
  return new NetRefusal(error.code === "invalid_url" ? "invalid" : "unavailable");
}

/**
 * The body of a result as the app is handed it: parsed when it is JSON, else text, cut to what a frame holds. A JSON answer too long to hand whole is refused `fetch_too_large`,
 * which names the limit: cut, it would reach the app as a string that is not the JSON it asked for.
 */
function answerBody(result: Awaited<ReturnType<GuardedFetch>>, status: number, type: string): NetResult {
  // biome-ignore lint/style/useNamingConvention: the platform's option name
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(result.body);
  const cut = text.length > NET_TEXT_MAX;
  const json = /json/iu.test(type);
  if ((cut || result.truncated) && json) {
    throw new NetRefusal("fetch_too_large");
  }
  const body = cut ? text.slice(0, NET_TEXT_MAX) : text;
  if (json) {
    try {
      return { status, type, body: JSON.parse(body) as unknown };
    } catch {
      // not JSON after all: the text stands
    }
  }
  return { status, type, body, ...(cut || result.truncated ? { truncated: true as const } : {}) };
}

// ---- a request that carries keys ----

/** What `net.ts` needs of the keys: the declared ones, and the store that opens and (for `keep`) writes them. */
export interface KeyRing {
  readonly declared: readonly {
    readonly name: string;
    readonly origins: readonly string[];
    readonly body?: boolean | undefined;
    readonly json?: boolean | undefined;
  }[];
  /** The value, or undefined when not set; throws `PodLocked` without keys. */
  readonly value: (name: string) => string | undefined;
  /** Keeps a whole value; false when it could not be kept. */
  readonly write: (name: string, value: string) => boolean;
}

interface Marker {
  // biome-ignore lint/style/useNamingConvention: the marker's wire name, as the app's `secret()` writes it
  readonly $secret: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly pick?: string;
}

interface Keep {
  readonly target: string;
  readonly path: string | undefined;
  readonly from: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const shortText = (member: unknown, max: number): boolean => member === undefined || (typeof member === "string" && member.length <= max);

function markerOf(value: unknown): Marker | undefined {
  if (!isRecord(value) || typeof value.$secret !== "string") {
    return undefined;
  }
  const extras = Object.keys(value).filter((key) => !["$secret", "prefix", "suffix", "pick"].includes(key));
  if (extras.length > 0 || !shortText(value.prefix, 64) || !shortText(value.suffix, 64) || !shortText(value.pick, 120)) {
    throw new NetRefusal("invalid");
  }
  return value as unknown as Marker;
}

const BODY_MAX = 64 * 1024;
const HEADERS_MAX = 8;
const HEADER_VALUE_MAX = 1024;
const KEEP_MAX = 4;
const HEADER_NAME = /^[a-z][a-z0-9-]{0,39}$/u;
// What the platform or the guard sets itself, or that would let a request pass as another or reach the Worker's own account.
const FORBIDDEN_HEADER =
  /^(?:host|content-length|connection|upgrade|transfer-encoding|te|trailer|expect|user-agent|cookie|set-cookie|via|forwarded|origin|referer|proxy-.*|x-forwarded-.*|cf-.*|sec-.*)$/u;
const PATH_PART = /^[A-Za-z0-9_-]{1,40}$/u;

const goodPath = (path: string): boolean => path.split(".").every((part) => PATH_PART.test(part));

/** The headers the app wrote, each a plain text or a key marker; a header that could change the request's framing, or carry a line break, is refused. */
function headersOf(given: unknown): Record<string, string | Marker> {
  const out: Record<string, string | Marker> = {};
  if (given === undefined) {
    return out;
  }
  if (!isRecord(given) || Object.keys(given).length > HEADERS_MAX) {
    throw new NetRefusal("invalid");
  }
  for (const [name, value] of Object.entries(given)) {
    const lower = name.toLowerCase();
    const marker = markerOf(value);
    const text = typeof value === "string" && value.length <= HEADER_VALUE_MAX && !/\p{Cc}/u.test(value) ? value : undefined;
    if (!HEADER_NAME.test(lower) || FORBIDDEN_HEADER.test(lower) || (marker === undefined && text === undefined)) {
      throw new NetRefusal("invalid");
    }
    out[lower] = marker ?? (text as string);
  }
  return out;
}

type BodyKind = "none" | "text" | "json" | "form";

/** The body the app asked for: text, `{json}` or `{form}`; a body belongs to a POST. */
function requestBody(given: unknown, method: "GET" | "POST"): { readonly kind: BodyKind; readonly value: unknown } {
  if (given === undefined) {
    return { kind: "none", value: undefined };
  }
  if (method === "GET") {
    throw new NetRefusal("invalid");
  }
  if (typeof given === "string") {
    return { kind: "text", value: given };
  }
  if (isRecord(given) && Object.keys(given).length === 1 && "json" in given) {
    return { kind: "json", value: given.json };
  }
  if (isRecord(given) && Object.keys(given).length === 1 && isRecord(given.form)) {
    return { kind: "form", value: given.form };
  }
  throw new NetRefusal("invalid");
}

/** `keep`: each entry names a key (or a path of a JSON key, `key:path`) and where in the answer its new value is. */
function keepsOf(given: unknown): Keep[] {
  if (given === undefined) {
    return [];
  }
  if (!isRecord(given) || Object.keys(given).length > KEEP_MAX) {
    throw new NetRefusal("invalid");
  }
  return Object.entries(given).map(([target, from]) => {
    const [name = "", path] = target.split(":");
    if (typeof from !== "string" || !goodPath(from) || (path !== undefined && !goodPath(path))) {
      throw new NetRefusal("invalid");
    }
    return { target: name, path, from };
  });
}

/** Replaces every marker found in a JSON value or a form by what `fill` makes of it. */
function fillMarkers(value: unknown, fill: (marker: Marker) => string, depth = 0): unknown {
  if (depth > 8) {
    throw new NetRefusal("invalid");
  }
  const marker = markerOf(value);
  if (marker !== undefined) {
    return fill(marker);
  }
  if (Array.isArray(value)) {
    return value.map((each) => fillMarkers(each, fill, depth + 1));
  }
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, fillMarkers(each, fill, depth + 1)]));
  }
  return value;
}

/** Every form of a value the answer might echo it in: raw, URL-encoded, base64 and JSON-escaped. */
function forms(value: string): string[] {
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) {
    binary += String.fromCharCode(byte);
  }
  const base64 = btoa(binary);
  const all = [value, encodeURIComponent(value), base64, base64.replace(/=+$/u, ""), JSON.stringify(value).slice(1, -1)];
  return [...new Set(all)].filter((form) => form.length >= MIN_SECRET_FIND);
}

function blank(text: string, values: readonly string[], word: string): string {
  let out = text;
  for (const value of values.flatMap(forms).sort((a, b) => b.length - a.length)) {
    out = out.split(value).join(word);
  }
  return out;
}

/** What a marker's `pick` takes out of a key's value: a JSON path, or `query:<name>` of an address. A value with no such part is not sent at all. */
function picked(marker: Marker, raw: string, json: boolean): string {
  if (marker.pick === undefined) {
    return raw;
  }
  let found: unknown;
  try {
    if (marker.pick.startsWith("query:")) {
      found = new URL(raw).searchParams.get(marker.pick.slice(6));
    } else if (json) {
      found = pathValue(JSON.parse(raw), marker.pick);
    }
  } catch {
    found = undefined;
  }
  if (typeof found === "string" || typeof found === "number") {
    return String(found);
  }
  throw new NetRefusal("denied");
}

const openKey = (ring: KeyRing, name: string): string | undefined => {
  try {
    return ring.value(name);
  } catch (error) {
    if (error instanceof PodLocked || error instanceof PodUnreadable) {
      throw new NetRefusal("unavailable", { cause: error });
    }
    throw error;
  }
};

/** The request built from what the app wrote, the markers filled in, and the values put in (for the blanking of the answer). */
interface Built {
  readonly method: "GET" | "POST";
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
  readonly keeps: readonly Keep[];
  readonly used: string[];
}

/** The text of the body, markers filled in; sets the content type a JSON or form body needs when the app gave none. */
function bodyText(
  given: { readonly kind: BodyKind; readonly value: unknown },
  headers: Record<string, string>,
  fill: (marker: Marker) => string,
): string | undefined {
  if (given.kind === "text") {
    return given.value as string;
  }
  if (given.kind === "json") {
    headers["content-type"] ??= "application/json";
    return JSON.stringify(fillMarkers(given.value, fill));
  }
  if (given.kind === "form") {
    const form = fillMarkers(given.value, fill) as Record<string, unknown>;
    if (Object.values(form).some((each) => typeof each !== "string")) {
      throw new NetRefusal("invalid");
    }
    headers["content-type"] ??= "application/x-www-form-urlencoded";
    return new URLSearchParams(form as Record<string, string>).toString();
  }
  return undefined;
}

function build(ring: KeyRing, origin: string, args: Readonly<Record<string, unknown>>): Built {
  const method = args.method ?? "GET";
  if (method !== "GET" && method !== "POST") {
    throw new NetRefusal("invalid");
  }
  const used: string[] = [];
  const resolve = (marker: Marker, inBody: boolean): string => {
    const declared = ring.declared.find((each) => each.name === marker.$secret);
    if (declared === undefined || !declared.origins.includes(origin) || (inBody && declared.body !== true)) {
      throw new NetRefusal("denied");
    }
    const raw = openKey(ring, declared.name);
    if (raw === undefined) {
      throw new NetRefusal("no_key");
    }
    const value = picked(marker, raw, declared.json === true);
    used.push(value);
    return `${marker.prefix ?? ""}${value}${marker.suffix ?? ""}`;
  };
  const keeps = keepsOf(args.keep);
  for (const keep of keeps) {
    const declared = ring.declared.find((each) => each.name === keep.target);
    if (declared === undefined || !declared.origins.includes(origin) || (keep.path !== undefined && declared.json !== true)) {
      throw new NetRefusal("denied");
    }
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(headersOf(args.headers))) {
    headers[name] = typeof value === "string" ? value : resolve(value, false);
  }
  const body = bodyText(requestBody(args.body, method), headers, (marker) => resolve(marker, true));
  if (body !== undefined && new TextEncoder().encode(body).length > BODY_MAX) {
    throw new NetRefusal("invalid");
  }
  return { method, headers, body, keeps, used };
}

/**
 * Sends an app's request, with its keys where it put markers. A key goes only where it is declared, set, and listed for this address's origin (and into a body only if it says
 * `body`); otherwise nothing is sent. With any key in play, or any method, header or body of the app's own, no redirect is followed. Whatever the answer holds of a key's value
 * is blanked, and `keep` takes new values out of a JSON answer into the keys it names.
 */
export async function netSend(
  guarded: GuardedFetch,
  origins: readonly string[],
  ring: KeyRing,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<NetResult> {
  const origin = typeof args.url === "string" ? originOf(args.url) : undefined;
  if (typeof args.url !== "string" || origin === undefined) {
    throw new NetRefusal("invalid");
  }
  if (!origins.includes(origin)) {
    throw new NetRefusal("not_allowed");
  }
  const built = build(ring, origin, args);
  const plain = built.method === "GET" && Object.keys(built.headers).length === 0 && built.body === undefined && built.used.length === 0;
  let result: Awaited<ReturnType<GuardedFetch>>;
  try {
    result = await guarded(args.url, {
      signal,
      maxBytes: NET_MAX_BYTES,
      accept: "application/json, text/*;q=0.9, */*;q=0.1",
      // A plain GET may follow a redirect to another listed origin; a request with anything of the app's own stays on its one origin and is never followed.
      vet: (address) => originOf(address) === origin || (plain && origins.includes(originOf(address) ?? "")),
      ...(plain ? {} : { post: { method: built.method, headers: built.headers, ...(built.body === undefined ? {} : { body: built.body }) } }),
    });
  } catch (error) {
    throw error instanceof FetchError ? refusalOf(error) : error;
  }
  return answerOf(result, ring, built);
}

/** The answer as the app is handed it: `keep` applied, and every value used or kept blanked from body and type. */
function answerOf(result: Awaited<ReturnType<GuardedFetch>>, ring: KeyRing, built: Built): NetResult {
  // biome-ignore lint/style/useNamingConvention: the platform's option name
  const raw = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(result.body);
  const kept = built.keeps.length > 0 && result.status >= 200 && result.status < 300 ? keepValues(ring, built.keeps, raw) : [];
  const clean = (text: string): string => blank(blank(text, built.used, "[secret]"), kept, "[kept]");
  return answerBody({ ...result, body: new TextEncoder().encode(clean(raw)) }, result.status, clean((result.contentType ?? "").slice(0, 100)));
}

/** Stores the new values the answer holds into the keys `keep` names; returns them, for blanking. */
function keepValues(ring: KeyRing, keeps: readonly Keep[], raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const kept: string[] = [];
  for (const keep of keeps) {
    const value = pathValue(parsed, keep.from);
    if (typeof value !== "string" || value === "") {
      continue;
    }
    const stored = keep.path === undefined ? value : withKeptPath(ring, keep, value);
    if (stored === undefined || !ring.write(keep.target, stored)) {
      throw new NetRefusal("unavailable");
    }
    kept.push(value);
  }
  return kept;
}

function withKeptPath(ring: KeyRing, keep: Keep, value: string): string | undefined {
  let whole: unknown;
  try {
    whole = JSON.parse(ring.value(keep.target) ?? "{}");
  } catch {
    return undefined;
  }
  const next = withPath(whole, keep.path as string, value);
  return next === undefined ? undefined : JSON.stringify(next);
}
