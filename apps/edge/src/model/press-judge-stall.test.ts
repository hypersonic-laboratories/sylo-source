// A stalled endpoint moves a quick judge to the next one inside its budget (the staging press of 2026-10-31 12:53 PDT had no
// token in 8,000 ms, twice). The real stream runs here, against a fetch whose first endpoint never answers or never sends a token and whose second does:
// each attempt gives up at `QUICK_ATTEMPT_MS`, so the answer comes from the second inside `PRESS_JUDGE_MS`, for every judge that reads a quick answer.
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEXT_REPLY } from "./openrouter-fixtures.ts";
import { PRESS_JUDGE_MS, pressJudgeFromEnv, QUICK_ATTEMPT_MS, questionJudgeFromEnv } from "./press-judge.ts";

const ENV = {
  MODEL_BASE_URL: "https://models.example/api/v1",
  OPENROUTER_API_KEY: "sk-test",
  MODEL_ID: "example/model",
  BACKGROUND_MODEL_ID: "example/quick",
  BACKGROUND_FALLBACK_MODEL_ID: "example/other",
};

const encoder = new TextEncoder();
const stream = (text: string, open: boolean): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        if (!open) {
          controller.close();
        }
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

/** Answers three words, as the judge asks for, in the fixture's stream. */
const ANSWER = (words: string): string => TEXT_REPLY.replace("Your dentist", words.slice(0, 5)).replace(" moved to Thursday.", words.slice(5));

type Stall = "silent" | "no response";

/** The first request goes to an endpoint that stalls; the second is answered. Returns what was sent, and how each request ended. */
function endpoints(stall: Stall, answer: string): { sent: AbortSignal[] } {
  const sent: AbortSignal[] = [];
  vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
    const signal = init.signal as AbortSignal;
    sent.push(signal);
    if (sent.length > 1) {
      return Promise.resolve(stream(ANSWER(answer), false));
    }
    if (stall === "silent") {
      // Headers, then only keep-alive comments, never a token.
      return Promise.resolve(stream(": OPENROUTER PROCESSING\n\n", true));
    }
    return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  });
  return { sent };
}

/** A judge that is built: the env here configures the model. */
function built<T>(judge: T | undefined): T {
  if (judge === undefined) {
    throw new Error("the judge is not built");
  }
  return judge;
}

const SIGNAL = new AbortController().signal;
const press = { asked: "", control: { role: "button", name: "Next" } };

afterEach(() => vi.unstubAllGlobals());

describe("a quick judge with a stalled endpoint", () => {
  it.each(["silent", "no response"] as const)(
    "answers from the next endpoint inside its budget when the first is %s (the press judge)",
    async (stall) => {
      const { sent } = endpoints(stall, "no no no");
      const startedAt = Date.now();
      const verdict = await built(pressJudgeFromEnv(ENV, undefined, undefined))(press, new AbortController().signal);
      const took = Date.now() - startedAt;
      expect(verdict).toBe("none");
      expect(sent).toHaveLength(2);
      expect(sent[0]?.aborted).toBe(true);
      // The stalled attempt was given QUICK_ATTEMPT_MS, not the background call's 30 s, and the answer still came inside the judge's own 8 s.
      expect(took).toBeGreaterThanOrEqual(QUICK_ATTEMPT_MS - 100);
      expect(took).toBeLessThan(PRESS_JUDGE_MS);
    },
    12_000,
  );

  it("holds nothing back for a charge: the second endpoint's pays reaches the caller", async () => {
    endpoints("silent", "yes no no");
    expect(await built(pressJudgeFromEnv(ENV, undefined, undefined))(press, SIGNAL)).toBe("pays");
  }, 12_000);

  it("is the same for the question judge, which reads the same quick answer", async () => {
    endpoints("silent", "yes");
    expect(await built(questionJudgeFromEnv(ENV, undefined, undefined))("Shall I pay $20?", {}, SIGNAL)).toBe(true);
  }, 16_000);

  it("is unread, not hung, when every endpoint stalls: the press is then held", async () => {
    vi.stubGlobal("fetch", (_url: unknown, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    });
    const startedAt = Date.now();
    expect(await built(pressJudgeFromEnv(ENV, undefined, undefined))(press, SIGNAL)).toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(PRESS_JUDGE_MS + 500);
  }, 12_000);
});
