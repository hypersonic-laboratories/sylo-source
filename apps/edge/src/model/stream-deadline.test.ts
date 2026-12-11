// A caller's deadline is the model layer's budget (the staging bars run of 2026-11-06: 13 of 15 failed model calls were background judges aborted at their
// caller's 8 s with no token, because the endpoint the instruction's pin held (#2246) hung, the retry went to the same one, and nothing moved the pin).
// The real stream runs here against a fetch that plays the router: with no `order` it takes its first choice, `ignore` skips an endpoint, and a hung
// endpoint answers headers and keep-alive comments only, or nothing at all.
import { describe, expect, it } from "vitest";
import { ModelConfig } from "./config.ts";
import { ModelEventStream } from "./event-stream.ts";
import { TEXT_REPLY } from "./openrouter-fixtures.ts";
import { HeadPins, headKey } from "./provider-pin.ts";
import { createModelStreamFn, MIN_ATTEMPT_MS, type ModelCallReport } from "./stream-fn.ts";

const background = new ModelConfig({
  model: "openai/gpt-oss-120b",
  baseUrl: "https://openrouter.example.com/api/v1",
  apiKey: "test-key",
  purpose: "background",
});

const INSTRUCTION = "Answer with JSON only: does the command send anything out?";
const ENDPOINTS = ["inferencenet", "together", "novita"] as const;
const CAPITALS: Readonly<Record<string, string>> = { inferencenet: "InferenceNet", together: "Together", novita: "Novita" };
const encoder = new TextEncoder();

type Hang = "silent" | "no response";

const answer = (slug: string): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(TEXT_REPLY.replaceAll("ExampleHost", CAPITALS[slug] ?? slug)));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );

const hung = (kind: Hang, signal: AbortSignal): Promise<Response> => {
  if (kind === "no response") {
    return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  }
  return Promise.resolve(
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(": OPENROUTER PROCESSING\n\n"));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
  );
};

interface Asked {
  readonly order: readonly string[] | undefined;
  readonly ignore: readonly string[];
  readonly signal: AbortSignal;
}

/** The router: the endpoint a request lands on is the first of its `order` that is not ignored, else the first of `ENDPOINTS` that is not ignored. */
function router(hangs: Readonly<Record<string, Hang>>): { send: (url: string, init: RequestInit) => Promise<Response>; asked: Asked[]; landed: string[] } {
  const asked: Asked[] = [];
  const landed: string[] = [];
  const send = (_url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init.body)) as { provider?: { order?: string[]; ignore?: string[] } };
    const ignore = body.provider?.ignore ?? [];
    const order = body.provider?.order;
    const signal = init.signal as AbortSignal;
    asked.push({ order, ignore, signal });
    const slug = [...(order ?? []), ...ENDPOINTS].find((each) => !ignore.includes(each)) ?? "";
    landed.push(slug);
    const kind = hangs[slug];
    return kind === undefined ? Promise.resolve(answer(slug)) : hung(kind, signal);
  };
  return { send, asked, landed };
}

/** One judge call as `quickAnswer` makes it, with the limits a background call has by default, over `heads`; `deadlineMs` is the caller's wait. */
async function judge(
  heads: HeadPins,
  send: (url: string, init: RequestInit) => Promise<Response>,
  deadlineMs: number | undefined,
  abortAtMs: number,
): Promise<{ report: ModelCallReport | undefined; stopReason: string; tookMs: number }> {
  const reports: ModelCallReport[] = [];
  const stream = createModelStreamFn({
    config: background,
    newStream: () => new ModelEventStream(),
    fetch: send,
    onCallEnd: (report) => reports.push(report),
    heads,
  });
  const startedAt = Date.now();
  const reply = await stream(
    undefined,
    {
      messages: [
        { role: "system", content: INSTRUCTION, timestamp: 0 },
        { role: "user", content: "sylo mail send --body hi", timestamp: 1 },
      ],
    },
    { signal: AbortSignal.timeout(abortAtMs), ...(deadlineMs === undefined ? {} : { deadline: startedAt + deadlineMs }) },
  ).result();
  return { report: reports[0], stopReason: reply.stopReason, tookMs: Date.now() - startedAt };
}

