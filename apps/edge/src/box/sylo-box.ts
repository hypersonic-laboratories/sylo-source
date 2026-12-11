// Your Sylo's box as its Durable Object builds it, and the developer route's answers. Everything per person lives in the BoxLife instance and
// the object's own storage; the module holds no state.
import type { Work } from "@sylo/loop/hosts";
import { OPEN_IDLE_MS } from "@sylo/loop/runs";
import { BUDGET_GRACE_MS, boxCallBudgetMs, HOME_ROUTE_HOST } from "@sylo/protocol/box/ops";
import type { BoxBridge } from "../box-host.ts";
import { readDeployment } from "../env.ts";
import type { Log } from "../log.ts";
import type { OwnBrowser, Service } from "../services/services.ts";
import { BoxHome, bucketStore, type HomeKeys } from "./home.ts";
import type { HomeRouteEnv, HomeRouteProps } from "./home-route.ts";
import { type BoxHolders, type BoxHooks, BoxLife, type BoxMeter, type BoxProbe, type BoxStatus, NO_HOOKS } from "./life.ts";
import { WHERE_DEV_PATH } from "./mac-route.ts";
import { type BoxEnv, reachBox } from "./reach.ts";
import { hasRelayKey, LOCAL_RELAY, mintRelay, type RelayEnv, revokeRelay } from "./relay.ts";
import type { ViewRelays } from "./views.ts";

export interface SyloBoxEnv extends BoxEnv, RelayEnv {
  /** How many minutes an opened browser stays open with nobody watching or driving it, 1 to 120; unset, the default (the commands spec, rule 101). */
  readonly BROWSER_OPEN_IDLE_MINUTES?: string;
}

/** How long an opened browser stays open unused: the deployment's setting when it gives a whole number of minutes from 1 to 120, else the default. */
export function openIdleMs(env: SyloBoxEnv): number {
  const minutes = Number(env.BROWSER_OPEN_IDLE_MINUTES);
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 120 ? minutes * 60_000 : OPEN_IDLE_MS;
}

export interface SyloBoxParts {
  /** Sylo's own browser where this object runs (`Services.ownBrowser`): none, and no box is reached, where their Chrome is the only browser. */
  readonly ownBrowser: Service<OwnBrowser>;
  readonly log: Log;
  /** Sets the object's one alarm, unless one comes due first. */
  wakeAt(at: number): void;
  zone(): string | undefined;
  /** The person's language, when your Sylo knows it. */
  language?(): string | undefined;
  /** What a start and a park do besides the box: the logins and the tabs; none when absent. */
  readonly hooks?: BoxHooks;
  failed(error: unknown): void;
  /** Whether the person has Sparks left to start a box with. */
  allows?(): boolean;
  /** Books a box's running time against the person's Sparks, as it runs and at its stop, with what kept the box up in that time. */
  book?(usd: number, holders: BoxHolders): void;
  /** The id your Sylo lists the box's code host by, which each start gives the host. */
  codeHostId?(): string;
  /** Whether the person's Sylo lives on their computer, this object being its relay: no box is reached, as at home (`reachBox`). */
  home?(): boolean;
}

export function syloBox(ctx: DurableObjectState, env: SyloBoxEnv, parts: SyloBoxParts): BoxLife {
  return new BoxLife({
    reach: () => (parts.home?.() === true ? { unavailable: "home" } : reachBox(ctx.container, env, parts.ownBrowser)),
    kept: ctx.storage.kv,
    log: parts.log,
    hooks: parts.hooks ?? NO_HOOKS,
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    timeout: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    wakeAt: (at) => parts.wakeAt(at),
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    zone: () => parts.zone(),
    language: () => parts.language?.(),
    revoke: (username) => revokeRelay(env, username, (url, init) => fetch(url, init)),
    failed: (error) => parts.failed(error),
    ...(parts.allows === undefined ? {} : { allows: () => parts.allows?.() === true }),
    ...(parts.book === undefined ? {} : { book: (usd: number, holders: BoxHolders) => parts.book?.(usd, holders) }),
    ...(parts.codeHostId === undefined ? {} : { codeHostId: () => parts.codeHostId?.() ?? "" }),
  });
}

