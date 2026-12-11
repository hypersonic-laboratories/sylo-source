import type { Environment } from "@sylo/crypto";

/**
 * Where this Worker runs: the `SYLO_ENV` var each wrangler environment sets, or `home`, a person's own computer running your Sylo in workerd
 * (apps/home), which answers every predicate here as an unknown deployment does but `requiresHostProof` and `isHome`: its records stay on that
 * computer, and what it offers follows its account's environment (`offersHandsTo`, `cryptoEnvironment`).
 */
export type Deployment = "local" | "staging" | "production" | "home";

/** An unknown or missing value is no deployment, so everything that depends on one fails closed. */
export function readDeployment(value: string | undefined): Deployment | undefined {
  switch (value) {
    case "local":
    case "staging":
    case "production":
    case "home":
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
 * jurisdictions, so local dev, the tests and a home (a person's own computer, wherever it is) go without.
 */
export function syloJurisdiction(deployment: Deployment | undefined): Jurisdiction | undefined {
  switch (deployment) {
    case "local":
    case "home":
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

/** The deployments whose backend issues session tokens, so the edge can't serve without the backend's public keys. */
export function needsSessionKeys(deployment: Deployment | undefined): boolean {
  return deployment === "staging" || deployment === "production";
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
 * Where device hosts connect. Production takes one only once it proves, with a key its device holds, that it runs on a device the bundle lists,
 * and carries out a send or a delete only signed by that device (`requiresHostProof`); local and staging also link one on trust. An unknown
 * deployment takes none, and a home is asked through `offersHandsTo`, never here. This is the one switch that stops every host of a cloud
 * deployment, once deployed; a home runs its own copy of it, so its hands stop only with a home release the person installs.
 */
export function offersHands(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging" || deployment === "production";
}

/**
 * Whether this Sylo takes device hosts: where it runs, or at home the account's own environment (`HOME_ENVIRONMENT`), so a home serving a
 * staging or a production account takes the computer's hands as that environment's cloud does, one switch for both. At home the only
 * way in is the runtime's loopback socket with the per-boot secret (device-host spec, rule 89), and every host must prove it runs on the home
 * device (`requiresHostProof`; rule 90).
 */
export function offersHandsTo(deployment: Deployment | undefined, homeEnvironment: string | undefined): boolean {
  if (deployment !== "home") {
    return offersHands(deployment);
  }
  const environment = cryptoEnvironment(deployment, homeEnvironment);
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
  return deployment === "staging" || deployment === "production";
}

/** A person's own computer, where your Sylo's records live in its own storage and nothing of ours (a service key, a model key) is bound. */
export function isHome(deployment: Deployment | undefined): deployment is "home" {
  return deployment === "home";
}

/**
 * The crypto core's environment for a deployment: its own, but at home the one of the account's backend, `HOME_ENVIRONMENT` (the app's channel),
 * since a home serves a staging or a production account. Undefined, so nothing signs or opens, for an unknown deployment or a home without it.
 */
export function cryptoEnvironment(deployment: Deployment | undefined, homeEnvironment: string | undefined): Environment | undefined {
  if (deployment !== "home") {
    return deployment;
  }
  return homeEnvironment === "local" || homeEnvironment === "staging" || homeEnvironment === "production" ? homeEnvironment : undefined;
}
