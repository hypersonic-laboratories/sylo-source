// Paid model calls begun together are counted against the week and the day until each is booked, so a task count of 32 cannot all pass the same last room
//. The provider's replies are scripted: no network.
import { describe, expect, it } from "vitest";
import { AccountSpend, type AccountSpendHost } from "../account-spend.ts";
import { SPARKS_PER_USD } from "../sparks.ts";
import { readModelConfig } from "./config.ts";
import type { Transcript } from "./contract.ts";
import { ModelEventStream } from "./event-stream.ts";
import { TEXT_REPLY } from "./openrouter-fixtures.ts";
import type { FetchFn } from "./request.ts";
import { IN_FLIGHT_CALL_USD, type SpendGuard } from "./spend.ts";
import { createModelStreamFn, type ModelLimits } from "./stream-fn.ts";

const FAST: Partial<ModelLimits> = {
  connectMs: 300,
  firstTokenMs: 300,
  totalMs: 3_000,
  retryBaseMs: 1,
  retryMaxDelayMs: 50,
  retryWindowMs: 0,
  turnWaitsMs: [],
};
const START = Date.UTC(2026, 9, 17, 12);
const transcript: Transcript = { messages: [{ role: "user", content: "When is the dentist?", timestamp: 1 }] };
const env = { MODEL_ID: "deepseek/deepseek-v4.1-flash", MODEL_BASE_URL: "https://sylo.example.invalid/api/v1", OPENROUTER_API_KEY: "sylo-test-key" };

/** An account whose week has room for `places` calls at once: a call fits while the calls ahead of it, held, leave the week under its limit. */
function account(places: number): AccountSpend {
  const weekUsd = IN_FLIGHT_CALL_USD * (places - 1) + 0.001;
  const values = new Map<string, unknown>();
  return new AccountSpend({
    storage: {
      kv: {
        get: (key: string) => values.get(key),
        put: (key: string, value: unknown) => void values.set(key, value),
        delete: (key: string) => values.delete(key),
      },
    } as unknown as AccountSpendHost["storage"],
    now: () => START,
    ceiling: () => ({ usd: 1000, calls: 100_000 }),
    plan: () => ({ id: "free", sparksPerWeek: weekUsd * SPARKS_PER_USD }),
    log: () => undefined,
    alert: () => undefined,
    wakeAt: () => undefined,
    changed: () => undefined,
  });
}

describe("the account counts paid model calls that have begun and are not booked", () => {
  it("lets through only the calls the room left holds, however many begin together", () => {
    // Room for three calls at once: the fourth begin is refused although nothing has been booked yet.
    const spend = account(3);
    const begun = Array.from({ length: 5 }, () => spend.begin());
    expect(begun.filter((end) => end !== undefined)).toHaveLength(3);
  });

  it("gives a place back once its call ends, and only once", () => {
    const spend = account(2);
    const first = spend.begin();
    const second = spend.begin();
    expect(spend.begin()).toBeUndefined();
    first?.();
    first?.();
    expect(spend.begin()).toBeDefined();
    expect(spend.begin()).toBeUndefined();
    second?.();
    expect(spend.begin()).toBeDefined();
  });

  it("is the same count for every guard of the account, whatever the category or app", () => {
    const spend = account(2);
    const turn = spend.as("other").begin?.();
    const task = spend.booker("some-app")("other").begin?.();
    expect(turn).toBeDefined();
    expect(task).toBeDefined();
    expect(spend.as("other").begin?.()).toBeUndefined();
  });
});

function streamFn(guard: SpendGuard, send: FetchFn) {
  return createModelStreamFn({ config: readModelConfig(env, "turn"), newStream: () => new ModelEventStream(), fetch: send, guard });
}

