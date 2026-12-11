// `sylo hq` for the team's own accounts: HQ (the company dashboard) read and acted on from their own Sylo. Only an account the Worker secret
// `HQ_ACCOUNTS` lists has the namespace, reaching the real HQ with Sylo's Access service token (`HQ_ACCESS_CLIENT_ID`, `HQ_ACCESS_CLIENT_SECRET`) at
// `HQ_URL`; an account `HQ_FIXTURE_ACCOUNTS` lists (staging and locally only, the bench's users) reads a made-up company instead. Production refuses the
// fixture: a deployment that names it fails its health check, and the code ignores it there too; production's HQ_URL is production's HQ or nothing.
// Everyone else has no `hq` at all.
import { guardedFetch } from "@sylo/cli/guarded-fetch";
import { HQ_DEFAULT_URL, type HqLink, hqOverFetch } from "@sylo/cli/hq";
import type { HqFixture } from "@sylo/cli/hq-fixture";
import { PRODUCTION_HQ_ORIGIN } from "@sylo/protocol/deployments";
import { type Deployment, readDeployment } from "./env.ts";
import { readAdminConfig } from "./sparks.ts";

export interface HqEnv {
  readonly SYLO_ENV?: string;
  /** HQ's address, an https origin; `HQ_DEFAULT_URL` when unset. A var. */
  readonly HQ_URL?: string;
  /** Sylo's Access service token for HQ, its two halves. Worker secrets. */
  readonly HQ_ACCESS_CLIENT_ID?: string;
  readonly HQ_ACCESS_CLIENT_SECRET?: string;
  /** The accounts that reach the real HQ, as `ADMIN_ACCOUNTS` takes them (at most 16). A Worker secret. */
  readonly HQ_ACCOUNTS?: string;
  /** The accounts that read the made-up company instead, staging and locally only (the bench's users), as `ADMIN_ACCOUNTS` takes them. A Worker secret. */
  readonly HQ_FIXTURE_ACCOUNTS?: string;
}

/** Which HQ an account reads: the real one, the made-up company's, or none. */
export type HqKind = "real" | "fixture";

/** The deployments where the made-up company may answer: never production, a home or an unknown one. */
function takesFixture(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/** The deployments where the real HQ may be read: the edge's own, never a person's computer. */
function takesHq(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging" || deployment === "production";
}

function listed(list: string | undefined, deployment: Deployment, account: string): boolean {
  return readAdminConfig({ ADMIN_ACCOUNTS: list ?? "", SYLO_ENV: deployment }).accounts.has(account);
}

/** Sylo's way into the real HQ, or undefined when a part of it is missing or malformed. */
export function readHqConfig(env: HqEnv): { readonly url: string; readonly clientId: string; readonly clientSecret: string } | undefined {
  const url = (env.HQ_URL ?? HQ_DEFAULT_URL).trim();
  // Production sends Sylo's token to production's HQ alone, whatever HQ_URL says.
  if (readDeployment(env.SYLO_ENV) === "production" && url !== PRODUCTION_HQ_ORIGIN) {
    return undefined;
  }
  const clientId = env.HQ_ACCESS_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.HQ_ACCESS_CLIENT_SECRET?.trim() ?? "";
  const token = /^[A-Za-z0-9._-]{8,256}$/u;
  if (!/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/u.test(url) || !token.test(clientId) || !token.test(clientSecret)) {
    return undefined;
  }
  return { url, clientId, clientSecret };
}

/**
 * Which HQ this account reads here, or none. The made-up company wins over the real HQ for an account in both lists, so a bench user never reads real
 * data; the real HQ needs its token set. `account` is the account id as the object derives it (a dev user's id locally); undefined is nobody's.
 */
export function hqFor(env: HqEnv, account: string | undefined): HqKind | undefined {
  const deployment = readDeployment(env.SYLO_ENV);
  if (account === undefined || deployment === undefined) {
    return undefined;
  }
  if (takesFixture(deployment) && listed(env.HQ_FIXTURE_ACCOUNTS, deployment, account)) {
    return "fixture";
  }
  return takesHq(deployment) && listed(env.HQ_ACCOUNTS, deployment, account) && readHqConfig(env) !== undefined ? "real" : undefined;
}

/** Why HQ's settings stop the deploy, if they do: the fixture on production, accounts listed with no way into HQ, or an entry that names no account. */
export function hqMisconfiguration(env: HqEnv): string | undefined {
  const deployment = readDeployment(env.SYLO_ENV);
  if (deployment === "production" && env.HQ_FIXTURE_ACCOUNTS !== undefined) {
    return "hq_fixture_in_production";
  }
  if (deployment === "production" && env.HQ_URL !== undefined && env.HQ_URL.trim() !== PRODUCTION_HQ_ORIGIN) {
    return "hq_url_not_production";
  }
  const accounts = (env.HQ_ACCOUNTS ?? "").trim() !== "";
  if (accounts && readHqConfig(env) === undefined) {
    return "hq_unconfigured";
  }
  const skipped = [env.HQ_ACCOUNTS, env.HQ_FIXTURE_ACCOUNTS].some(
    (list) => readAdminConfig({ ADMIN_ACCOUNTS: list ?? "", SYLO_ENV: env.SYLO_ENV ?? "" }).skipped > 0,
  );
  return skipped ? "hq_accounts_invalid" : undefined;
}

/**
 * The link a turn, a task or an approved step of this account gets, or undefined for an account with no HQ. `fixture` is the object's own made-up company,
 * made when first needed, so the writes it keeps are this person's alone.
 */
export function hqLinkFor(env: HqEnv, account: string | undefined, fixture: () => HqFixture): HqLink | undefined {
  const kind = hqFor(env, account);
  if (kind === "fixture") {
    return fixture();
  }
  const config = kind === "real" ? readHqConfig(env) : undefined;
  if (config === undefined || account === undefined) {
    return undefined;
  }
  return hqOverFetch({ fetch: guardedFetch({ fetch: (url, init) => fetch(url, init), timeout: (ms) => AbortSignal.timeout(ms) }), ...config, account });
}
