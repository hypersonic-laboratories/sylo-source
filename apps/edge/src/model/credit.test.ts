import { describe, expect, it, vi } from "vitest";
import { ErrorReports, PRODUCTION_GLITCHTIP_HOST, type SendFn } from "../errors.ts";
import type { LogFields } from "../log.ts";
import { alertRefusedCredit, CreditAlerts, type CreditEnv, DEFAULT_ALERT_USD, ModelCreditAlert, probeModelCredit } from "./credit.ts";
import type { FetchFn } from "./request.ts";

const KEY = "sk-or-v1-credit-probe-secret-key-0123456789";
const BASE = "https://openrouter.example.com/api/v1";
const env: CreditEnv = { MODEL_BASE_URL: `${BASE}/`, OPENROUTER_API_KEY: KEY };
const HOUR = 60 * 60_000;

interface Asked {
  readonly url: string;
  readonly headers: Headers;
  readonly init: RequestInit;
}

/** A provider that answers `/key` and `/credits` with the given bodies (`undefined` answers a 500), and records what it was asked. */
function provider(key: unknown, credits: unknown): { readonly send: FetchFn; readonly asked: Asked[] } {
  const asked: Asked[] = [];
  const send: FetchFn = async (url, init) => {
    asked.push({ url, headers: new Headers(init.headers), init });
    const body = url.endsWith("/key") ? key : credits;
    return body === undefined ? new Response("upstream trouble with sk-or-v1-from-the-body", { status: 500 }) : Response.json(body);
  };
  return { send, asked };
}

const keyBody = (limitRemaining: number | null): unknown => ({ data: { label: "sk-or-v1-abc...xyz", limit: 100, limit_remaining: limitRemaining, usage: 12 } });
const creditsBody = (total: number, used: number): unknown => ({ data: { total_credits: total, total_usage: used } });

/** What a probe wrote and told the tracker. */
function watched(): {
  readonly logged: { readonly event: string; readonly fields: LogFields }[];
  readonly told: string[];
  readonly deps: Parameters<typeof probeModelCredit>[3];
} {
  const logged: { event: string; fields: LogFields }[] = [];
  const told: string[] = [];
  return {
    logged,
    told,
    deps: {
      alerts: new CreditAlerts(),
      log: (event, fields) => logged.push({ event, fields }),
      reports: {
        report: (error, site, action) => {
          told.push(`${error instanceof ModelCreditAlert ? error.code : "?"}:${site}:${action}`);
          return undefined;
        },
      },
    },
  };
}

