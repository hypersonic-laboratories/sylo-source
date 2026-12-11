// The way a home's Sylo reaches its computer's keeper, the desktop app's background process, over `HOME_KEEPER` (docs/specs/home/v1.md, rules
// 34, 35 and 41 to 43), never with a key of ours, since none is bound at home:
// - the account's routes at the backend (its chain, cancels, the Unlock Log, notifications), which the keeper signs as host requests with the
//   computer's device key; the runtime chooses each request's time and nonce;
// - the key-release binding's routes under `/release`, which the keeper answers as the key-release Worker answers `KEYRELEASE` (key release
//   spec, rules 60 to 68), with a home receipt the runtime checks against the home device's background key;
// - its ticket and each tunnel's proof, the edge's time, the account's heads and cancel statements, and the loopback port and per-boot secret;
// - its error reports, scrubbed here and again by the keeper, which holds the tracker's address (rule 75).
// With no keeper bound, every request is unreachable.

import { matchRoute } from "@sylo/protocol/api/routes";
import { serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ServiceInit, TargetError } from "../backend.ts";
import type { ReportRoute } from "../errors.ts";
import { type PackageSink, PackageSinkError } from "../package.ts";

/** Where the keeper takes a backend request: its target follows this path, as the backend's routes spell it. */
export const KEEPER_BACKEND_PATH = "/backend";

const REQUEST_TIMEOUT_MS = 20_000;
/** The slowest upload a home's backup waits for, in bits a millisecond: 1 Mbit/s. */
const UPLOAD_FLOOR_BITS_A_MS = 1000;
/** The longest the runtime waits for one upload: the keeper's own cap (10 minutes) and its usual margin over it. */
const MAX_UPLOAD_WAIT_MS = 610_000;
/** The most a package's part or a box piece holds at the backend, and a package's file (backend API spec, rules 49 and 162; the home spec, rule 69). */
const PART_MAX_BYTES = 33_554_432;
const FILE_MAX_BYTES = 67_108_864;

/** The most a download of a package's blob can bring, which nothing tells before it comes; undefined for any other blob. */
function downloadBytes(id: string): number | undefined {
  if (id.startsWith("pkg-") || id.startsWith("pkb-")) {
    return PART_MAX_BYTES;
  }
  return id.startsWith("pkf-") ? FILE_MAX_BYTES : undefined;
}

/**
 * How long the runtime waits for the keeper on a request: a package's blob (the home spec, rules 45 and 50) by its size at the 1 Mbit/s floor,
 * an upload by what it sends and a download by the most it can bring, as the keeper gives the backend the same time and a little less, at most
 * `MAX_UPLOAD_WAIT_MS`; any other request 20 seconds.
 */
export function keeperWaitMs(method: string, target: string, bytes: number): number {
  const id = target.startsWith("/v1/blobs/") ? target.slice("/v1/blobs/".length) : "";
  const upload = method === "PUT" && (id.startsWith("pkg-") || id.startsWith("pkf-"));
  const download = method === "GET" ? downloadBytes(id) : undefined;
  const sized = upload ? bytes : download;
  if (sized === undefined) {
    return REQUEST_TIMEOUT_MS;
  }
  // Five seconds past the keeper's own wait for the backend's answer (its 15 seconds, the transfer's time, and its 5 to read the answer).
  return Math.min(MAX_UPLOAD_WAIT_MS, REQUEST_TIMEOUT_MS + 5_000 + Math.ceil((sized * 8) / UPLOAD_FLOOR_BITS_A_MS));
}

export class KeeperClient {
  readonly #keeper: Fetcher | undefined;
  readonly #account: string;
  readonly #now: () => number;

  /** `account` is the one this object's own name gives (base64url), as the edge's client takes it (rule 17). */
  constructor(keeper: Fetcher | undefined, account: string, now: () => number = Date.now) {
    this.#keeper = keeper;
    this.#account = account;
    this.#now = now;
  }

