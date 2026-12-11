// Uncensored mode's one boundary. `uncensoredConfig` is the only constructor of an uncensored `ModelConfig`: it checks every gate, in order, and a failure is a
// typed refusal a device turns into its sheet. Nothing else names `UNCENSORED_MODEL_ID` or the provider's address (`tools/src/paid-calls.test.ts`).
// The model writes the replies and calls the tools of a side chat the person fixed to Uncensored; the judges, embeddings, transcription, search and pictures stay
// on Sylo's own models and providers.
import { UNCENSORED_TERMS_SINCE, type UncensoredRefusal } from "@sylo/protocol/client/uncensored";
import { cryptoEnvironment, readDeployment } from "../env.ts";
import { ModelConfig, ModelConfigError } from "./config.ts";
import type { DayCapStore } from "./day-cap.ts";
import type { ChatRequestBody } from "./request.ts";
import type { SpendGuard } from "./spend.ts";
import { contractFor, type ZdrContract } from "./zdr-contracts.ts";

/** OpenUncensored's own address, fixed here: never one a device or a record names. */
export const UNCENSORED_BASE_URL = "https://api.openuncensored.com/v1";

/** The model the route was verified against, and the price it is booked at when the provider reports no cost (USD per million tokens; OpenUncensored list, 2026-12-03). */
export const UNCENSORED_MODEL = "deepseek-v4.1-flash-1017-uncensored";
export interface ModelPrice {
  readonly model: string;
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
}
export const UNCENSORED_PRICE: ModelPrice = Object.freeze({
  model: UNCENSORED_MODEL,
  inputUsdPerMillion: 0.28,
  outputUsdPerMillion: 1.12,
  cachedInputUsdPerMillion: 0.007,
});

/** The most the Uncensored model's own calls may cost in a UTC day, over the account's ceiling (a first number, to be set from a week of dev use). */
export const UNCENSORED_DAY_CAP_USD = 2;