describe("the model credit probe", () => {
  it("calls a key with 3 dollars left low, tells the tracker once in an hour, and not again on the next probe", async () => {
    const { send } = provider(keyBody(3), creditsBody(5_000, 100));
    const { logged, told, deps } = watched();
    const first = await probeModelCredit(env, send, 0, deps);
    expect(first).toEqual({ outcome: "low", remainingUsd: 3, source: "key" });
    const second = await probeModelCredit(env, send, 5 * 60_000, deps);
    expect(second.outcome).toBe("low");
    expect(told).toEqual(["low:model.credit:low"]);
    // Logged on every probe, told once.
    expect(logged.map((each) => each.event)).toEqual(["model.credit", "model.credit"]);
    expect(logged[0]?.fields).toEqual({ outcome: "low", remaining_usd: 3, source: "key" });
    // An hour on, it is told again.
    await probeModelCredit(env, send, HOUR + 1, deps);
    expect(told).toEqual(["low:model.credit:low", "low:model.credit:low"]);
  });

  it("calls 40 cents out, and a different kind is its own alert", async () => {
    const { deps, told } = watched();
    expect((await probeModelCredit(env, provider(keyBody(0.4), creditsBody(5_000, 100)).send, 0, deps)).outcome).toBe("out");
    expect((await probeModelCredit(env, provider(keyBody(3), creditsBody(5_000, 100)).send, 1_000, deps)).outcome).toBe("low");
    expect(told).toEqual(["out:model.credit:out", "low:model.credit:low"]);
  });

  it("reads the account's credits less its usage when the key has no limit, and the smaller of the two when both are known", async () => {
    const { deps } = watched();
    expect(await probeModelCredit(env, provider(keyBody(null), creditsBody(5_700, 5_691.41)).send, 0, deps)).toEqual({
      outcome: "low",
      remainingUsd: 8.59,
      source: "account",
    });
    expect(await probeModelCredit(env, provider(keyBody(900), creditsBody(5_700, 5_691.41)).send, 0, deps)).toEqual({
      outcome: "low",
      remainingUsd: 8.59,
      source: "account",
    });
    expect(await probeModelCredit(env, provider(keyBody(40), creditsBody(5_700, 100)).send, 0, deps)).toEqual({
      outcome: "ok",
      remainingUsd: 40,
      source: "key",
    });
  });

  it("says nothing to the tracker while the credit is above the alert level, and honours MODEL_CREDIT_ALERT_USD", async () => {
    const { send } = provider(keyBody(DEFAULT_ALERT_USD), creditsBody(5_000, 100));
    const quiet = watched();
    expect((await probeModelCredit(env, send, 0, quiet.deps)).outcome).toBe("ok");
    expect(quiet.told).toEqual([]);
    const raised = watched();
    expect((await probeModelCredit({ ...env, MODEL_CREDIT_ALERT_USD: "100" }, send, 0, raised.deps)).outcome).toBe("low");
    expect(raised.told).toEqual(["low:model.credit:low"]);
  });

  it("is unknown, logs it, and tells nobody when the provider cannot be read", async () => {
    const { logged, told, deps } = watched();
    const reading = await probeModelCredit(env, provider(undefined, undefined).send, 0, deps);
    expect(reading).toEqual({ outcome: "unknown" });
    expect(told).toEqual([]);
    expect(logged[0]?.fields).toEqual({ outcome: "unknown" });
    const refusing: FetchFn = () => Promise.reject(new TypeError("Network connection lost."));
    expect(await probeModelCredit(env, refusing, 0, watched().deps)).toEqual({ outcome: "unknown" });
  });

  it("asks nothing where the model is not configured", async () => {
    const send = vi.fn<FetchFn>();
    expect(await probeModelCredit({}, send, 0, watched().deps)).toEqual({ outcome: "unknown" });
    expect(await probeModelCredit({ OPENROUTER_API_KEY: KEY }, send, 0, watched().deps)).toEqual({ outcome: "unknown" });
    expect(await probeModelCredit({ ...env, MODEL_BASE_URL: "http://openrouter.example.com/api/v1" }, send, 0, watched().deps)).toEqual({ outcome: "unknown" });
    expect(send).not.toHaveBeenCalled();
  });

  it("calls no host but the model endpoint's own, with the key in the Authorization header alone and no redirect followed", async () => {
    const { send, asked } = provider(keyBody(3), creditsBody(5_000, 100));
    await probeModelCredit(env, send, 0, watched().deps);
    expect(asked.map((each) => each.url).sort()).toEqual([`${BASE}/credits`, `${BASE}/key`]);
    for (const each of asked) {
      expect(new URL(each.url).host).toBe(new URL(BASE).host);
      expect(each.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect([...each.headers.keys()].sort()).toEqual(["accept", "authorization"]);
      expect(each.init.redirect).toBe("error");
      expect(each.init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("puts nothing of the key or of the provider's words in the log or in what the tracker is told", async () => {
    const { send } = provider(keyBody(3), creditsBody(5_000, 100));
    const { logged, deps } = watched();
    await probeModelCredit(env, send, 0, deps);
    await probeModelCredit(env, provider(undefined, undefined).send, 0, deps);
    expect(JSON.stringify(logged)).not.toMatch(/sk-or|credit-probe|secret|label|upstream trouble/);
    // The tracker, through its own transport: the event carries the class and the kind, never a number the provider said or the key.
    const sent: string[] = [];
    const send2: SendFn = async (_url, init) => {
      sent.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body instanceof Uint8Array ? init.body : undefined));
      return new Response("{}", { status: 200 });
    };
    const reports = new ErrorReports(
      { SYLO_ENV: "production", GLITCHTIP_DSN: `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7` },
      { waitUntil: () => undefined, send: send2 },
    );
    await probeModelCredit(env, provider(keyBody(3), creditsBody(5_000, 100)).send, 0, { alerts: new CreditAlerts(), log: () => undefined, reports });
    await reports.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("ModelCreditAlert");
    expect(sent[0]).toContain('"error_code":"low"');
    expect(sent[0]).not.toMatch(/sk-or|credit-probe|secret|5000|openrouter\.example/);
  });
});

describe("the reactive credit alert", () => {
  const dsn = `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`;

  it("tells the tracker once an hour that Sylo's account was refused payment, with nothing else in the event", async () => {
    const sent: string[] = [];
    const send: SendFn = async (_url, init) => {
      sent.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body instanceof Uint8Array ? init.body : undefined));
      return new Response("{}", { status: 200 });
    };
    const alerts = new CreditAlerts();
    const bindings = { SYLO_ENV: "production", GLITCHTIP_DSN: dsn };
    expect(alertRefusedCredit(bindings, 0, { alerts, send })).toBe(true);
    expect(alertRefusedCredit(bindings, 59 * 60_000, { alerts, send })).toBe(false);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toContain("ModelCreditAlert");
    expect(sent[0]).toContain('"error_code":"refused"');
    expect(sent[0]).not.toMatch(/sk-or|testkey@/);
    expect(alertRefusedCredit(bindings, HOUR, { alerts, send })).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });

  it("sends nothing where reporting is off", () => {
    const send = vi.fn<SendFn>();
    expect(alertRefusedCredit({ SYLO_ENV: "production" }, 0, { alerts: new CreditAlerts(), send })).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
