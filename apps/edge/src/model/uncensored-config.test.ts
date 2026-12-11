// Uncensored mode's one boundary: every gate of `uncensoredConfig` is removed in turn and a case fails, the pinned contract list has no entry yet (so the feature is
// `notHere` whatever the environment says), the price is pinned beside the model id, the Venice body carries nothing of OpenRouter's, and the seam where a guard on the
// person's words would plug in is called on the turn path.
import { UNCENSORED_TERMS_SINCE } from "@sylo/protocol/client/uncensored";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildChatRequest, postChatRequest } from "./request.ts";
import * as uncensored from "./uncensored.ts";
import {
  devListed,
  MINORS_GUARD_DECIDED,
  openUncensoredBody,
  priceUsd,
  regionAllowed,
  retentionConfirmed,
  UNCENSORED_BASE_URL,
  UNCENSORED_MODEL,
  UNCENSORED_PRICE,
  type UncensoredAccount,
  type UncensoredConnection,
  type UncensoredEnv,
  uncensoredConfig,
  uncensoredOffered,
  withUncensoredDay,
} from "./uncensored.ts";
import { ZDR_CONTRACTS } from "./zdr-contracts.ts";

// A contract list with the one pair on it: the real list is empty until a signed letter is recorded (below).
const hold = vi.hoisted(() => ({ on: false as boolean }));
vi.mock("./zdr-contracts.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./zdr-contracts.ts")>();
  return {
    ...real,
    contractFor: (provider: "openuncensored", model: string) =>
      hold.on && provider === "openuncensored" && model === "deepseek-v4.1-flash-1017-uncensored"
        ? { provider, model, signedOn: "2026-12-01", reference: "test" }
        : real.contractFor(provider, model),
  };
});
const listed = (on: boolean): Promise<void> => {
  hold.on = on;
  return Promise.resolve();
};

const ENV: UncensoredEnv = {
  SYLO_ENV: "staging",
  UNCENSORED_MODEL_ID: UNCENSORED_MODEL,
  UNCENSORED_API_KEY: "key-not-real",
  UNCENSORED_REGIONS: "US",
  UNCENSORED_DEV_ACCOUNTS: "dev-1, dev-2",
};
const ACCOUNT: UncensoredAccount = { id: "dev-1", modeCarriesIt: true, on: true, accepted: { termsVersion: UNCENSORED_TERMS_SINCE, at: 1 } };
const CONNECTION: UncensoredConnection = { store: false, country: "US" };

afterEach(async () => {
  await listed(false);
  vi.restoreAllMocks();
});

describe("the pinned contract list", () => {
  it("has no entry until Venice's written zero-retention commitment is recorded, so an environment variable alone switches nothing on for anyone but a listed dev account", () => {
    expect(ZDR_CONTRACTS).toHaveLength(0);
    expect(retentionConfirmed(ENV)).toBe(false);
    const stranger = { ...ACCOUNT, id: "someone-else" };
    expect(uncensoredConfig(ENV, stranger, CONNECTION)).toEqual({ ok: false, refused: "not_here" });
    expect(uncensoredOffered(ENV, true, "someone-else")).toBe(false);
    expect(uncensoredOffered(ENV, true, undefined)).toBe(false);
    expect(uncensoredOffered({ ...ENV, UNCENSORED_DEV_ACCOUNTS: undefined }, true, "dev-1")).toBe(false);
  });

  it("lets a listed dev account reach the model on a pilot stand-in that the request accepts and says is unconfirmed", async () => {
    expect(uncensoredOffered(ENV, true, "dev-2")).toBe(true);
    const answer = uncensoredConfig(ENV, ACCOUNT, CONNECTION);
    expect(answer.ok).toBe(true);
    if (!answer.ok) {
      return;
    }
    expect(answer.config.contract?.signedOn).toBe("unconfirmed");
    const send = (): Promise<Response> => Promise.resolve(new Response("{}"));
    const body = buildChatRequest(answer.config, { systemPrompt: "x", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] } as never, {});
    await expect(postChatRequest(send, answer.config, body, new AbortController().signal)).resolves.toBeDefined();
    // The same words in a contract anyone else could write are not a pilot: only `uncensoredConfig` makes one.
    const forged = Object.create(Object.getPrototypeOf(answer.config), Object.getOwnPropertyDescriptors(answer.config)) as typeof answer.config;
    Object.defineProperty(forged, "contract", { value: { ...answer.config.contract } });
    await expect(postChatRequest(send, forged, body, new AbortController().signal)).rejects.toThrow("no zero-retention contract");
  });

  it("keeps the minors guard undecided and failing closed: a signed contract does not open it to an account that is not listed", async () => {
    expect(MINORS_GUARD_DECIDED).toBe(false);
    await listed(true);
    expect(uncensoredOffered(ENV, true, "someone-else")).toBe(false);
    expect(uncensoredConfig(ENV, { ...ACCOUNT, id: "someone-else" }, CONNECTION)).toEqual({ ok: false, refused: "not_here" });
    expect(retentionConfirmed(ENV)).toBe(true);
    expect(devListed(ENV, "dev-2")).toBe(true);
    expect(devListed(ENV, "")).toBe(false);
  });

  it("lets `*` name every account that has an id, and no account without one", () => {
    const all = { ...ENV, UNCENSORED_DEV_ACCOUNTS: "*" };
    expect(devListed(all, "anyone")).toBe(true);
    expect(devListed(all, "")).toBe(false);
    expect(devListed(all, undefined)).toBe(false);
    expect(uncensoredOffered(all, true, "anyone")).toBe(true);
    expect(uncensoredOffered(all, false, "anyone")).toBe(false);
    expect(uncensoredOffered({ ...all, SYLO_ENV: "production" }, true, "anyone")).toBe(false);
    expect(devListed({ ...ENV, UNCENSORED_DEV_ACCOUNTS: "dev-1" }, "anyone")).toBe(false);
  });

  it("is frozen, and every entry that is ever added names its provider, model, signing date and document", () => {
    expect(Object.isFrozen(ZDR_CONTRACTS)).toBe(true);
    for (const entry of ZDR_CONTRACTS) {
      expect(entry).toMatchObject({
        provider: "openuncensored",
        model: expect.any(String),
        signedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
        reference: expect.any(String),
      });
    }
  });
});

