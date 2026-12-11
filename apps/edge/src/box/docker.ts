// Locally, a box in Docker stands in for the container (browser-box spec, rule 10): apps/browser's runner starts it with a start id and secret,
// and the developer's .dev.vars gives the edge the same two and the addresses the runner published. The edge can't start or stop a container
// from workerd, so this adapter attaches to the box the runner started and lets go of it; the runner starts and stops the box itself.
import { BOX_PORT } from "@sylo/protocol/box/ops";
import { type BoxIdentity, type BoxPlatform, type BoxUnavailable, NEKO_PORT } from "./platform.ts";

/** The runner's image tag, which `inspect` reports for a box in Docker. */
const LOCAL_IMAGE = "sylo-browser:local";
/** Where the runner publishes neko's page by default. */
const DEFAULT_NEKO_URL = "http://127.0.0.1:8780";

/** The local config of a box in Docker, all from `.dev.vars`. */
export interface BoxDevEnv {
  /** The broker's port 8790 as the runner published it on this machine: `http://127.0.0.1:<port>`. */
  readonly BOX_DEV_URL?: string;
  /** The `SYLO_BOX_START` and `SYLO_BOX_SECRET` the runner started the box with. */
  readonly BOX_DEV_START?: string;
  readonly BOX_DEV_SECRET?: string;
  /** neko's page as the runner published it, `http://127.0.0.1:8780` unless set. */
  readonly BOX_DEV_NEKO_URL?: string;
}

const START = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** A loopback http origin with a port, as the runner publishes one: nothing else is a box on this machine. */
function loopbackOrigin(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    const url = new URL(value);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    return url.protocol === "http:" && loopback && url.port !== "" && (url.pathname === "/" || url.pathname === "") ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The box in Docker the config names, or why there is none: no `BOX_DEV_URL`, or a config that doesn't read. */
export function dockerBox(env: BoxDevEnv): BoxPlatform | BoxUnavailable {
  if (env.BOX_DEV_URL === undefined || env.BOX_DEV_URL === "") {
    return "not_configured";
  }
  const broker = loopbackOrigin(env.BOX_DEV_URL);
  const neko = loopbackOrigin(env.BOX_DEV_NEKO_URL ?? DEFAULT_NEKO_URL);
  const start = env.BOX_DEV_START ?? "";
  const secret = env.BOX_DEV_SECRET ?? "";
  if (broker === undefined || neko === undefined || !START.test(start) || !SECRET.test(secret)) {
    return "dev_config_invalid";
  }
  const identity: BoxIdentity = { start, secret };
  const origins: Readonly<Record<number, string>> = { [BOX_PORT]: broker, [NEKO_PORT]: neko };
  return {
    kind: "docker",
    image: () => LOCAL_IMAGE,
    // Whether the runner's box runs only its answers tell: the health wait asks them.
    running: () => true,
    identity: () => identity,
    start: () => undefined,
    inspect: async () => LOCAL_IMAGE,
    // Nothing here learns when a box in Docker exits; a pending promise holds no Durable Object.
    monitor: () => new Promise<void>(() => undefined),
    destroy: async () => undefined,
    setInactivityTimeout: async () => undefined,
    fetch: (port, path, init) => {
      const origin = origins[port];
      return origin === undefined ? Promise.reject(new Error(`port ${port} isn't published`)) : fetch(`${origin}${path}`, init);
    },
  };
}