/** What a call cost at `price`: tokens times the pinned rates, to a millionth of a dollar. */
export function priceUsd(
  price: ModelPrice,
  tokens: { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number; readonly output: number },
): number {
  const usd =
    ((Math.max(0, tokens.input) + Math.max(0, tokens.cacheWrite)) * price.inputUsdPerMillion +
      Math.max(0, tokens.cacheRead) * price.cachedInputUsdPerMillion +
      Math.max(0, tokens.output) * price.outputUsdPerMillion) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

export interface UncensoredEnv {
  readonly SYLO_ENV?: string | undefined;
  readonly HOME_ENVIRONMENT?: string | undefined;
  readonly UNCENSORED_MODEL_ID?: string | undefined;
  readonly UNCENSORED_API_KEY?: string | undefined;
  /** Accounts that may use Uncensored while the pinned contract list has no entry or the minors guard is undecided, comma separated, by account id. Read on staging and local only. */
  readonly UNCENSORED_DEV_ACCOUNTS?: string | undefined;
  /** Countries Uncensored is allowed in, comma separated ISO codes; unset, none (the United States only until counsel clears another). */
  readonly UNCENSORED_REGIONS?: string | undefined;
}

/** What the account holds: the record its device wrote, the switch, and whether the loop mode in effect is one that carries Uncensored (the lab family). */
export interface UncensoredAccount {
  /** The account's id as `UNCENSORED_DEV_ACCOUNTS` names it, or undefined when the Sylo is not an account's (it then reaches nothing). */
  readonly id: string | undefined;
  readonly modeCarriesIt: boolean;
  readonly on: boolean;
  readonly accepted: { readonly termsVersion: string; readonly at: number } | undefined;
}

/** Where the turn came from: the device's `hello.client` and the request's country, when known. */
export interface UncensoredConnection {
  readonly store: boolean;
  readonly country: string | undefined;
}

export type UncensoredAnswer = { readonly ok: true; readonly config: ModelConfig } | { readonly ok: false; readonly refused: UncensoredRefusal };

/**
 * Whether the minors guard (spec section 10) is decided and built. It is not: until it is, Uncensored reaches only the accounts `UNCENSORED_DEV_ACCOUNTS` names,
 * whatever the contract list says, and flipping this is the change that builds the guard, never an environment variable.
 */
export const MINORS_GUARD_DECIDED = false;

// A pilot is an instance of this class, which only `reachFor` makes: a copy of one (a spread, JSON) is a plain contract and `postChatRequest` refuses it.
class PilotContract implements ZdrContract {
  readonly provider = "openuncensored" as const;
  readonly signedOn = "unconfirmed";
  readonly reference = "dev pilot";
  readonly model: string;
  constructor(model: string) {
    this.model = model;
    Object.freeze(this);
  }
}

/** Whether `contract` is the stand-in `reachFor` makes for a listed dev account while no signed commitment is on the list. `postChatRequest` accepts it; nothing else can make one. */
export function isPilotContract(contract: ZdrContract): boolean {
  return contract instanceof PilotContract;
}

/** Whether `UNCENSORED_DEV_ACCOUNTS` names `id`. */
export function devListed(env: UncensoredEnv, id: string | undefined): boolean {
  // "*" names every account the deployment has: the personal dev environment (tools/src/dev-env/config.ts) and staging set it; production never does (tools/src/uncensored-production.test.ts).
  return id !== undefined && id !== "" && (env.UNCENSORED_DEV_ACCOUNTS ?? "").split(",").some((each) => each.trim() === id || each.trim() === "*");
}

/**
 * What lets `id` reach the model at all: the pinned contract for it, and, for a listed dev account only, a pilot stand-in where there is none (its retention is not
 * yet confirmed: the Settings line says so). An account that is not listed reaches nothing while the minors guard is undecided, and nothing without a contract.
 */
function reachFor(env: UncensoredEnv, model: string, id: string | undefined): { readonly contract: ZdrContract; readonly confirmed: boolean } | undefined {
  const dev = devListed(env, id);
  const signed = contractFor("openuncensored", model);
  if (signed !== undefined) {
    return dev || MINORS_GUARD_DECIDED ? { contract: signed, confirmed: true } : undefined;
  }
  // The pilot is for the one model the route was verified against, never another id an environment names.
  if (!dev || model !== UNCENSORED_MODEL) {
    return undefined;
  }
  return { contract: new PilotContract(model), confirmed: false };
}

/**
 * Whether the place offers Uncensored to this account at all, before a device is asked: a lab-family mode, on staging or local only (production and every unknown
 * deployment refuse), the model and key set, and `reachFor` the account. The control exists where this holds and nowhere else.
 */
export function uncensoredOffered(env: UncensoredEnv, modeCarriesIt: boolean, accountId: string | undefined): boolean {
  const environment = cryptoEnvironment(readDeployment(env.SYLO_ENV), env.HOME_ENVIRONMENT);
  if (!modeCarriesIt || (environment !== "staging" && environment !== "local")) {
    return false;
  }
  const model = env.UNCENSORED_MODEL_ID;
  return model !== undefined && model !== "" && (env.UNCENSORED_API_KEY ?? "") !== "" && reachFor(env, model, accountId) !== undefined;
}

/** Whether the retention behind what `uncensoredOffered` offers is a written commitment (false for a dev pilot): the Settings line says so when it is not. */
export function retentionConfirmed(env: UncensoredEnv): boolean {
  return env.UNCENSORED_MODEL_ID !== undefined && contractFor("openuncensored", env.UNCENSORED_MODEL_ID) !== undefined;
}

/** Whether `country` is on the list the deployment names. Unknown never is. */
export function regionAllowed(env: UncensoredEnv, country: string | undefined): boolean {
  if (country === undefined || !/^[A-Za-z]{2}$/u.test(country)) {
    return false;
  }
  const listed = (env.UNCENSORED_REGIONS ?? "").split(",").map((each) => each.trim().toUpperCase());
  return listed.includes(country.toUpperCase());
}

/** Whether a recorded acceptance still opens the gate: its terms version is no older than the last change to a section the checkbox names. */
export function acceptanceCurrent(accepted: UncensoredAccount["accepted"]): boolean {
  return accepted !== undefined && accepted.termsVersion >= UNCENSORED_TERMS_SINCE;
}

/**
 * The one place a guard on the person's words and the model's replies plugs in (spec section 10, undecided: none is built, so it fails closed). It hands back the
 * config for a dev account and nothing for any other account until `MINORS_GUARD_DECIDED`; `uncensored-config.test.ts` pins that it is called, so it cannot be removed
 * unnoticed.
 */
export function minorsGuardSeam(config: ModelConfig, devAccount: boolean): ModelConfig | undefined {
  return devAccount || MINORS_GUARD_DECIDED ? config : undefined;
}

/** The gates that follow the place's: the acceptance, its section, the switch, the client and the region, in the order the edge tells them (rule 1139). */
function accountRefusal(env: UncensoredEnv, account: UncensoredAccount, connection: UncensoredConnection): UncensoredRefusal | undefined {
  if (account.accepted === undefined) {
    return "not_accepted";
  }
  if (!acceptanceCurrent(account.accepted)) {
    return "stale_terms";
  }
  if (!account.on) {
    return "off";
  }
  if (connection.store) {
    return "client";
  }
  return devListed(env, account.id) || regionAllowed(env, connection.country) ? undefined : "region";
}

/**
 * The only constructor of an uncensored `ModelConfig`. Checks, in order: lab-family mode and not production; the pair on `zdr-contracts.ts`; the acceptance record,
 * current for the section; the setting; the client is not a store build; the region. Any failure is a typed refusal, and nothing is built.
 */
export function uncensoredConfig(env: UncensoredEnv, account: UncensoredAccount, connection: UncensoredConnection): UncensoredAnswer {
  const environment = cryptoEnvironment(readDeployment(env.SYLO_ENV), env.HOME_ENVIRONMENT);
  if (!account.modeCarriesIt || (environment !== "staging" && environment !== "local")) {
    return { ok: false, refused: "not_here" };
  }
  const model = env.UNCENSORED_MODEL_ID;
  const apiKey = env.UNCENSORED_API_KEY;
  const reach = model === undefined || model === "" ? undefined : reachFor(env, model, account.id);
  if (model === undefined || reach === undefined || apiKey === undefined || apiKey === "") {
    return { ok: false, refused: "not_here" };
  }
  const contract = reach.contract;
  const refused = accountRefusal(env, account, connection);
  if (refused !== undefined) {
    return { ok: false, refused };
  }
  try {
    const config = new ModelConfig({
      model,
      baseUrl: UNCENSORED_BASE_URL,
      apiKey,
      purpose: "uncensored",
      modelBinding: "UNCENSORED_MODEL_ID",
      contract,
      ...pricedFor(model),
    });
    const guarded = minorsGuardSeam(config, devListed(env, account.id));
    return guarded === undefined ? { ok: false, refused: "not_here" } : { ok: true, config: guarded };
  } catch (error) {
    if (error instanceof ModelConfigError) {
      return { ok: false, refused: "unavailable" };
    }
    throw error;
  }
}

// A model other than the one the price was read for is booked at the dearer of the models we run (`unpricedUsd`) until someone pins its own price.
function pricedFor(model: string): { readonly price?: ModelPrice } {
  return model === UNCENSORED_PRICE.model ? { price: UNCENSORED_PRICE } : {};
}

/**
 * The request as OpenUncensored reads it: OpenAI-compatible and nothing of OpenRouter's routing, so the only instructions the model has are Sylo's. The one call that may carry it is `postChatRequest` on a config that holds a contract.
 */
export function openUncensoredBody(body: ChatRequestBody): unknown {
  const { provider: _routing, models: _models, reasoning: _effort, ...kept } = body;
  return kept;
}

/** What `Services.uncensored` is: the boundary itself, so feature code asks the place for it and never imports it from where it runs. */
export interface UncensoredBoundary {
  readonly config: typeof uncensoredConfig;
  readonly offered: typeof uncensoredOffered;
  readonly retentionConfirmed: typeof retentionConfirmed;
}
export const UNCENSORED_BOUNDARY: UncensoredBoundary = Object.freeze({ config: uncensoredConfig, offered: uncensoredOffered, retentionConfirmed });

/**
 * The Uncensored model's own day, in dollars, on top of the account's ceiling: counted in the object's storage so an eviction does not reset it. The rail's "feature cap"
 * is never lifted.
 */
export function withUncensoredDay(guard: SpendGuard, store: DayCapStore, now: () => number = Date.now, capUsd: number = UNCENSORED_DAY_CAP_USD): SpendGuard {
  const key = "uncensored:day";
  const used = (): number => {
    const held = store.get(key);
    const today = new Date(now()).toISOString().slice(0, 10);
    if (
      typeof held === "object" &&
      held !== null &&
      "day" in held &&
      "usd" in held &&
      held.day === today &&
      typeof held.usd === "number" &&
      Number.isFinite(held.usd)
    ) {
      return Math.max(0, held.usd);
    }
    return 0;
  };
  const room = (): boolean => used() < capUsd;
  return {
    ...(guard.category === undefined ? {} : { category: guard.category }),
    allows: () => room() && guard.allows(),
    ...(guard.allowsOwn === undefined ? {} : { allowsOwn: () => room() && (guard.allowsOwn?.() ?? true) }),
    ...(guard.begin === undefined ? {} : { begin: () => (room() ? guard.begin?.() : undefined) }),
    ...(guard.stops === undefined ? {} : { stops: () => (room() ? guard.stops?.() : undefined) }),
    record: (usd, calls) => {
      guard.record(usd, calls);
      if (Number.isFinite(usd) && usd > 0) {
        store.put(key, { day: new Date(now()).toISOString().slice(0, 10), usd: used() + usd });
      }
    },
  };
}