describe("uncensoredConfig, each gate removed in turn", () => {
  it("builds a config only when every gate holds, on the contract's model, at Venice's fixed address, booked at the pinned price", async () => {
    await listed(true);
    const answer = uncensoredConfig(ENV, ACCOUNT, CONNECTION);
    expect(answer.ok).toBe(true);
    if (!answer.ok) {
      return;
    }
    expect(answer.config.purpose).toBe("uncensored");
    expect(answer.config.model).toBe(UNCENSORED_MODEL);
    expect(answer.config.baseUrl).toBe(UNCENSORED_BASE_URL);
    expect(answer.config.contract).toMatchObject({ provider: "openuncensored" });
    expect(answer.config.price).toBe(UNCENSORED_PRICE);
    expect(JSON.stringify(answer.config)).not.toContain("key-not-real");
  });

  it.each([
    ["production", { ...ENV, SYLO_ENV: "production" }, ACCOUNT, CONNECTION, "not_here"],
    ["an unknown deployment", { ...ENV, SYLO_ENV: undefined }, ACCOUNT, CONNECTION, "not_here"],
    ["a mode that does not carry it", ENV, { ...ACCOUNT, modeCarriesIt: false }, CONNECTION, "not_here"],
    ["no model id", { ...ENV, UNCENSORED_MODEL_ID: undefined }, ACCOUNT, CONNECTION, "not_here"],
    ["a model that is not on the contract list", { ...ENV, UNCENSORED_MODEL_ID: "some-other-model" }, ACCOUNT, CONNECTION, "not_here"],
    ["no key", { ...ENV, UNCENSORED_API_KEY: undefined }, ACCOUNT, CONNECTION, "not_here"],
    ["no acceptance record", ENV, { ...ACCOUNT, accepted: undefined }, CONNECTION, "not_accepted"],
    ["a record older than the section's last change", ENV, { ...ACCOUNT, accepted: { termsVersion: "2020-01-01", at: 1 } }, CONNECTION, "stale_terms"],
    ["the setting off", ENV, { ...ACCOUNT, on: false }, CONNECTION, "off"],
    ["a store build", ENV, ACCOUNT, { ...CONNECTION, store: true }, "client"],
    ["an account that is not listed", ENV, { ...ACCOUNT, id: "someone-else" }, CONNECTION, "not_here"],
    ["a Sylo that is no account's", ENV, { ...ACCOUNT, id: undefined }, CONNECTION, "not_here"],
  ] as const)("refuses %s", async (_name, env, account, connection, refused) => {
    await listed(true);
    expect(uncensoredConfig(env, account, connection)).toEqual({ ok: false, refused });
  });

  it("accepts a home of a staging account and a local deployment, never a home of a production account", async () => {
    await listed(true);
    expect(uncensoredConfig({ ...ENV, SYLO_ENV: "home", HOME_ENVIRONMENT: "staging" }, ACCOUNT, CONNECTION).ok).toBe(true);
    expect(uncensoredConfig({ ...ENV, SYLO_ENV: "local" }, ACCOUNT, CONNECTION).ok).toBe(true);
    expect(uncensoredConfig({ ...ENV, SYLO_ENV: "home", HOME_ENVIRONMENT: "production" }, ACCOUNT, CONNECTION)).toEqual({ ok: false, refused: "not_here" });
  });

  it("lets a listed dev account run from any country, and leaves the list to every other account once the minors guard is decided", async () => {
    await listed(true);
    expect(uncensoredConfig(ENV, ACCOUNT, { ...CONNECTION, country: "GB" }).ok).toBe(true);
    expect(uncensoredConfig(ENV, ACCOUNT, { ...CONNECTION, country: undefined }).ok).toBe(true);
    expect(regionAllowed({ ...ENV, UNCENSORED_REGIONS: undefined }, "US")).toBe(false);
    expect(regionAllowed(ENV, "GB")).toBe(false);
    expect(regionAllowed(ENV, undefined)).toBe(false);
  });

  it("reads a country only as two letters", () => {
    expect(regionAllowed(ENV, "us")).toBe(true);
    expect(regionAllowed(ENV, "USA")).toBe(false);
    expect(regionAllowed(ENV, "")).toBe(false);
  });

  it("calls the seam where a guard on the person's words would plug in, once, with the config it hands out", async () => {
    await listed(true);
    const answer = uncensoredConfig(ENV, ACCOUNT, CONNECTION);
    expect(answer.ok).toBe(true);
    // Called from inside the module, so pinned by its source; and it hands the config back whole until a guard replaces it.
    expect(uncensoredConfig.toString()).toContain("minorsGuardSeam(");
    if (answer.ok) {
      expect(uncensored.minorsGuardSeam(answer.config, true)).toBe(answer.config);
      // Failing closed: for any account that is not a dev account the seam hands back nothing while the guard is undecided.
      expect(uncensored.minorsGuardSeam(answer.config, false)).toBeUndefined();
    }
  });
});

