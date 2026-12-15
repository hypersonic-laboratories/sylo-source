// The one place that asks where this Sylo runs in order to pick its services.
import { readDeployment, type SigningEnv } from "../env.ts";
import type { ReportsEnv } from "../errors.ts";
import type { HomeGatewayEnv } from "../model/home-gateway.ts";
import type { LocalEnv } from "../model/local.ts";
import { type CloudServicesEnv, cloudServices } from "./cloud.ts";
import { type HomeImagesEnv, homeServices } from "./home.ts";
import { type Services, whenOffered } from "./services.ts";
import { type StandaloneEnv, standaloneMisconfiguration, standaloneServices, standaloneWarnings } from "./standalone.ts";

export function servicesFor(
  env: CloudServicesEnv &
    LocalEnv &
    HomeImagesEnv &
    HomeGatewayEnv &
    ReportsEnv &
    StandaloneEnv & { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined },
): Services {
  switch (readDeployment(env.SYLO_ENV)) {
    case "home":
      return homeServices(env);
    case "standalone":
      return standaloneServices(env);
    default:
      return cloudServices(env);
  }
}

/** The way to the backend where this Sylo runs (`Services.backendTransport`), for a backend client built outside the object; none at a home. */
export function backendFetchFor(env: Parameters<typeof servicesFor>[0]): typeof fetch | undefined {
  return whenOffered(servicesFor(env).backendTransport)?.fetch;
}

/** Why this place's own configuration stops the deploy, beside what `main.ts` asks of every deployment: only a standalone server's says anything. */
export function placeMisconfiguration(env: StandaloneEnv & SigningEnv & { readonly SYLO_ENV?: string | undefined }): string | undefined {
  return readDeployment(env.SYLO_ENV) === "standalone" ? standaloneMisconfiguration(env) : undefined;
}

/**
 * The header a passing health check names its warnings in, codes apart by commas, only when there is one: the answer itself stays `ok`. Not in
 * main.ts: workerd takes every named export of a Worker's entry for an entrypoint, and refuses to load one that is a string.
 */
export const WARNINGS_HEADER = "sylo-warnings";

/** What this place's health check warns of while it serves, as content-free codes: only a standalone server's says anything. */
export function placeWarnings(env: StandaloneEnv & { readonly SYLO_ENV?: string | undefined }): readonly string[] {
  return readDeployment(env.SYLO_ENV) === "standalone" ? standaloneWarnings(env) : [];
}
