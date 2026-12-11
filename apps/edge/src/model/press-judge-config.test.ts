// The quick judges (a press, a question to the person, a take-over question) read the background model at low thinking, with its fallback
// behind it: with thinking off, the model stopped reading a "Continue" on a payment step as a charge (live, deepseek-v4.1-flash, 0 of 20 against 20 of 20
// at low thinking). A stalled endpoint is dealt with per attempt, so a retry fits inside the judge's budget.
import { describe, expect, it, vi } from "vitest";

interface Seen {
  readonly config: { model: string; defaultReasoning: unknown; fallbackModel: unknown; purpose: unknown };
  readonly limits: { connectMs?: number; firstTokenMs?: number } | undefined;
  readonly maxTokens: number | undefined;
}
const seen = vi.hoisted(() => ({ calls: [] as Seen[] }));
vi.mock("./stream-fn.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./stream-fn.ts")>()),
  createModelStreamFn: (deps: { config: Seen["config"]; limits: Seen["limits"] }) => (_model: unknown, _context: unknown, options: { maxTokens?: number }) => {
    seen.calls.push({ config: deps.config, limits: deps.limits, maxTokens: options.maxTokens });
    return { result: () => Promise.resolve({ stopReason: "stop", content: [{ type: "text", text: "no no no" }] }) };
  },
}));

import { mailLinkJudgeFromEnv } from "./mail-link-judge.ts";
import { PRESS_JUDGE_MS, pressJudgeFromEnv, QUICK_ATTEMPT_MS, questionJudgeFromEnv, signinQuestionJudgeFromEnv } from "./press-judge.ts";

const ENV = {
  MODEL_BASE_URL: "https://models.example/api/v1",
  OPENROUTER_API_KEY: "sk-test",
  MODEL_ID: "example/model",
  BACKGROUND_MODEL_ID: "example/quick",
  BACKGROUND_FALLBACK_MODEL_ID: "example/other",
};

const SIGNAL = new AbortController().signal;

describe("the quick judges' model", () => {
  const judges = [
    ["the press judge", async () => pressJudgeFromEnv(ENV, undefined, undefined)?.({ asked: "", control: { role: "button", name: "Next" } }, SIGNAL)],
    ["the question judge", async () => questionJudgeFromEnv(ENV, undefined, undefined)?.("Which time?", {}, SIGNAL)],
    ["the take-over question judge", async () => signinQuestionJudgeFromEnv(ENV, undefined, undefined)?.("Sign in?", {}, SIGNAL)],
    [
      "the emailed link judge",
      async () =>
        mailLinkJudgeFromEnv(
          ENV,
          undefined,
          undefined,
        )?.({ site: "example.com", subject: "Sign in", text: "[link 1]", links: [{ n: 1, label: "Sign in" }] }, SIGNAL),
    ],
  ] as const;

  it.each(judges)("is the background model at low thinking, with its fallback, for %s", async (_name, ask) => {
    seen.calls.length = 0;
    await ask();
    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0]?.config).toMatchObject({ model: "example/quick", purpose: "background", defaultReasoning: "low", fallbackModel: "example/other" });
  });

  it.each(judges)("gives a stalled attempt up in %s, in time for another inside the budget, and room to think", async (_name, ask) => {
    seen.calls.length = 0;
    await ask();
    expect(seen.calls[0]?.limits).toEqual({ connectMs: QUICK_ATTEMPT_MS, firstTokenMs: QUICK_ATTEMPT_MS });
    // Two attempts and the backoff between them (under a second) fit inside the judge's budget.
    expect(QUICK_ATTEMPT_MS * 2 + 1_000).toBeLessThan(PRESS_JUDGE_MS);
    // The answer is three words, and thinking counts against the cap: more than the 1,000 that thinking once ran out of.
    expect(seen.calls[0]?.maxTokens).toBeGreaterThan(1_000);
  });
});
