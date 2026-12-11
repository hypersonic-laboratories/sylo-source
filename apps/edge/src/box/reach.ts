import { readDeployment } from "../env.ts";
import type { OwnBrowser, Service } from "../services/services.ts";
import { type BoxDevEnv, dockerBox } from "./docker.ts";
import { type BoxPlatform, type BoxUnavailable, containerBox } from "./platform.ts";

export type BoxReach = { readonly platform: BoxPlatform } | { readonly unavailable: BoxUnavailable };

export interface BoxEnv extends BoxDevEnv {
  readonly SYLO_ENV?: string;
}

/**
 * The platform this object reaches its box on. Staging and production configure the container; an object that existed before its class gained
 * it sees none until it has been left alone long enough to be evicted, so a missing one there is "not yet". Locally a box in Docker stands in,
 * when the developer's config names one. A place with no browser of Sylo's own (`Services.ownBrowser`, none on the person's computer) reaches
 * none, whatever is bound.
 */
export function reachBox(container: Container | undefined, env: BoxEnv, own: Service<OwnBrowser>): BoxReach {
  if ("notHere" in own) {
    return { unavailable: own.notHere === "home" ? "home" : "not_configured" };
  }
  if (container !== undefined) {
    return { platform: containerBox(container) };
  }
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment === "local") {
    const docker = dockerBox(env);
    return typeof docker === "string" ? { unavailable: docker } : { platform: docker };
  }
  return { unavailable: deployment === "staging" || deployment === "production" ? "not_yet" : "not_configured" };
}