  /** Sends one request to the keeper, as `BackendClient.send` sends one to the backend; with no keeper bound it rejects, as a network failure does. */
  async send(method: string, target: string, init: ServiceInit = {}): Promise<Response> {
    if (!matchRoute(method, target).ok) {
      throw new TargetError("not a target the backend's routes have, as the spec writes targets");
    }
    const keeper = this.#keeper;
    if (keeper === undefined) {
      throw new Error("no keeper is bound");
    }
    const body = init.body ?? new Uint8Array();
    // The body's own hash, which the activation request covers; not Sylo protocol crypto.
    const bodyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    const time = this.#now();
    const nonce = crypto.getRandomValues(new Uint8Array(16));
    const headers: Record<string, string> = {
      ...init.headers,
      ...init.activation?.({ method, target, bodyDigest, at: time, nonce }),
      [serviceHeaders.account]: this.#account,
      [serviceHeaders.time]: String(time),
      [serviceHeaders.nonce]: encodeBase64url(nonce),
      ...(init.intent === undefined ? {} : { [serviceHeaders.intent]: init.intent }),
    };
    const signal = AbortSignal.timeout(keeperWaitMs(method, target, body.length));
    return keeper.fetch(`http://keeper${KEEPER_BACKEND_PATH}${target}`, { method, headers, signal, ...(init.body === undefined ? {} : { body }) });
  }
}

/** Where the key-release binding's routes are at the keeper (home spec, rule 35). */
export const KEEPER_RELEASE_PATH = "/release";

/**
 * The keeper as the `KEYRELEASE` binding: each request your Sylo sends the key-release Worker's `/v1/<route>/<account>` goes to the keeper's
 * `/release/v1/<route>/<account>` with its method and body, and the keeper answers with the binding's statuses and bodies (key release spec,
 * rules 26, 27 and 32). Undefined with no keeper bound, as a deployment without the binding.
 */
export function keeperRelease(keeper: Fetcher | undefined): Pick<Fetcher, "fetch"> | undefined {
  if (keeper === undefined) {
    return undefined;
  }
  const fetch = (input: RequestInfo | URL, init?: RequestInit<RequestInitCfProperties>): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.startsWith("/v1/")) {
      return Promise.resolve(Response.json({ error: "not_found" }, { status: 404 }));
    }
    return keeper.fetch(`http://keeper${KEEPER_RELEASE_PATH}${url.pathname}${url.search}`, init);
  };
  return { fetch };
}

/** One answer of the keeper's own routes (rules 41 to 43): the body, or the refusal's code; `unavailable` for no keeper or no answer. */
export type KeeperAnswer<T> = { readonly ok: true; readonly answer: T } | { readonly ok: false; readonly code: string };