describe("a model call takes its place before it is sent and gives it back once it is booked", () => {
  it("holds a place while the call is in flight, and none once it is booked", async () => {
    const spend = account(2);
    const guard = spend.as("other");
    let during: (() => void) | undefined | "unset" = "unset";
    const send: FetchFn = () => {
      // The week has room for two at once: this call holds one, `mine` the second, so a third is refused while this one flies.
      const mine = guard.begin?.();
      during = guard.begin?.();
      mine?.();
      return Promise.resolve(new Response(new TextEncoder().encode(TEXT_REPLY), { headers: { "content-type": "text/event-stream" } }));
    };
    const reply = streamFn(guard, send)(undefined, transcript, { maxTokens: 50 });
    expect((await reply.result()).stopReason).toBe("stop");
    // This call held one place and `mine` the second, so the third was refused while it flew.
    expect(during).toBeUndefined();
    // Booked and given back: both places are free again.
    expect(guard.begin?.()).toBeDefined();
    expect(guard.begin?.()).toBeDefined();
    expect(guard.begin?.()).toBeUndefined();
  });

  it("refuses the call with nothing sent when the room is held by calls in flight", async () => {
    const spend = account(2);
    const guard = spend.as("other");
    const held = [guard.begin?.(), guard.begin?.()];
    const sent: string[] = [];
    const send: FetchFn = (url) => {
      sent.push(url);
      return Promise.resolve(new Response(new TextEncoder().encode(TEXT_REPLY)));
    };
    const message = await streamFn(guard, send)(undefined, transcript, { maxTokens: 50 }).result();
    expect(message.stopReason).toBe("error");
    expect(sent).toHaveLength(0);
    for (const end of held) {
      end?.();
    }
    expect(guard.begin?.()).toBeDefined();
  });

  it("gives its place back when the call fails", async () => {
    const spend = account(1);
    const guard = spend.as("other");
    const send: FetchFn = () => Promise.resolve(new Response("{}", { status: 400 }));
    await streamFn(guard, send)(undefined, transcript, { maxTokens: 50 }).result();
    expect(guard.begin?.()).toBeDefined();
  });
});

describe("a call that falls back from the person's own model to Sylo's", () => {
  // biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
  const own = { ...env, own: { provider: "openrouter" as const, model: "vendor/model-one", apiKey: "sk-or-v1-EXAMPLE-0123456789abcdef", fallback: true } };
  const urls = (sent: string[]): string[] => sent.map((url) => new URL(url).hostname);
  const run = (guard: SpendGuard, send: FetchFn) =>
    createModelStreamFn({ config: readModelConfig(own, "turn", false, true), newStream: () => new ModelEventStream(), fetch: send, guard, limits: FAST })(
      undefined,
      transcript,
      {
        maxTokens: 50,
      },
    ).result();

  it("takes a place when it moves, and gives it back once booked", async () => {
    const spend = account(2);
    const guard = spend.as("other");
    const sent: string[] = [];
    const send: FetchFn = (url) => {
      sent.push(url);
      return Promise.resolve(
        sent.length === 1
          ? new Response("{}", { status: 401 })
          : new Response(new TextEncoder().encode(TEXT_REPLY), { headers: { "content-type": "text/event-stream" } }),
      );
    };
    expect((await run(guard, send)).stopReason).toBe("stop");
    expect(urls(sent)).toEqual(["openrouter.ai", "sylo.example.invalid"]);
    expect(guard.begin?.()).toBeDefined();
    expect(guard.begin?.()).toBeDefined();
    expect(guard.begin?.()).toBeUndefined();
  });

  it("ends with the failure of the person's own model, sending nothing to Sylo's, when calls in flight hold the room", async () => {
    const spend = account(1);
    const guard = spend.as("other");
    const held = guard.begin?.();
    const sent: string[] = [];
    const send: FetchFn = (url) => {
      sent.push(url);
      return Promise.resolve(new Response("{}", { status: 401 }));
    };
    const message = await run(guard, send);
    expect(message.stopReason).toBe("error");
    expect(urls(sent)).toEqual(["openrouter.ai"]);
    held?.();
    expect(guard.begin?.()).toBeDefined();
  });
});
