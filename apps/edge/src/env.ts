import type { Environment } from "@sylo/crypto";

/**
 * Where this Worker runs: the `SYLO_ENV` var each wrangler environment sets, or `home`, a person's own computer running your Sylo in workerd
 * (apps/home), which answers every predicate here as an unknown deployment does but `requiresHostProof` and `isHome`: its records stay on that
 * computer, and what it offers follows its account's environment (`offersHandsTo`, `cryptoEnvironment`). Or `standalone`, a server a person runs
 * by themselves with no account of ours, which answers every predicate as production does, but has no jurisdiction, signs under the
 * environment its configuration names (`STANDALONE_ENVIRONMENT`, `cryptoEnvironment`) and takes no token issued before its start (`tokensIssuedFrom`).
 */
export type Deployment = "local" | "staging" | "production" | "home" | "standalone";

/** An unknown or missing value is no deployment, so everything that depends on one fails closed. */
export function readDeployment(value: string | undefined): Deployment | undefined {
  switch (value) {
    case "local":
    case "staging":
    case "production":
    case "home":
    case "standalone":
      return value;
    default:
      return undefined;
  }
}

/** A Cloudflare jurisdiction: a guarantee of where a Durable Object runs and stores, or where a bucket keeps its objects. */
export type Jurisdiction = "eu" | "us";

/**
 * The jurisdiction every Sylo of a deployment is created in, and the only place that chooses it: production's is the United States, staging's the
 * European Union, and an unknown deployment falls to the European Union as it always has. It is for good: the same name is another object in
 * another jurisdiction, with none of the first one's storage, so changing a deployment's answer here strands every Sylo it has. workerd has no
 * jurisdictions, so local dev, the tests, a home (a person's own computer, wherever it is) and a standalone server go without.
 */
export function syloJurisdiction(deployment: Deployment | undefined): Jurisdiction | undefined {
  switch (deployment) {
    case "local":
    case "home":
    case "standalone":
      return undefined;
    case "production":
      return "us";
    default:
      return "eu";
  }
}

/** The most accounts `US_SYLOS` names, as `DEBUG_ACCOUNTS` caps its own. */
const MAX_US_SYLOS = 16;

/**
 * The jurisdiction one Sylo is created in: its deployment's (`syloJurisdiction`), but on staging the United States' for an account `usSylos` names
 * (`US_SYLOS`, comma-separated account ids). Its browser box runs where the Sylo runs, so a bench account named there browses from the United States,
 * as production's Sylos do. Only staging reads the list: production and every other deployment keep their own answer whatever it says. The name is
 * `<account>.<slot>`, or a dev user's id; a Sylo moved by the list is another object, with none of the first one's storage, so an account is named
 * there only when it can start over, as a bench account does on every run.
 */
export function syloJurisdictionFor(deployment: Deployment | undefined, name: string, usSylos: string | undefined): Jurisdiction | undefined {
  const own = syloJurisdiction(deployment);
  if (deployment !== "staging" || usSylos === undefined) {
    return own;
  }
  const account = name.split(".", 1)[0] ?? "";
  const named = usSylos
    .split(",")
    .map((each) => each.trim())
    .filter((each) => each !== "")
    .slice(0, MAX_US_SYLOS);
  return account !== "" && named.includes(account) ? "us" : own;
}

/**
 * Dev tokens are taken only locally, where there may be no backend to sign in at. Staging signs in at its backend, so it takes session tokens
 * only, and production and any unknown deployment refuse dev tokens.
 */
export function acceptsDevTokens(deployment: Deployment | undefined): boolean {
  return deployment === "local";
}

/** The deployments whose backend issues session tokens, so the edge can't serve without the backend's public keys; a standalone server's among them. */
export function needsSessionKeys(deployment: Deployment | undefined): boolean {
  return deployment === "staging" || deployment === "production" || deployment === "standalone";
}

/** The variable a standalone server's start gives its edge: when its container started, in milliseconds since the epoch, as digits. */
export interface StartedEnv {
  readonly SERVER_STARTED?: string | null | undefined;
}