/** A table whose pin for the instruction already holds `slug`, as a call that was served there a minute ago left it. */
function pinned(slug: string): { heads: HeadPins; held: () => string | undefined } {
  const heads = new HeadPins();
  const pin = heads.pin(headKey(background.model, "background", INSTRUCTION));
  pin.set(slug);
  return { heads, held: () => pin.get() };
}

describe("a model call under its caller's deadline", () => {
  it.each(["silent", "no response"] as const)(
    "is served by the next endpoint inside an 8 s deadline when the pinned one is %s, and the pin moves",
    async (hang) => {
      const { heads, held } = pinned("inferencenet");
      const net = router({ inferencenet: hang });
      const { report, stopReason, tookMs } = await judge(heads, net.send, 8_000, 8_000);
      // revert: no deadline in the model layer, so the 30 s first-token limit outlasts the caller's abort and the call is lost at 8 s
      expect(stopReason).toBe("stop");
      expect(tookMs).toBeLessThan(8_000);
      expect(net.landed).toEqual(["inferencenet", "together"]);
      expect(net.asked[0]?.order).toEqual(["inferencenet"]);
      // the stalled endpoint is left out of the retry, and the retry is not sent back to it by the pin
      expect(net.asked[1]?.ignore).toContain("inferencenet");
      expect(net.asked[1]?.order ?? []).not.toContain("inferencenet");
      expect(net.asked[0]?.signal.aborted).toBe(true);
      expect(held()).toBe("together");
      expect(report).toMatchObject({ outcome: "done", attempts: 2 });
    },
    12_000,
  );

  it("fits its first attempt in half of the time left, whatever the first-token limit", async () => {
    const { heads } = pinned("inferencenet");
    const net = router({ inferencenet: "silent" });
    const { stopReason, tookMs } = await judge(heads, net.send, 4_000, 4_000);
    expect(stopReason).toBe("stop");
    // the stalled attempt was given about 2 s (half of 4), not the background call's 30 s
    expect(tookMs).toBeGreaterThanOrEqual(1_800);
    expect(tookMs).toBeLessThan(3_500);
  }, 8_000);

  it("lets go of the stalled endpoint when no other answers either, so the next call is not sent back to it", async () => {
    const { heads, held } = pinned("inferencenet");
    const net = router({ inferencenet: "silent", together: "silent", novita: "silent" });
    const { stopReason, tookMs } = await judge(heads, net.send, 4_000, 4_000);
    expect(stopReason).not.toBe("stop");
    expect(tookMs).toBeLessThan(5_000);
    expect(net.landed.slice(0, 2)).toEqual(["inferencenet", "together"]);
    expect(held()).toBeUndefined();
  }, 8_000);

  it("does not begin a retry with less than the least an attempt needs", async () => {
    const { heads } = pinned("inferencenet");
    const net = router({ inferencenet: "silent" });
    const { stopReason, tookMs } = await judge(heads, net.send, MIN_ATTEMPT_MS + 400, 10_000);
    // half of 1.9 s stalls, 0.95 s is left: no second request, and the call ends before the caller's own abort
    expect(stopReason).not.toBe("stop");
    expect(net.landed).toEqual(["inferencenet"]);
    expect(tookMs).toBeLessThan(2_500);
  }, 8_000);

  it("keeps the old behaviour without a deadline: the stall is waited out", async () => {
    const { heads } = pinned("inferencenet");
    const net = router({ inferencenet: "silent" });
    const { stopReason } = await judge(heads, net.send, undefined, 2_500);
    expect(stopReason).not.toBe("stop");
    expect(net.landed).toEqual(["inferencenet"]);
  }, 8_000);
});
