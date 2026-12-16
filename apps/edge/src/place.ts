// The edge's `edge_place` (backend API spec, rule 141): where the edge saw a request come from, as Cloudflare's own lookup of the requester's
// address gives it (`request.cf`), signed by the crypto core with the edge's service key, for a joining device or browser to pass on with its
// offer. No credential, the simplest limit per source, and no address kept: in the cloud the limit is Cloudflare's rate limiting binding
// `PLACE_LIMIT`, keyed by the address's SHA-256 (module scope here is every Durable Object's, so the cloud's edge counts nothing itself); a
// standalone server, which has no binding, counts in its edge's memory for one window (`Services.sourceLimits`). The route logs only its status.
import { type CompiledModule, type Environment, SyloCrypto } from "@sylo/crypto";
import { decodeEdgeRequest, type PlaceToken, type RequestCredentials } from "@sylo/protocol/api/routes";
import { serviceHeaders } from "@sylo/protocol/api/service";
import { cryptoEnvironment, type Deployment, readDeployment, type SigningEnv } from "./env.ts";
import { type Log, logEvent } from "./log.ts";
import { readServiceKey } from "./service-key.ts";
import { serverIdentityFor, sourceLimitsFor } from "./services/choose.ts";
import { type InstanceFor, instanceOptions, ServerIdentityMissing, whenOffered } from "./services/services.ts";
import type { StandaloneEnv } from "./services/standalone.ts";

export const PLACE_PATH = "/v1/place";
/** What the edge says when Cloudflare's lookup gave no country it can name (rule 141). */
const UNKNOWN_COUNTRY = "XX";
const COUNTRY = /^[A-Z0-9]{2}$/;
/** How long a source waits once past its limit: the binding's period, a minute (`wrangler.jsonc`). */
const RETRY_AFTER_SECONDS = "60";

/** What the route reads of the Worker's bindings: the deployment and the edge's service key, which signs the token, beside the environment it signs under. */
export interface PlaceEnv {
  readonly SYLO_ENV?: string;
  readonly EDGE_SERVICE_KEY?: string;
  /** Cloudflare's rate limiting binding for this route, 30 requests a minute per key; unbound, no limit (rule 90). */
  readonly PLACE_LIMIT?: RateLimit;
}

/** Any origin may read the token, as the web app does from its own: it takes no credential, so a page sends nothing a device couldn't. */
const CORS: Readonly<Record<string, string>> = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "access-control-max-age": "600",
});

const DECODE_STATUSES: Readonly<Record<string, number>> = Object.freeze({ invalid_request: 400, not_found: 404, too_large: 413, malformed: 400 });

function json(status: number, body: Readonly<Record<string, unknown>>, headers: Readonly<Record<string, string>> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...CORS, ...headers } });
}

function credentialsOf(request: Request): RequestCredentials {
  const bearer = request.headers.has("authorization");
  const signature = request.headers.has(serviceHeaders.signature);
  if (bearer && signature) {
    return "both";
  }
  if (signature) {
    return "signature";
  }
  return bearer ? "bearer" : "none";
}

/** Whether a request names `edge_place`'s path, so the Worker routes it here. */
export function isPlaceRoute(pathname: string): boolean {
  return pathname === PLACE_PATH;
}

