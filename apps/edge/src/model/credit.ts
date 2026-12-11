// Whether Sylo's model account still has credit to pay for the turns: told to the error tracker before a person finds out. The model account is one OpenRouter
// key for every purpose, so when it runs dry every turn fails at once; the 2026-11-06 incident was found by a person, not by anything watching.
// Two ways to hear of it, both content-free (a count of dollars, never a key, an account id or a word the provider said):
//  - the probe, which asks the provider how much is left (`probeModelCredit`, run by the cron), and
//  - the refusal, which a call that was answered 402 reports as it ends (`alertRefusedCredit`, from `turn-host.ts`), so a deployment with no cron hears too.
import { ErrorReports, type ErrorsEnv, type SendFn } from "../errors.ts";
import { type Log, logEvent } from "../log.ts";
import { ModelConfigError, type ModelEnv, parseBaseUrl } from "./config.ts";
import type { FetchFn } from "./request.ts";

/** The bindings the probe reads: the model's own, and the dollars below which the tracker is told. */
export interface CreditEnv extends ModelEnv, ErrorsEnv {
  readonly MODEL_CREDIT_ALERT_USD?: string;
}

/** What the probe found: `low` is under the alert level, `out` is as good as none, `unknown` is that the provider could not be asked or did not say. */
export type CreditOutcome = "ok" | "low" | "out" | "unknown";

export interface CreditReading {
  readonly outcome: CreditOutcome;
  /** The smaller of what the key and the account have left, in dollars to the cent; absent when neither was read. */
  readonly remainingUsd?: number;
  /** Which figure it is: the key's own limit, or the account's credits less what they have used. */
  readonly source?: "key" | "account";
}

/** The dollars left under which the tracker hears of it, when `MODEL_CREDIT_ALERT_USD` names none: about a day of the staging deployment's turns. */
export const DEFAULT_ALERT_USD = 25;
/** At or under this the credit is out for practical purposes: one long turn costs more. */
export const OUT_USD = 0.5;
const PROBE_MS = 5_000;
/** The tracker hears of each kind at most once in this long from one isolate: a refused model fails every turn, and each would otherwise be an event. */
const ALERT_EVERY_MS = 60 * 60_000;

export type CreditAlertKind = "low" | "out" | "refused";

/** What the error tracker hears: the class name and its `code` tag, nothing else (the tracker drops the message). */
export class ModelCreditAlert extends Error {
  readonly code: CreditAlertKind;

  constructor(kind: CreditAlertKind) {
    super(`model credit ${kind}`);
    this.name = "ModelCreditAlert";
    this.code = kind;
  }
}

/** When each kind of alert was last sent from this isolate. Holds a time per kind and nothing of any person, so the isolate may share it. */
export class CreditAlerts {
  readonly #sent = new Map<CreditAlertKind, number>();

  /** Whether `kind` may be sent now; true also records it as sent. */
  take(kind: CreditAlertKind, now: number): boolean {
    const last = this.#sent.get(kind);
    if (last !== undefined && now - last < ALERT_EVERY_MS) {
      return false;
    }
    this.#sent.set(kind, now);
    return true;
  }
}

// biome-ignore lint/plugin: when each kind of credit alert last went out of this isolate, a time per kind and nothing of any person or key; sharing it is the point, since a refused account fails every object's turns at once and each would otherwise tell the tracker.
export const creditAlerts = new CreditAlerts();

interface Reports {
  report(error: unknown, site: "model.credit", action?: string): unknown;
}

export interface CreditDeps {
  readonly log?: Log;
  readonly reports?: Reports;
  readonly alerts?: CreditAlerts;
}

/**
 * Asks the model's provider how much credit is left, logs it (`model.credit`) and, when it is low or out, tells the error tracker once an hour. It asks the
 * model endpoint's own host (`MODEL_BASE_URL`) and no other, with the key in the Authorization header alone, and keeps no word of the answer but two numbers.
 */