export interface SyloHomeParts {
  readonly box: BoxLife;
  /** As the box's own parts say it: no route is set where there is no box. */
  readonly ownBrowser: Service<OwnBrowser>;
  readonly bridge: Pick<BoxBridge, "browser" | "ended">;
  /** Your Sylo's keys as the home needs them; none for a Sylo that seals nothing, which keeps no home. */
  readonly keys: HomeKeys | undefined;
  /** The route's entrypoint with the props of the call under way: the object's own `ctx.exports.BoxHomeRoute`. */
  route(props: HomeRouteProps): Fetcher;
  readonly log: Log;
  failed(error: unknown): void;
}

/** The box's home kept between starts, over the environment's bucket and the container's route; none is kept where either is missing. */
export function syloHome(ctx: DurableObjectState, env: SyloBoxEnv & HomeRouteEnv, parts: SyloHomeParts): BoxHome {
  const intercepting = (): ((host: string, handler: Fetcher) => Promise<void>) | undefined => {
    const reach = reachBox(ctx.container, env, parts.ownBrowser);
    return "platform" in reach ? reach.platform.intercept : undefined;
  };
  let calls = 0;
  return new BoxHome({
    kept: ctx.storage.kv,
    keys: parts.keys,
    store: env.BOX_BACKUPS === undefined ? undefined : bucketStore(env.BOX_BACKUPS),
    prefix: ctx.id.toString(),
    box: {
      start: () => parts.box.endpoint()?.start,
      routes: () => intercepting() !== undefined,
      route: async (props) => {
        const intercept = intercepting();
        try {
          await intercept?.(HOME_ROUTE_HOST, parts.route(props));
          return intercept !== undefined;
        } catch (error) {
          parts.failed(error);
          return false;
        }
      },
      call: async (op, args) => {
        calls += 1;
        const work: Work = { id: `box-home-${calls}`, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
        try {
          const budget = (boxCallBudgetMs(op, args) ?? 0) + 2 * BUDGET_GRACE_MS;
          return await parts.bridge.browser(work).call({ op, args }, { signal: AbortSignal.timeout(budget) });
        } catch {
          return { outcome: "lost" };
        } finally {
          parts.bridge.ended(work.id);
        }
      },
      held: () => parts.box.holding(),
    },
    now: () => Date.now(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: (bytes) => crypto.getRandomValues(new Uint8Array(bytes)),
    log: parts.log,
    failed: (error) => parts.failed(error),
  });
}

/** The relay credentials views stream through, from the TURN key; locally, without one, the placeholder a box in Docker needs no relay behind. */
export function viewRelays(env: SyloBoxEnv): ViewRelays {
  const placeholder = readDeployment(env.SYLO_ENV) === "local" && !hasRelayKey(env);
  return {
    mint: async (holder) => (placeholder ? LOCAL_RELAY : mintRelay(env, holder, (url, init) => fetch(url, init))),
    revoke: (username) => revokeRelay(env, username, (url, init) => fetch(url, init)),
  };
}

/** The developer route's paths: `GET /dev/box` checks, `POST /dev/box/start` and `POST /dev/box/stop`. */
export const BOX_DEV_PATH = "/dev/box";

export type BoxDevAction = "check" | "start" | "stop";

const ACTIONS: Readonly<Record<string, { readonly action: BoxDevAction; readonly method: "GET" | "POST" }>> = {
  [BOX_DEV_PATH]: { action: "check", method: "GET" },
  [`${BOX_DEV_PATH}/start`]: { action: "start", method: "POST" },
  [`${BOX_DEV_PATH}/stop`]: { action: "stop", method: "POST" },
} as const;

export function isBoxDevRoute(pathname: string): boolean {
  return pathname === BOX_DEV_PATH || pathname.startsWith(`${BOX_DEV_PATH}/`) || pathname === WHERE_DEV_PATH;
}

/** The action a path names and the method it takes, or undefined for a path under the route that names none. */
export function boxDevAction(pathname: string): { readonly action: BoxDevAction; readonly method: "GET" | "POST" } | undefined {
  return Object.hasOwn(ACTIONS, pathname) ? ACTIONS[pathname] : undefined;
}

/** What the route answers: the box's state, a probe of its ports for a check, and the person's metered box time. Never its start or secret. */
export interface BoxDevAnswer {
  readonly box: BoxStatus & { readonly probe?: BoxProbe };
  readonly meter: BoxMeter;
}

export async function answerForDev(box: BoxLife, action: BoxDevAction): Promise<BoxDevAnswer> {
  let status: BoxStatus & { readonly probe?: BoxProbe };
  switch (action) {
    case "start":
      status = await box.startForDev();
      break;
    case "stop":
      status = await box.stop();
      break;
    default:
      status = await box.status(true);
  }
  return { box: status, meter: box.meter() };
}