async function sourceKey(request: Request): Promise<string> {
  const address = new TextEncoder().encode(request.headers.get("cf-connecting-ip") ?? "");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", address));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Where Cloudflare's lookup saw the request come from: its country, `XX` when it gave none it can name, and its region and city as it gave them. */
export function placeOf(request: Request): { readonly country: string; readonly region?: string; readonly city?: string } {
  const cf = request.cf as { readonly country?: unknown; readonly region?: unknown; readonly city?: unknown } | undefined;
  const country = typeof cf?.country === "string" && COUNTRY.test(cf.country) ? cf.country : UNKNOWN_COUNTRY;
  return {
    country,
    ...(typeof cf?.region === "string" ? { region: cf.region } : {}),
    ...(typeof cf?.city === "string" ? { city: cf.city } : {}),
  };
}

/**
 * The place Cloudflare's lookup puts the requester in, as one line the object seals and tells a run: city, region and country, as the lookup gave them
 * (the country by its English name, its code where the runtime has no name for it), a part the one before already says left out. Nothing without a city:
 * a region alone is too wide to look a place up by. A guess from the network, never an address.
 */
export function networkPlace(request: Request): string | undefined {
  const { country, region, city } = placeOf(request);
  if (city === undefined) {
    return undefined;
  }
  const parts: string[] = [];
  for (const part of [city, region, country === UNKNOWN_COUNTRY ? undefined : countryName(country)]) {
    if (part !== undefined && part !== "" && part !== parts.at(-1)) {
      parts.push(part);
    }
  }
  return parts.join(", ");
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Signs a place token with the edge's service key in an instance of the core of its own, made for this one token: it holds that key and
 * nothing else, and goes with the request. The core leaves out a region or a city that doesn't fit (rule 141).
 */
export function signPlace(module: CompiledModule, init: InstanceFor & { readonly secret: string }, at: number, request: Request): PlaceToken {
  const key = readServiceKey(init.secret);
  if (key === undefined) {
    throw new Error("the edge's service key isn't one");
  }
  const { secret: _secret, ...instance } = init;
  const signer = SyloCrypto.instantiate(module, instance).importServiceKey(key.seed);
  key.seed.fill(0);
  return signer.signPlace({ key: key.name, at, ...placeOf(request) });
}

/**
 * `edge_place`, checked as rule 92's first step says for the edge's routes: the target, the route and the body's size, a credential
 * (`invalid_request`), then the source past its limit (`rate_limited`, with `Retry-After`). A deployment without the edge's service key can't
 * sign one: `unavailable`.
 */
export async function placeRoute(
  request: Request,
  env: PlaceEnv & SigningEnv & StandaloneEnv,
  module: CompiledModule,
  options: { readonly now?: number; readonly log?: Log } = {},
): Promise<Response> {
  const log = options.log ?? logEvent;
  const response = await answer(request, env, module, options.now ?? Date.now());
  log("place.answered", { status: response.status });
  return response;
}

async function answer(request: Request, env: PlaceEnv & SigningEnv & StandaloneEnv, module: CompiledModule, now: number): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  const url = new URL(request.url);
  const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  const decoded = decodeEdgeRequest({ credentials: credentialsOf(request), method: request.method, target: `${url.pathname}${url.search}`, body });
  if (!decoded.ok) {
    return json(DECODE_STATUSES[decoded.code] ?? 400, { error: decoded.code });
  }
  if (await pastLimit(request, env, now)) {
    return json(429, { error: "rate_limited" }, { "retry-after": RETRY_AFTER_SECONDS });
  }
  const deployment: Deployment | undefined = readDeployment(env.SYLO_ENV);
  // A home has no service key of ours, and no place to sign: the edge's alone. A standalone server signs under the environment it names.
  const environment = cryptoEnvironment(deployment, env);
  if (environment === undefined || deployment === "home" || env.EDGE_SERVICE_KEY === undefined || readServiceKey(env.EDGE_SERVICE_KEY) === undefined) {
    return json(503, { error: "unavailable" });
  }
  const instance = placeInstance(environment, env);
  if (instance === undefined) {
    return json(503, { error: "unavailable" });
  }
  return json(200, { place: signPlace(module, { ...instance, secret: env.EDGE_SERVICE_KEY }, now, request) });
}

/**
 * Whether the source is past this route's limit: by Cloudflare's binding wherever one is bound, keyed by its address's hash, as in the cloud; with none,
 * by this place's own count where it keeps one (a standalone server's, `Services.sourceLimits`).
 */
async function pastLimit(request: Request, env: PlaceEnv, now: number): Promise<boolean> {
  if (env.PLACE_LIMIT !== undefined) {
    return !(await env.PLACE_LIMIT.limit({ key: await sourceKey(request) })).success;
  }
  return whenOffered(sourceLimitsFor(env))?.admit("place", request, now) === false;
}

/** The signer's instance's options, with the server where the place has one; none where its identity is missing, which signs nothing. */
function placeInstance(environment: Environment, env: PlaceEnv & SigningEnv & StandaloneEnv): InstanceFor | undefined {
  try {
    return instanceOptions(environment, { serverIdentity: serverIdentityFor(env) });
  } catch (error) {
    if (error instanceof ServerIdentityMissing) {
      return undefined;
    }
    throw error;
  }
}
