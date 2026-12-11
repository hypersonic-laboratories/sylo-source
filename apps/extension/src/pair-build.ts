// Where this build of the extension finds your Sylo and the backend. They come from the build, never from the backend or a page (crypto objects
// spec, rule 54): a local build talks to this machine, a staging build to staging, a production build to production, and the build script writes the choice in.
import { type Endpoints, endpointsFor } from "../../app/src/core/config/endpoints.ts";
import { linkHostFor } from "../../app/src/core/pairing/backend.ts";

/** What `build.mjs` writes in: the environment and, where the environment's own defaults don't fit, the edge and backend addresses. */
export interface BuildChoice {
  readonly env: string;
  readonly edgeUrl?: string;
  readonly apiUrl?: string;
  /** The link host a QR's link names, where the environment's own (the pairing code spec, rule 8) is not the one to use. */
  readonly linkHost?: string;
  /** A development build only: the popup also names the backend and account the link joined. */
  readonly details?: boolean;
}

declare const __SYLO_BUILD__: BuildChoice | undefined;

export interface PairBuild {
  readonly endpoints: Endpoints;
  readonly linkHost: string | undefined;
}

/** The environment the build script wrote in. A worker the script did not build has none, and is never taken for a local build. */
export function buildChoice(): BuildChoice {
  if (typeof __SYLO_BUILD__ === "undefined" || __SYLO_BUILD__ === undefined) {
    throw new Error("this extension was not built with an environment: build it with --env local, staging or production");
  }
  return __SYLO_BUILD__;
}

/**
 * The build's endpoints and the link host its QR names: the environment's own (the pairing code spec, rule 8), unless the build was given another.
 * A staging build made with no `--link-host` once had none, and so showed a code and no QR; a local build has none by design and shows its code alone.
 */
export function pairBuild(choice: BuildChoice = buildChoice()): PairBuild {
  const endpoints = endpointsFor({ env: choice.env, edgeUrl: choice.edgeUrl, apiUrl: choice.apiUrl }, "web");
  return { endpoints, linkHost: choice.linkHost ?? linkHostFor(choice.env) };
}

/** An edge this build connects to, and the backend where a link to that edge renews its token and signs its session out. */
export interface OwnAddress {
  readonly edge: string;
  readonly api: string | undefined;
}

/**
 * The only addresses a kept link may name: the edge a pairing of this build writes (its `connectUrl`) with the build's backend, and in a development
 * build the edge of its own link file with that file's backend. Both come from the build's own package, never from storage. The build's comes first,
 * so a link file naming the same edge does not change where a pairing renews.
 */
export function ownAddresses(endpoints: Endpoints, devLink?: { readonly edge: string; readonly api?: string }): readonly OwnAddress[] {
  const own: OwnAddress = { edge: endpoints.connectUrl, api: endpoints.apiOrigin };
  return devLink === undefined ? [own] : [own, { edge: devLink.edge, api: devLink.api }];
}