/** A start time as `SERVER_STARTED` holds one, or undefined for anything else: unset, null as workerd binds one given no value, or not a whole number. */
export function readStarted(value: string | null | undefined): number | undefined {
  const started = typeof value === "string" && /^[0-9]{1,16}$/.test(value) ? Number(value) : undefined;
  return started !== undefined && Number.isSafeInteger(started) ? started : undefined;
}

/**
 * The earliest issue time (`iat`) of a session or purge token this edge takes. A standalone server's list of who may sign in changes only when its container
 * starts again, so its edge takes no token issued before that start (`SERVER_STARTED`, which its image reads before its backend starts): a device holding one
 * renews it, and one whose session the start ended gets none. A start it can't read takes none at all, as its health check says (`server_start_invalid`).
 * Every other deployment answers 0, so a token of any age is taken as before, whatever is bound.
 */
export function tokensIssuedFrom(deployment: Deployment | undefined, env: StartedEnv): number {
  if (deployment !== "standalone") {
    return 0;
  }
  return readStarted(env.SERVER_STARTED) ?? Number.POSITIVE_INFINITY;
}

/**
 * The person's own folders and the uploads of any device (capability `drive_folders`) are served on staging and locally only, until the whole is
 * promoted: production, a home and an unknown deployment do not say them in `welcome.caps`, so their frames are `unknown_frame`.
 */