describe("the Venice request", () => {
  it("carries nothing of OpenRouter's routing, asks for no Venice system prompt, and leaves only while the pair is still on the list", async () => {
    await listed(true);
    const answer = uncensoredConfig(ENV, ACCOUNT, CONNECTION);
    if (!answer.ok) {
      throw new Error("expected a config");
    }
    const body = buildChatRequest(
      answer.config,
      { systemPrompt: "Be Sylo.", messages: [{ role: "user", content: "hi", timestamp: 1 }], tools: [] } as never,
      {},
    );
    const shaped = openUncensoredBody(body) as Record<string, unknown>;
    expect(shaped).not.toHaveProperty("provider");
    expect(shaped).not.toHaveProperty("models");
    expect(shaped.model).toBe(UNCENSORED_MODEL);

    const sent: { url: string; body: string; auth: string | null }[] = [];
    const send = (url: string, init: RequestInit): Promise<Response> => {
      sent.push({ url, body: String(init.body), auth: new Headers(init.headers).get("authorization") });
      return Promise.resolve(new Response("{}"));
    };
    await postChatRequest(send, answer.config, body, new AbortController().signal);
    expect(sent[0]?.url).toBe(`${UNCENSORED_BASE_URL}/chat/completions`);
    expect(sent[0]?.body).not.toContain("zdr");

    // The list loses the pair (an entry removed): the same config no longer leaves.
    await listed(false);
    await expect(postChatRequest(send, answer.config, body, new AbortController().signal)).rejects.toThrow("no zero-retention contract");
    expect(sent).toHaveLength(1);
  });
});

describe("the price pinned beside the model id", () => {
  it("is OpenUncensored's list as read on 2026-12-03 for this model, and changes only with the id", () => {
    expect(UNCENSORED_PRICE).toEqual({
      model: "deepseek-v4.1-flash-1017-uncensored",
      inputUsdPerMillion: 0.28,
      outputUsdPerMillion: 1.12,
      cachedInputUsdPerMillion: 0.007,
    });
    expect(UNCENSORED_MODEL).toBe(UNCENSORED_PRICE.model);
  });

  it("books tokens times the rates, cached input at its own rate", () => {
    expect(priceUsd(UNCENSORED_PRICE, { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 1_000_000 })).toBe(1.4);
    expect(priceUsd(UNCENSORED_PRICE, { input: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0 })).toBe(0.007);
    expect(priceUsd(UNCENSORED_PRICE, { input: -5, cacheRead: 0, cacheWrite: 0, output: 0 })).toBe(0);
  });
});

describe("the Uncensored day", () => {
  it("refuses a call once the day's dollars are spent, books to the account's guard, and starts again the next UTC day", () => {
    const kept = new Map<string, unknown>();
    const store = { get: (key: string) => kept.get(key), put: (key: string, value: unknown) => void kept.set(key, value) };
    const booked: number[] = [];
    let now = Date.UTC(2026, 11, 1, 12);
    const guard = withUncensoredDay({ allows: () => true, record: (usd) => void booked.push(usd) }, store, () => now, 1);
    expect(guard.allows()).toBe(true);
    guard.record(0.6, 1);
    expect(guard.allows()).toBe(true);
    guard.record(0.6, 1);
    expect(guard.allows()).toBe(false);
    expect(booked).toEqual([0.6, 0.6]);
    now += 24 * 60 * 60_000;
    expect(guard.allows()).toBe(true);
  });
});
