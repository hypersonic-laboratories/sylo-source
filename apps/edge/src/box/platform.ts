// Where your Sylo's browser box runs: the Durable Object's own container on Cloudflare, or a box in Docker on a developer's machine. The box's
// life (life.ts) reaches either through `BoxPlatform`, and nothing outside apps/edge sees the runtime's container API.
import { BOX_PATH, BOX_PORT, BOX_SUBPROTOCOL } from "@sylo/protocol/box/ops";
import { CODE_HOST_PATH, CODE_HOST_PORT, CODE_HOST_SUBPROTOCOL } from "@sylo/protocol/host/ops";

/** The image's name in the `images` of the `containers` entry in wrangler.jsonc: a start takes the digest the platform holds for it now. */
export const IMAGE_NAME = "box";
/**
 * standard-3: 2 vCPU and 8 GiB, the named instance with 2 vCPU, on which the platform test measured Chrome. A custom size of 2 vCPU and 6 GiB, as
 * the local runner copies, saves 2 GiB but is a size no test ran Chrome on.
 */
export const INSTANCE = "standard-3";
/**
 * What a second of `INSTANCE` costs, in USD: Cloudflare's published container rates ($0.00002 a vCPU-second, $0.0000025 a GiB-second of memory,
 * $0.00000007 a GB-second of disk) at the instance's 2 vCPU, 8 GiB and 16 GB, charged as if all of it were in use the whole time. An estimate, not
 * a measured bill: the person's Sparks are drawn at this rate.
 */
export const INSTANCE_USD_PER_SECOND = 2 * 0.00002 + 8 * 0.0000025 + 16 * 0.00000007;
/** neko's port in the box, whose `/health` says the display is up while the image has no broker of its own yet. */
export const NEKO_PORT = 8080;

/** What a start asks of the platform. */
export interface StartRequest {
  readonly image: string;
  readonly env: Readonly<Record<string, string>>;
}

/** A start's id and secret (browser-box spec, rule 4), and the code host's secret for that start (rule 167). */
export interface BoxIdentity {
  readonly start: string;
  readonly secret: string;
  /** Absent for a box in Docker, whose runner gives none, and for a start made before there was one: its code host takes the start's secret. */
  readonly code?: string;
}

/** One container a Durable Object owns, as the box's life needs it. */
export interface BoxPlatform {
  readonly kind: "container" | "docker";
  /** The image a start takes now, or undefined when none is configured. */
  image(): string | undefined;
  running(): boolean;
  /** The id and secret a box this object doesn't start itself already runs with: a box in Docker. */
  identity(): BoxIdentity | undefined;
  start(request: StartRequest): void;
  /** The running box's image. */
  inspect(): Promise<string | undefined>;
  /** Resolves when the box is destroyed, rejects when it exits on its own; a pending one holds the object for at most 15 minutes. */
  monitor(): Promise<void>;
  destroy(): Promise<void>;
  setInactivityTimeout(ms: number): Promise<void>;
  /** An HTTP request to a port of the box, `path` starting with `/`. */
  fetch(port: number, path: string, init?: RequestInit): Promise<Response>;
  /**
   * Hands the box's HTTP requests to `host` to `handler` instead of the network, until the box stops; again for the same host, the handler is
   * replaced. Absent where the box's requests aren't the runtime's to carry, as in Docker.
   */
  intercept?(host: string, handler: Fetcher): Promise<void>;
}

/** The runtime's container, under the `durable_object` scheduling policy, which picks the image and instance at each start. */
export function containerBox(container: Container): BoxPlatform {
  return {
    kind: "container",
    image: () => container.images?.[IMAGE_NAME],
    running: () => container.running,
    identity: () => undefined,
    start: ({ image, env }) => container.start({ image, instance: INSTANCE, enableInternet: true, env: { ...env } }),
    inspect: async () => (await container.inspect())?.image,
    monitor: () => container.monitor(),
    destroy: () => container.destroy(),
    setInactivityTimeout: (ms) => container.setInactivityTimeout(ms),
    // The host is a placeholder: the port alone picks where the request goes.
    fetch: (port, path, init) => container.getTcpPort(port).fetch(`http://box${path}`, init),
    intercept: (host, handler) => container.interceptOutboundHttp(host, handler),
  };
}

/**
 * Why there's no box to reach: the container isn't there yet (see `reachBox`), nothing gives one here, or the person's Sylo lives on their own
 * computer (`home`), where none is ever started: it would put their sessions in our cloud (the commands spec, rule 214).
 */
export type BoxUnavailable = "not_yet" | "not_configured" | "dev_config_invalid" | "home";

/** What other code reaches the broker by, while a box runs: its start, its secret and its port (browser-box spec, rules 4 to 7). */
export interface BoxEndpoint {
  readonly start: string;
  readonly secret: string;
  readonly port: number;
  /** A request to the broker's port as it is. */
  fetch(path: string, init?: RequestInit): Promise<Response>;
  /** Rule 7's upgrade at `path` (`/sylo`, or a view's path): the subprotocol, the start's secret as a bearer token, no `Origin`. */
  upgrade(path?: string): Promise<Response>;
}

/** What your Sylo reaches the box's code host by, while a box runs: its start, the code host's secret, and the upgrade (browser-box spec, rule 168). */
export interface CodeHostEndpoint {
  readonly start: string;
  readonly secret: string;
  /** The upgrade at `/sylo/host`: the subprotocol `sylo.host`, the code host's secret as a bearer token, no `Origin`. */
  upgrade(): Promise<Response>;
}

export function codeHostEndpoint(platform: BoxPlatform, identity: BoxIdentity): CodeHostEndpoint {
  const secret = typeof identity.code === "string" ? identity.code : identity.secret;
  return {
    start: identity.start,
    secret,
    upgrade: () =>
      platform.fetch(CODE_HOST_PORT, CODE_HOST_PATH, {
        headers: { upgrade: "websocket", "sec-websocket-protocol": CODE_HOST_SUBPROTOCOL, authorization: `Bearer ${secret}` },
      }),
  };
}

export function boxEndpoint(platform: BoxPlatform, identity: BoxIdentity): BoxEndpoint {
  return {
    start: identity.start,
    secret: identity.secret,
    port: BOX_PORT,
    fetch: (path, init) => platform.fetch(BOX_PORT, path, init),
    upgrade: (path = BOX_PATH) =>
      platform.fetch(BOX_PORT, path, {
        headers: { upgrade: "websocket", "sec-websocket-protocol": BOX_SUBPROTOCOL, authorization: `Bearer ${identity.secret}` },
      }),
  };
}