export function offersDriveMine(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/**
 * Ghost chat (capability `ghost`, client protocol rules 1127 to 1134) is offered on staging and locally, and only where a loop mode is in effect: production, a home and an unknown
 * deployment never say it and refuse its frames, whatever mode they run, until the whole is promoted.
 */
export function offersGhost(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/** Guest logins (capability `guest_view`, marked by the person's own full device) are read on staging, the dev environment (which runs as staging) and locally only: production, a home and an unknown deployment refuse them in code. */
export function offersGuests(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/**
 * Where one person's Sylo may put a sealed item into another's (the people spec, rule 36): locally and on staging. Production refuses the route in this
 * version, in code and not by a setting, and so does any deployment that isn't known; a person's own computer is asked through its relay, never here.
 */
export function offersPeerRoute(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/**
 * Where two people can have a chat (the chats spec, rule 4): locally and on staging. Production refuses every request of that spec, in code and not by a setting,
 * and so does a standalone server, a home and any deployment that isn't known.
 */
export function offersChats(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/**
 * Whether a Sylo refuses the route between two people's Sylos (the people spec, rule 36): production and any deployment that isn't known, in code. A Sylo on
 * the person's computer goes by its account's own environment (`HOME_ENVIRONMENT`), whose relay, which is edge code, refuses it the same way (the home spec,
 * rule 78).
 */
export function refusesPeerRoute(env: { readonly SYLO_ENV?: string | undefined; readonly HOME_ENVIRONMENT?: string | undefined }): boolean {
  const deployment = readDeployment(env.SYLO_ENV);
  return !offersPeerRoute(deployment === "home" ? readDeployment(env.HOME_ENVIRONMENT) : deployment);
}

/** The dev routes (`/dev/reset`, `/dev/error-check`) exist only where test data is all there is: never in production or an unknown deployment. */
export function offersDevRoutes(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/**
 * Plaintext storage holds test data only, so only local dev, whose dev users hold nothing else, takes it. Staging's Sylos, reached by session
 * tokens, are sealed; production and any unknown deployment refuse it.
 */
export function acceptsPlainStore(deployment: Deployment | undefined): boolean {
  return deployment === "local";
}

/**
 * Where device hosts connect. Production and a standalone server take one only once it proves, with a key its device holds, that it runs on a
 * device the bundle lists, and carry out a send or a delete only signed by that device (`requiresHostProof`); local and staging also link one on
 * trust. An unknown deployment takes none, and a home is asked through `offersHandsTo`, never here. This is the one switch that stops every host
 * of a cloud deployment, once deployed; a home runs its own copy of it, so its hands stop only with a home release the person installs.
 */
export function offersHands(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging" || deployment === "production" || deployment === "standalone";
}

/**
 * Whether this Sylo takes device hosts: where it runs, or at home the account's own environment (`HOME_ENVIRONMENT` of `signing`), so a home serving a
 * staging or a production account takes the computer's hands as that environment's cloud does, one switch for both. At home the only
 * way in is the runtime's loopback socket with the per-boot secret (device-host spec, rule 89), and every host must prove it runs on the home
 * device (`requiresHostProof`; rule 90).
 */
export function offersHandsTo(deployment: Deployment | undefined, signing: SigningEnv): boolean {
  if (deployment !== "home") {
    return offersHands(deployment);
  }
  const environment = cryptoEnvironment(deployment, signing);
  return environment !== undefined && offersHands(readDeployment(environment));
}

/**
 * Where a device host is taken only with a proof that it runs on a device the bundle lists, and its sends and deletes only signed by that device
 * (the client protocol, rules 972 to 977): production, a person's own computer, and any unknown deployment. Local and staging still link a host
 * of an older build on trust, and check a proof when one comes. Which deployments take hosts at all is `offersHands`.
 */
export function requiresHostProof(deployment: Deployment | undefined): boolean {
  return deployment !== "local" && deployment !== "staging";
}

/**
 * A browser's link is made on its first word only locally, where test data is all there is. Every other deployment links a browser only through
 * a grant the person gave, so a bearer alone never does.
 */
export function linksBrowsersOnFirstUse(deployment: Deployment | undefined): boolean {
  return deployment === "local";
}

/** The deployments whose Sylos are sealed and so can't serve without the backend: their chain comes from it, and their records go to it. */
export function needsBackend(deployment: Deployment | undefined): boolean {
  return deployment === "staging" || deployment === "production" || deployment === "standalone";
}

/**
 * Whether this deployment's error events may go to our own tracker (`errors.ts`): every deployment but a standalone server, which sends us nothing, so
 * its health is not ours to hear and a DSN of ours set there is refused.
 */
export function reportsToUs(deployment: Deployment | undefined): boolean {
  return deployment !== "standalone";
}

/** A person's own computer, where your Sylo's records live in its own storage and nothing of ours (a service key, a model key) is bound. */
export function isHome(deployment: Deployment | undefined): deployment is "home" {
  return deployment === "home";
}

/** The variables that name the environment a home or a standalone server signs under (`cryptoEnvironment`): the whole env is passed, never one value of it. */
export interface SigningEnv {
  readonly HOME_ENVIRONMENT?: string | undefined;
  /**
   * The environment a standalone server checks and signs everything under: unset (absent, null as workerd binds an unset variable, or empty), `production`,
   * which the apps in the stores sign as; `staging`, for tests with staging's builds. Anything else names none, so nothing signs or opens and the health
   * check fails. Read only where `SYLO_ENV` is `standalone`.
   */
  readonly STANDALONE_ENVIRONMENT?: string | null | undefined;
}

/**
 * The crypto core's environment for a deployment: its own, but at home the one of the account's backend, `HOME_ENVIRONMENT` (the app's channel),
 * since a home serves a staging or a production account, and on a standalone server `STANDALONE_ENVIRONMENT`'s. Undefined, so nothing signs or
 * opens, for an unknown deployment, a home without it, or a standalone server that names another. Never what the key-release key set follows.
 */
export function cryptoEnvironment(deployment: Deployment | undefined, signing: SigningEnv): Environment | undefined {
  if (deployment === "standalone") {
    return standaloneEnvironment(signing.STANDALONE_ENVIRONMENT);
  }
  if (deployment !== "home") {
    return deployment;
  }
  const named = signing.HOME_ENVIRONMENT;
  return named === "local" || named === "staging" || named === "production" ? named : undefined;
}

// `local` is never taken and `staging` is never the default: the crypto core takes dev devices under both, and only `production` refuses them.
function standaloneEnvironment(named: string | null | undefined): "production" | "staging" | undefined {
  if (named === undefined || named === null || named === "" || named === "production") {
    return "production";
  }
  return named === "staging" ? "staging" : undefined;
}
