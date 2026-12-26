// The one place that asks where this Sylo runs in order to pick its services.
import type { CompiledModule } from "@sylo/crypto";
import type { Chat } from "../chat/chat-object.ts";
import type { ChatEnv } from "../chat/chat-stub.ts";
import { offersChats, readDeployment, type SigningEnv } from "../env.ts";
import type { ReportsEnv } from "../errors.ts";
import type { HomeGatewayEnv } from "../model/home-gateway.ts";
import type { LocalEnv } from "../model/local.ts";
import { serverLimits } from "./address-limits.ts";
import { type CloudServicesEnv, cloudServices } from "./cloud.ts";
import { type HomeImagesEnv, homeServices } from "./home.ts";
import type { SyloOf } from "./peers.ts";
import { notHere, type ServerIdentity, type Service, type Services, type SourceLimits, whenOffered } from "./services.ts";
import { type StandaloneEnv, standaloneIdentity, standaloneMisconfiguration, standaloneServices, standaloneWarnings } from "./standalone.ts";

export function servicesFor(
  env: CloudServicesEnv &
    LocalEnv &
    HomeImagesEnv &
    HomeGatewayEnv &
    ReportsEnv &
    StandaloneEnv &
    SigningEnv & { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined },
  sylo?: SyloOf,
): Services {
  switch (readDeployment(env.SYLO_ENV)) {
    case "home":
      return homeServices(env);
    case "standalone":
      return standaloneServices(env);
    default:
      return cloudServices(env, sylo);
  }
}

/** The way to the backend where this Sylo runs (`Services.backendTransport`), for a backend client built outside the object; none at a home. */
export function backendFetchFor(env: Parameters<typeof servicesFor>[0]): typeof fetch | undefined {
  return whenOffered(servicesFor(env).backendTransport)?.fetch;
}

/**
 * This place's own identity (`Services.serverIdentity`), for what the Worker serves outside any one Sylo: the proof's route and the crypto instance a
 * request makes. Picked here alone, without the rest of the place's services, which say what they lack as each Sylo starts.
 */
export function serverIdentityFor(env: StandaloneEnv & SigningEnv & { readonly SYLO_ENV?: string | undefined }): Service<ServerIdentity> {
  switch (readDeployment(env.SYLO_ENV)) {
    case "home":
      return notHere("home");
    case "standalone":
      return standaloneIdentity(env);
    default:
      return notHere("cloud");
  }
}

/**
 * This place's own count per source on the Worker's routes that take no credential (`Services.sourceLimits`), picked alone as its identity is: those
 * routes are served outside any one Sylo.
 */
export function sourceLimitsFor(env: { readonly SYLO_ENV?: string | undefined }): Service<SourceLimits> {
  switch (readDeployment(env.SYLO_ENV)) {
    case "home":
      return notHere("home");
    case "standalone":
      return serverLimits();
    default:
      return notHere("cloud");
  }
}

/** The objects of chats between two people, where this place offers chats (`offersChats`) and binds them; nothing anywhere else (the chats spec, rule 4). */
export function chatsFor(env: ChatEnv & { readonly SYLO_ENV?: string | undefined }): DurableObjectNamespace<Chat> | undefined {
  return offersChats(readDeployment(env.SYLO_ENV)) ? env.CHAT : undefined;
}

/** Why this place's own configuration stops the deploy, beside what `main.ts` asks of every deployment: only a standalone server's says anything. */
export function placeMisconfiguration(
  env: StandaloneEnv & SigningEnv & { readonly SYLO_ENV?: string | undefined },
  module: CompiledModule,
): string | undefined {
  return readDeployment(env.SYLO_ENV) === "standalone" ? standaloneMisconfiguration(env, module) : undefined;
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