export async function probeModelCredit(env: CreditEnv, send: FetchFn, now: number, deps: CreditDeps = {}): Promise<CreditReading> {
  const key = env.OPENROUTER_API_KEY;
  const base = baseOf(env);
  if (key === undefined || key === "" || base === undefined) {
    return { outcome: "unknown" };
  }
  const [fromKey, fromAccount] = await Promise.all([
    read(send, `${base}/key`, key).then((data) => numberOf(data, "limit_remaining")),
    read(send, `${base}/credits`, key).then((data) => {
      const total = numberOf(data, "total_credits");
      const used = numberOf(data, "total_usage");
      return total === undefined || used === undefined ? undefined : total - used;
    }),
  ]);
  const reading = judge(fromKey, fromAccount, alertLevel(env.MODEL_CREDIT_ALERT_USD));
  (deps.log ?? logEvent)("model.credit", {
    outcome: reading.outcome,
    ...(reading.remainingUsd === undefined ? {} : { remaining_usd: reading.remainingUsd }),
    ...(reading.source === undefined ? {} : { source: reading.source }),
  });
  if (reading.outcome === "low" || reading.outcome === "out") {
    alertCredit(deps.reports ?? new ErrorReports(env, { waitUntil: ignore }), reading.outcome, now, deps.alerts);
  }
  return reading;
}

/**
 * A call to Sylo's model ended in HTTP 402 (or fell back from one): tells the error tracker once an hour from this isolate. What a deployment with no cron
 * hears the credit's end by. `send` is the tracker's transport, which only a test names.
 */
export function alertRefusedCredit(env: ErrorsEnv, now: number, options: { readonly alerts?: CreditAlerts; readonly send?: SendFn } = {}): boolean {
  const alerts = options.alerts ?? creditAlerts;
  if (!alerts.take("refused", now)) {
    return false;
  }
  const reports = new ErrorReports(env, { waitUntil: ignore, ...(options.send === undefined ? {} : { send: options.send }) });
  reports.report(new ModelCreditAlert("refused"), "model.credit", "refused");
  return true;
}

/** Tells the error tracker `kind` unless it was told within the hour; whether it was sent. */
export function alertCredit(reports: Reports, kind: CreditAlertKind, now: number, alerts: CreditAlerts = creditAlerts): boolean {
  if (!alerts.take(kind, now)) {
    return false;
  }
  reports.report(new ModelCreditAlert(kind), "model.credit", kind);
  return true;
}

// A send nobody waits for: the transport's failure must not fail what called it (the isolate keeps the request until the object or the cron ends).
function ignore(promise: Promise<unknown>): void {
  promise.catch(() => undefined);
}

function baseOf(env: CreditEnv): string | undefined {
  if (env.MODEL_BASE_URL === undefined || env.MODEL_BASE_URL === "") {
    return undefined;
  }
  try {
    return parseBaseUrl(env.MODEL_BASE_URL);
  } catch (error) {
    if (error instanceof ModelConfigError) {
      return undefined;
    }
    throw error;
  }
}

function alertLevel(value: string | undefined): number {
  const level = value === undefined || value.trim() === "" ? Number.NaN : Number(value);
  return Number.isFinite(level) && level > 0 ? level : DEFAULT_ALERT_USD;
}

function judge(fromKey: number | undefined, fromAccount: number | undefined, level: number): CreditReading {
  if (fromKey === undefined && fromAccount === undefined) {
    return { outcome: "unknown" };
  }
  // A key with no limit says null: then only the account's figure is the bound. With both, whichever is smaller is what the next call can spend.
  const source = fromAccount === undefined || (fromKey !== undefined && fromKey <= fromAccount) ? "key" : "account";
  const remaining = source === "key" ? fromKey : fromAccount;
  if (remaining === undefined) {
    return { outcome: "unknown" };
  }
  let outcome: CreditOutcome = "ok";
  if (remaining <= OUT_USD) {
    outcome = "out";
  } else if (remaining < level) {
    outcome = "low";
  }
  return { outcome, remainingUsd: Math.round(remaining * 100) / 100, source };
}

/** One GET of the provider's JSON; undefined for anything but a 200 with an object under `data`. Nothing of a failure is kept. */
async function read(send: FetchFn, url: string, key: string): Promise<Record<string, unknown> | undefined> {
  try {
    // "error": the key never follows a redirect to another host.
    const response = await send(url, {
      method: "GET",
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const body: unknown = await response.json();
    const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function numberOf(data: Record<string, unknown> | undefined, name: string): number | undefined {
  const value = data?.[name];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