async function keeperCall<T>(
  keeper: Fetcher | undefined,
  method: string,
  path: string,
  body: unknown,
  read: (json: Readonly<Record<string, unknown>>) => T | undefined,
): Promise<KeeperAnswer<T>> {
  if (keeper === undefined) {
    return { ok: false, code: "unavailable" };
  }
  try {
    const init: RequestInit = { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    const response = await keeper.fetch(`http://keeper${path}`, init);
    const json: unknown = await response.json().catch(() => undefined);
    const members = typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Readonly<Record<string, unknown>>) : {};
    if (response.status !== 200) {
      return { ok: false, code: typeof members.error === "string" ? members.error : "unavailable" };
    }
    const answer = read(members);
    return answer === undefined ? { ok: false, code: "unavailable" } : { ok: true, answer };
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

function bytesOf(value: unknown): Uint8Array | undefined {
  return typeof value === "string" ? decodeBase64url(value) : undefined;
}

/** Rule 41: a home ticket for this runtime's activation key object and its channel key, signed by the home device's background key. */
export function keeperTicket(keeper: Fetcher | undefined, activation: Uint8Array, key: Uint8Array): Promise<KeeperAnswer<Uint8Array>> {
  return keeperCall(keeper, "POST", "/ticket", { activation: encodeBase64url(activation), key: encodeBase64url(key) }, (json) => bytesOf(json.ticket));
}

/** Rule 41: the tunnel proof for a tunnel's challenge and the id of the ticket its hello carries. */
export function keeperTunnelProof(keeper: Fetcher | undefined, challenge: Uint8Array, ticket: Uint8Array): Promise<KeeperAnswer<Uint8Array>> {
  return keeperCall(keeper, "POST", "/tunnel-proof", { challenge: encodeBase64url(challenge), ticket: encodeBase64url(ticket) }, (json) => bytesOf(json.proof));
}

/** Rule 42: the edge's time from a `relay_hello` or a `pong`, as soon as the runtime takes it. */
export async function keeperClock(keeper: Fetcher | undefined, time: number): Promise<boolean> {
  return (await keeperCall(keeper, "POST", "/clock", { time }, () => true)).ok;
}

/** Rule 42: a head or a cancel statement the runtime took, for the keeper's pin and its cancel records, with the binding's answer. */
export function keeperCancel(
  keeper: Fetcher | undefined,
  account: string,
  input: { readonly head?: Uint8Array; readonly cancel?: Uint8Array },
): Promise<KeeperAnswer<Readonly<Record<string, unknown>>>> {
  const body = {
    ...(input.head === undefined ? {} : { head: encodeBase64url(input.head) }),
    ...(input.cancel === undefined ? {} : { cancel: encodeBase64url(input.cancel) }),
  };
  return keeperCall(keeper, "POST", `${KEEPER_RELEASE_PATH}/v1/cancel/${account}`, body, (json) => json);
}

/** Rule 43: the runtime's loopback port, the per-boot secret and the agent's secret (from 1.4), which it keeps in memory alone. */
export function keeperLocal(
  keeper: Fetcher | undefined,
): Promise<KeeperAnswer<{ readonly port: number; readonly secret: Uint8Array; readonly agent?: Uint8Array }>> {
  return keeperCall(keeper, "GET", "/local", undefined, (json) => {
    const secret = bytesOf(json.secret);
    const agent = bytesOf(json.agent);
    const port = json.port;
    if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65_535 || secret?.length !== 32) {
      return undefined;
    }
    return agent?.length === 32 ? { port, secret, agent } : { port, secret };
  });
}

/**
 * Where a home's packages go (the home spec, rule 45): each blob to the backend through the keeper as a host request (`put_blob`), a refusal
 * by the backend's code as a `PackageSinkError`, so the agent is told `quota_exceeded` and stops.
 */
export function keeperPackageSink(client: KeeperClient): PackageSink {
  return {
    put: async (id, bytes) => {
      const response = await client.send("PUT", `/v1/blobs/${id}`, { body: bytes });
      if (response.status === 200) {
        return;
      }
      const json: unknown = await response.json().catch(() => undefined);
      const code = typeof json === "object" && json !== null && "error" in json && typeof json.error === "string" ? json.error : "unavailable";
      throw new PackageSinkError(code);
    },
  };
}

/**
 * The placeholder address a home's error reports are made with: the SDK needs one to build an envelope, and the keeper sends the envelope's event to the
 * address it holds instead (rule 75). A reserved name, so it never resolves.
 */
export const HOME_REPORT_DSN = "https://home@reports.home.invalid/1";

/** Rule 75: a home's error reports, each an envelope the SDK made, to the keeper's `/report`; none with no keeper bound. */
export function keeperReports(keeper: Fetcher | undefined): ReportRoute | undefined {
  if (keeper === undefined) {
    return undefined;
  }
  return {
    dsn: HOME_REPORT_DSN,
    component: "home",
    send: (_url, init) => keeper.fetch("http://keeper/report", { method: "POST", body: init.body ?? null, signal: init.signal ?? null, redirect: "manual" }),
  };
}

/** The keeper as a deployment's key-release binding (`keeperRelease`), or none with no keeper bound. */
export function keeperReleaseEnv(keeper: Fetcher | undefined): { readonly KEYRELEASE?: Pick<Fetcher, "fetch"> } {
  const binding = keeperRelease(keeper);
  return binding === undefined ? {} : { KEYRELEASE: binding };
}
