// Where the key page lives, and which app may frame it and talk to it (crypto objects rule 249; backend API rule 147). Production's and
// staging's are fixed by the spec and taken from no request; a preview or local deployment names its own in its build's vars.
import {
  PRODUCTION_APP_ORIGIN,
  PRODUCTION_BACKEND,
  PRODUCTION_EDGE_ORIGIN,
  PRODUCTION_HQ_ORIGIN,
  PRODUCTION_KEY_PAGE,
  PRODUCTION_PASSKEY_DOMAIN,
  STAGING_APP_ORIGIN,
  STAGING_EDGE_ORIGIN,
  STAGING_KEY_PAGE,
  STAGING_PASSKEY_DOMAIN,
} from "@sylo/protocol/deployments";

/** The origins of one deployment: the key page's, its relying party id, the app's, and HQ's where it has one. */
export interface Origins {
  readonly keyPage: string;
  readonly rpId: string;
  readonly app: string;
  /** The backend's and the edge's origins, which the page calls itself (the join's relay, the device's routes): the app's origin sees none of it. */
  readonly api: string;
  readonly edge: string;
  /** HQ's origin, which frames the app and so is an ancestor of the page's frame there: production's and staging's alone, from the deployment
   * table (one HQ serves both); a preview or local deployment has none. */
  readonly hq?: string | undefined;
}

/** The two environments the spec fixes (crypto objects rule 249's table). Production names the backend and the edge it calls; staging names its
 * edge, and its backend's address is the app's own build setting (a generated host, never in the repository), so it comes in `API_ORIGIN`. */
export const FIXED: Readonly<Record<"production" | "staging", Omit<Origins, "api"> & { readonly api?: string }>> = {
  production: {
    keyPage: PRODUCTION_KEY_PAGE,
    rpId: PRODUCTION_PASSKEY_DOMAIN,
    app: PRODUCTION_APP_ORIGIN,
    api: PRODUCTION_BACKEND,
    edge: PRODUCTION_EDGE_ORIGIN,
    hq: PRODUCTION_HQ_ORIGIN,
  },
  staging: { keyPage: STAGING_KEY_PAGE, rpId: STAGING_PASSKEY_DOMAIN, app: STAGING_APP_ORIGIN, edge: STAGING_EDGE_ORIGIN, hq: PRODUCTION_HQ_ORIGIN },
};

/** The built files, as the Worker's assets binding serves them (wrangler.jsonc). */
export interface Assets {
  fetch(request: Request): Promise<Response>;
}

/** The Worker's vars: `ENVIRONMENT`; for `staging` the backend's origin; for `preview` and `local` the five origins; and its assets binding. */
export interface KeysEnv {
  readonly ENVIRONMENT?: string | undefined;
  readonly KEY_PAGE_ORIGIN?: string | undefined;
  readonly APP_ORIGIN?: string | undefined;
  readonly API_ORIGIN?: string | undefined;
  readonly EDGE_ORIGIN?: string | undefined;
  readonly ASSETS?: Assets | undefined;
}

/** Whether `text` is an origin alone, as `URL` writes one: `https`, or for `local` alone `http://localhost` with a port. */
function isOrigin(text: string | undefined, local: boolean): text is string {
  if (text === undefined) {
    return false;
  }
  try {
    const url = new URL(text);
    const allowed = url.protocol === "https:" || (local && url.protocol === "http:" && url.hostname === "localhost");
    return allowed && url.origin === text;
  } catch {
    return false;
  }
}

/** Where a deployment's key page is and which app frames it: all a release is signed for, so the release tool needs no backend or edge. */
export type Sites = Pick<Origins, "keyPage" | "rpId" | "app">;

/** The deployment's key page and app (its sites), or undefined when its vars don't name them. `staging` and `production` are the spec's own. */
export function readDeployment(env: KeysEnv): Sites | undefined {
  const environment = env.ENVIRONMENT;
  if (environment === "production" || environment === "staging") {
    const { keyPage, rpId, app } = FIXED[environment];
    return { keyPage, rpId, app };
  }
  if (environment !== "preview" && environment !== "local") {
    return undefined;
  }
  const local = environment === "local";
  if (!isOrigin(env.KEY_PAGE_ORIGIN, local) || !isOrigin(env.APP_ORIGIN, local) || env.KEY_PAGE_ORIGIN === env.APP_ORIGIN) {
    return undefined;
  }
  return { keyPage: env.KEY_PAGE_ORIGIN, rpId: new URL(env.KEY_PAGE_ORIGIN).hostname, app: env.APP_ORIGIN };
}

/** The deployment's origins, or undefined when its vars don't name them: the Worker then serves nothing but a 503. */
export function readOrigins(env: KeysEnv): Origins | undefined {
  const deployment = readDeployment(env);
  if (deployment === undefined) {
    return undefined;
  }
  const environment = env.ENVIRONMENT;
  if (environment === "production") {
    return FIXED.production as Origins;
  }
  const local = environment === "local";
  if (!isOrigin(env.API_ORIGIN, local)) {
    return undefined;
  }
  if (environment === "staging") {
    return { ...FIXED.staging, api: env.API_ORIGIN };
  }
  return isOrigin(env.EDGE_ORIGIN, local) ? { ...deployment, api: env.API_ORIGIN, edge: env.EDGE_ORIGIN } : undefined;
}
