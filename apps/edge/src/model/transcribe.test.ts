// The transcriber in workerd: built from env, posting through a fetch that is mocked, and never letting the key, the audio or the words reach an error.
import { env } from "cloudflare:workers";
import { MAX_VOICE_BYTES } from "@sylo/protocol/client/voice";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccountSpend, type AccountSpendHost } from "../account-spend.ts";
import { PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";
import {
  assertPrivateTranscription,
  DEFAULT_TRANSCRIPTION_MODEL,
  ESTIMATE_USD_PER_SECOND,
  GROQ_MINIMUM_SECONDS,
  GROQ_TRANSCRIPTION_MODEL,
  GROQ_USD_PER_SECOND,
  TRANSCRIBE_TIMEOUT_MS,
  type TranscribeEnv,
  TranscribeError,
  type TranscribeFetch,
  tidyTranscript,
  transcriberFromEnv,
  transcriptionBody,
  transcriptionForm,
} from "./transcribe.ts";

const KEY = "sk-or-test-key";
const AUDIO = new Uint8Array([1, 2, 3, 250, 251, 252, 253]);
// Ten seconds at the phone's 3000 bytes a second: what a lost call is booked at when the provider said nothing of it.
const TEN_SECONDS = new Uint8Array(30_000).fill(9);
const TEN_SECONDS_USD = Math.round(10 * ESTIMATE_USD_PER_SECOND * 1e6) / 1e6;
const WITH_KEY: TranscribeEnv = { MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: KEY };
const ANSWER = { text: "  Hey Sylo, are we on for lunch?  ", usage: { seconds: 6.5, cost: 0.00009 } };

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: unknown;
}

function provider(answer: () => Response | Promise<Response>): { readonly send: TranscribeFetch; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const send: TranscribeFetch = async (url, init) => {
    sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return await answer();
  };
  return { send, sent };
}

const ok = (value: unknown) => () => Response.json(value);

function ledger(allows = true): SpendGuard & { readonly booked: [number, number | undefined][] } {
  const booked: [number, number | undefined][] = [];
  return { allows: () => allows, record: (usd, calls) => void booked.push([usd, calls]), booked };
}

async function failure(call: Promise<unknown>): Promise<unknown> {
  return await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

function transcriber(send: TranscribeFetch, guard?: SpendGuard, spend?: { add(usd: number): void }, over: TranscribeEnv = WITH_KEY) {
  const built = transcriberFromEnv(over, send, spend, guard);
  if (built === undefined) {
    throw new Error("expected a transcriber");
  }
  return built;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the request", () => {
  test("posts the take as base64 with the key, the default model and the privacy routing, and nothing that names the person", async () => {
    const { send, sent } = provider(ok(ANSWER));
    await transcriber(send).transcribe(AUDIO, { format: "m4a" });
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe(`${env.MODEL_BASE_URL}/audio/transcriptions`);
    expect([...(request?.headers.entries() ?? [])]).toEqual([
      ["authorization", `Bearer ${KEY}`],
      ["content-type", "application/json"],
    ]);
    expect(request?.body).toEqual({
      model: DEFAULT_TRANSCRIPTION_MODEL,
      input_audio: { data: btoa(String.fromCharCode(...AUDIO)), format: "m4a" },
      provider: { data_collection: "deny", zdr: true },
    });
  });

  test("sends the terms as the prompt for each provider that serves Whisper, and the language, only when given", async () => {
    const { send, sent } = provider(ok(ANSWER));
    const whisper = { ...WITH_KEY, TRANSCRIPTION_MODEL_ID: "openai/whisper-large-v3-turbo" };
    await transcriber(send, undefined, undefined, whisper).transcribe(AUDIO, { format: "webm", terms: "Names and terms: Sylo.", language: "en" });
    await transcriber(send, undefined, undefined, whisper).transcribe(AUDIO, { format: "webm", terms: "  ", language: "English please" });
    expect(sent[0]?.body).toMatchObject({
      language: "en",
      provider: {
        zdr: true,
        data_collection: "deny",
        options: { groq: { prompt: "Names and terms: Sylo." }, deepinfra: { prompt: "Names and terms: Sylo." } },
      },
    });
    expect(sent[1]?.body).not.toHaveProperty("language");
    expect(sent[1]?.body).not.toHaveProperty("provider.options");
  });

  test("asks for Voxtral by default, and does not send the custom words to a model that cannot read them", async () => {
    expect(DEFAULT_TRANSCRIPTION_MODEL).toBe("mistralai/voxtral-small-transcribe-3-0");
    const { send, sent } = provider(ok(ANSWER));
    await transcriber(send).transcribe(AUDIO, { format: "m4a", terms: "Names and terms: Sylo." });
    expect(sent[0]?.body).toMatchObject({ model: DEFAULT_TRANSCRIPTION_MODEL });
    expect(sent[0]?.body).not.toHaveProperty("provider.options");
    expect(JSON.stringify(sent[0]?.body)).not.toContain("Sylo");
  });

  test("encodes a long take without overflowing the stack", () => {
    const take = Uint8Array.from({ length: 200_001 }, (_, at) => at % 251);
    const body = transcriptionBody("m", take, { format: "wav" });
    expect(Uint8Array.from(atob(body.input_audio.data), (char) => char.charCodeAt(0))).toEqual(take);
  });

  test("refuses to send a body that allows retention or names the person", () => {
    const good = transcriptionBody("m", AUDIO, { format: "wav" });
    expect(() => assertPrivateTranscription(good)).not.toThrow();
    const loose = { ...good, provider: { zdr: false, data_collection: "deny" } } as unknown as typeof good;
    expect(() => assertPrivateTranscription(loose)).toThrow(PrivacyOptionsError);
    const tagged = { ...good, user: "someone" } as unknown as typeof good;
    expect(() => assertPrivateTranscription(tagged)).toThrow(PrivacyOptionsError);
  });

  test("uses the model the env names", async () => {
    const { send, sent } = provider(ok(ANSWER));
    await transcriber(send, undefined, undefined, { ...WITH_KEY, TRANSCRIPTION_MODEL_ID: "openai/whisper-large-v3" }).transcribe(AUDIO, { format: "ogg" });
    expect(sent[0]?.body).toMatchObject({ model: "openai/whisper-large-v3" });
  });

  test("gives the call 45 seconds, joined to the caller's own abort", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const caller = new AbortController();
    let seen: AbortSignal | undefined;
    const send: TranscribeFetch = async (_url, init) => {
      seen = init.signal ?? undefined;
      return Response.json(ANSWER);
    };
    await transcriber(send).transcribe(AUDIO, { format: "mp3" }, caller.signal);
    expect(timeout).toHaveBeenCalledWith(TRANSCRIBE_TIMEOUT_MS);
    expect(TRANSCRIBE_TIMEOUT_MS).toBe(45_000);
    expect(seen?.aborted).toBe(false);
    caller.abort();
    expect(seen?.aborted).toBe(true);
  });
});

describe("the answer", () => {
  test("is the trimmed text, the seconds and the cost the provider reported, booked once in the meter and the day", async () => {
    const guard = ledger();
    const spent: number[] = [];
    const result = await transcriber(provider(ok(ANSWER)).send, guard, { add: (usd) => void spent.push(usd) }).transcribe(AUDIO, { format: "m4a" });
    expect(result).toEqual({ text: "Hey Sylo, are we on for lunch?", seconds: 6.5, costUsd: 0.00009 });
    expect(guard.booked).toEqual([[0.00009, 1]]);
    expect(spent).toEqual([0.00009]);
  });

  test("joins the engine's segments with one space, not two", async () => {
    const answer = { text: " Hey Bart.  I'm running late, can you tell Maya?  I'll send the numbers.", usage: { seconds: 6 } };
    const result = await transcriber(provider(ok(answer)).send).transcribe(AUDIO, { format: "m4a" });
    expect(result.text).toBe("Hey Bart. I'm running late, can you tell Maya? I'll send the numbers.");
  });

  test("estimates the cost from the seconds when the provider reports none, and from the bytes when it reports neither", async () => {
    const guard = ledger();
    await transcriber(provider(ok({ text: "a", usage: { seconds: 90 } })).send, guard).transcribe(AUDIO, { format: "m4a" });
    await transcriber(provider(ok({ text: "a", usage: { cost: 0, seconds: 90 } })).send, guard).transcribe(AUDIO, { format: "m4a" });
    const result = await transcriber(provider(ok({ text: "a" })).send, guard).transcribe(new Uint8Array(30_000), { format: "m4a" });
    const ninety = Math.round(90 * ESTIMATE_USD_PER_SECOND * 1e6) / 1e6;
    expect(guard.booked).toEqual([
      [ninety, 1],
      [ninety, 1],
      [Math.round(10 * ESTIMATE_USD_PER_SECOND * 1e6) / 1e6, 1],
    ]);
    expect(result.seconds).toBe(10);
  });

  test("returns '' when nothing was heard, and still books the call", async () => {
    const guard = ledger();
    const result = await transcriber(provider(ok({ text: "  \n", usage: { seconds: 2, cost: 0.00003 } })).send, guard).transcribe(AUDIO, { format: "wav" });
    expect(result.text).toBe("");
    expect(guard.booked).toEqual([[0.00003, 1]]);
  });

  test("is unavailable, and booked, when the answer holds no text", async () => {
    const guard = ledger();
    const error = await failure(transcriber(provider(ok({ usage: { seconds: 2 } })).send, guard).transcribe(AUDIO, { format: "wav" }));
    expect(error).toMatchObject({ code: "unavailable" });
    expect(guard.booked).toHaveLength(1);
  });
});

describe("what goes wrong", () => {
  test("a day that is used up refuses before anything is sent", async () => {
    const { send, sent } = provider(ok(ANSWER));
    const guard = ledger(false);
    expect(await failure(transcriber(send, guard).transcribe(AUDIO, { format: "m4a" }))).toMatchObject({ code: "day_limit" });
    expect(sent).toEqual([]);
    expect(guard.booked).toEqual([]);
  });

  test("books into the account's own day, failed and unpriced calls at the estimate, and stops at that day's ceiling", async () => {
    const values = new Map<string, unknown>();
    const account = new AccountSpend({
      storage: {
        kv: { get: (key: string) => values.get(key), put: (key: string, value: unknown) => void values.set(key, value) },
      } as unknown as AccountSpendHost["storage"],
      now: () => Date.UTC(2026, 9, 17, 12),
      ceiling: () => ({ usd: TEN_SECONDS_USD * 3, calls: 100 }),
      // A week far past the day, so this test is about the day.
      plan: () => ({ id: "free", sparksPerWeek: 1e15 }),
      log: () => undefined,
      alert: () => undefined,
    });
    const { send, sent } = provider(ok({ text: "hello" }));
    // unpriced, then a 500 the provider may have billed, then a priced one: each is a call of the account's day
    await transcriber(send, account.as("chat")).transcribe(TEN_SECONDS, { format: "m4a" });
    await failure(transcriber(provider(() => new Response("", { status: 500 })).send, account.as("chat")).transcribe(TEN_SECONDS, { format: "m4a" }));
    expect(account.today()).toMatchObject({ calls: 2, usd: TEN_SECONDS_USD * 2 });
    expect(account.allows()).toBe(true);
    await transcriber(provider(ok({ text: "hi", usage: { cost: TEN_SECONDS_USD } })).send, account.as("chat")).transcribe(TEN_SECONDS, { format: "m4a" });
    expect(account.allows()).toBe(false);
    const before = sent.length;
    expect(await failure(transcriber(send, account.as("chat")).transcribe(TEN_SECONDS, { format: "m4a" }))).toMatchObject({ code: "day_limit" });
    expect(sent).toHaveLength(before);
    expect(account.today().calls).toBe(3);
  });

  test("a take that is empty or too long is refused before anything is sent", async () => {
    const { send, sent } = provider(ok(ANSWER));
    expect(await failure(transcriber(send).transcribe(new Uint8Array(0), { format: "m4a" }))).toMatchObject({ code: "invalid" });
    expect(await failure(transcriber(send).transcribe(new Uint8Array(MAX_VOICE_BYTES + 1), { format: "m4a" }))).toMatchObject({ code: "too_large" });
    expect(sent).toEqual([]);
  });

  test.each([
    [429, "busy", 0],
    [400, "invalid", 0],
    [422, "invalid", 0],
    [413, "too_large", 0],
    [500, "unavailable", 1],
    [503, "unavailable", 1],
    [401, "unavailable", 0],
    [403, "unavailable", 0],
    [402, "unavailable", 1],
  ])("status %i is %s and books %i lost call at the estimate", async (status, code, lost) => {
    const guard = ledger();
    const spent: number[] = [];
    const error = await failure(
      transcriber(provider(() => new Response("provider words", { status })).send, guard, { add: (usd) => void spent.push(usd) }).transcribe(TEN_SECONDS, {
        format: "m4a",
      }),
    );
    expect(error).toBeInstanceOf(TranscribeError);
    expect(error).toMatchObject({ code });
    expect(guard.booked).toHaveLength(lost);
    expect(guard.booked.every(([usd, calls]) => usd === TEN_SECONDS_USD && calls === 1)).toBe(true);
    expect(spent).toHaveLength(lost);
  });

  test("a network error, a cut-off answer and a timeout are unavailable, and booked as a lost call", async () => {
    const lostCall = [[TEN_SECONDS_USD, 1]];
    const network = ledger();
    const refused: TranscribeFetch = () => Promise.reject(new TypeError("fetch failed"));
    expect(await failure(transcriber(refused, network).transcribe(TEN_SECONDS, { format: "m4a" }))).toMatchObject({ code: "unavailable" });
    expect(network.booked).toEqual(lostCall);

    const cut = ledger();
    expect(
      await failure(transcriber(provider(() => new Response("{not json", { status: 200 })).send, cut).transcribe(TEN_SECONDS, { format: "m4a" })),
    ).toMatchObject({
      code: "unavailable",
    });
    expect(cut.booked).toEqual(lostCall);

    const late = ledger();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("timed out", "TimeoutError")));
    const never: TranscribeFetch = () => new Promise<Response>(() => undefined);
    expect(await failure(transcriber(never, late).transcribe(TEN_SECONDS, { format: "m4a" }))).toMatchObject({ code: "unavailable" });
    expect(late.booked).toEqual(lostCall);
  });

  test("an error holds nothing of the key, the audio, the terms or the provider's words", async () => {
    const secret = "my private words";
    const failures = [
      new Response(`${secret} ${KEY}`, { status: 500 }),
      new Response(`${secret} ${KEY}`, { status: 400 }),
      new Response(`${secret} ${KEY}`, { status: 429 }),
    ];
    for (const response of failures) {
      const error = await failure(transcriber(() => Promise.resolve(response)).transcribe(AUDIO, { format: "m4a", terms: `Names and terms: ${secret}.` }));
      const shown = JSON.stringify(error, Object.getOwnPropertyNames(error)) + String(error);
      expect(shown).not.toContain(secret);
      expect(shown).not.toContain(KEY);
      expect(shown).not.toContain(btoa(String.fromCharCode(...AUDIO)));
    }
    const thrown = await failure(transcriber(() => Promise.reject(new Error(`${secret} ${KEY}`))).transcribe(AUDIO, { format: "m4a" }));
    expect(String(thrown)).not.toContain(secret);
    expect(String(thrown)).not.toContain(KEY);
  });
});

describe("the env", () => {
  test("is nothing without the key or the endpoint, or with a model or endpoint that is malformed", () => {
    const send = provider(ok(ANSWER)).send;
    expect(transcriberFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL }, send)).toBeUndefined();
    expect(transcriberFromEnv({ OPENROUTER_API_KEY: KEY }, send)).toBeUndefined();
    expect(transcriberFromEnv({ ...WITH_KEY, OPENROUTER_API_KEY: "" }, send)).toBeUndefined();
    expect(transcriberFromEnv({ ...WITH_KEY, MODEL_BASE_URL: "http://insecure.example" }, send)).toBeUndefined();
    expect(transcriberFromEnv({ ...WITH_KEY, TRANSCRIPTION_MODEL_ID: "not a model id" }, send)).toBeUndefined();
  });

  test("needs no turn model", () => {
    expect(transcriberFromEnv(WITH_KEY, provider(ok(ANSWER)).send)).toBeDefined();
  });
});

describe("tidyTranscript", () => {
  test.each([
    ["Bart?  I'm", "Bart? I'm"],
    ["a   b\t\tc", "a b c"],
    ["  leading and trailing  ", "leading and trailing"],
    ["one.  \n  Two.", "one.\nTwo."],
    ["first\r\nsecond\rthird", "first\nsecond\nthird"],
    ["para\n\n\n\n\npara", "para\n\npara"],
    ["list:\n- a\n- b", "list:\n- a\n- b"],
    ["내일  만나요.  좋아요", "내일 만나요. 좋아요"],
    ["", ""],
    ["   ", ""],
  ])("%j becomes %j", (heard, written) => {
    expect(tidyTranscript(heard)).toBe(written);
  });

  test("a hundred thousand spaces take no time", () => {
    const started = performance.now();
    expect(tidyTranscript(`a${" ".repeat(100_000)}\n${" ".repeat(100_000)}b`)).toBe("a\nb");
    expect(tidyTranscript(" ".repeat(200_000))).toBe("");
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("a full-width space between sentences becomes one space too", () => {
    expect(tidyTranscript("끝.\u3000\u3000다음")).toBe("끝. 다음");
  });

  test("keeps a single space and a line break the engine wrote", () => {
    expect(tidyTranscript("a b\nc d")).toBe("a b\nc d");
  });
});

describe("Groq direct, when its key is set", () => {
  const WithGroq: TranscribeEnv = { ...WITH_KEY, GROQ_API_KEY: "gsk-test-key" };

  interface SentForm {
    readonly url: string;
    readonly headers: Headers;
    readonly form: FormData;
  }

  function groq(answer: () => Response | Promise<Response>): { readonly send: TranscribeFetch; readonly sent: SentForm[] } {
    const sent: SentForm[] = [];
    const send: TranscribeFetch = async (url, init) => {
      sent.push({ url, headers: new Headers(init.headers), form: init.body as FormData });
      return await answer();
    };
    return { send, sent };
  }

  test("uploads the take as a multipart form to Groq with Groq's key, and nothing OpenRouter's", async () => {
    const { send, sent } = groq(ok({ text: " Hey Bart.  I'm late. " }));
    const heard = await transcriber(send, undefined, undefined, WithGroq).transcribe(AUDIO, { format: "m4a", terms: "Names and terms: Sylo.", language: "en" });
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect([...(request?.headers.entries() ?? [])]).toEqual([["authorization", "Bearer gsk-test-key"]]);
    expect(request?.form.get("model")).toBe(GROQ_TRANSCRIPTION_MODEL);
    expect(request?.form.get("prompt")).toBe("Names and terms: Sylo.");
    expect(request?.form.get("language")).toBe("en");
    const file = request?.form.get("file");
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe("voice.m4a");
    expect((file as File).type).toBe("audio/mp4");
    expect(new Uint8Array(await (file as File).arrayBuffer())).toEqual(AUDIO);
    expect([...(request?.form.keys() ?? [])].sort()).toEqual(["file", "language", "model", "prompt"]);
    // the answer is tidied like any other
    expect(heard.text).toBe("Hey Bart. I'm late.");
  });

  test("leaves out the prompt and the language when there are none, and ignores TRANSCRIPTION_MODEL_ID", async () => {
    const { send, sent } = groq(ok({ text: "ok" }));
    await transcriber(send, undefined, undefined, { ...WithGroq, TRANSCRIPTION_MODEL_ID: "mistralai/voxtral-small-transcribe-3-0" }).transcribe(AUDIO, {
      format: "webm",
      terms: " ",
    });
    expect([...(sent[0]?.form.keys() ?? [])].sort()).toEqual(["file", "model"]);
    expect(sent[0]?.form.get("model")).toBe(GROQ_TRANSCRIPTION_MODEL);
  });

  test("books Groq's price, at least ten seconds, since its answer reports neither cost nor seconds", async () => {
    const guard = ledger();
    const { send } = groq(ok({ text: "hi" }));
    await transcriber(send, guard, undefined, WithGroq).transcribe(AUDIO, { format: "m4a" });
    expect(guard.booked).toEqual([[Math.round(GROQ_MINIMUM_SECONDS * GROQ_USD_PER_SECOND * 1e6) / 1e6, 1]]);
    const longer = ledger();
    await transcriber(send, longer, undefined, WithGroq).transcribe(new Uint8Array(90_000).fill(9), { format: "m4a" });
    expect(longer.booked).toEqual([[Math.round(30 * GROQ_USD_PER_SECOND * 1e6) / 1e6, 1]]);
  });

  test("refusals and breaks map as they do for OpenRouter, and are booked", async () => {
    const GroqOnly: TranscribeEnv = { GROQ_API_KEY: "gsk-test-key" };
    for (const [status, code] of [
      [401, "unavailable"],
      [403, "unavailable"],
      [429, "busy"],
      [413, "too_large"],
      [400, "invalid"],
      [500, "unavailable"],
    ] as const) {
      const guard = ledger();
      const { send } = groq(() => new Response("{}", { status }));
      const error = await failure(transcriber(send, guard, undefined, GroqOnly).transcribe(AUDIO, { format: "m4a" }));
      expect(error).toBeInstanceOf(TranscribeError);
      expect((error as TranscribeError).code).toBe(code);
      expect(guard.booked).toHaveLength(status === 500 ? 1 : 0);
    }
  });

  describe("with both keys set", () => {
    // Groq is asked first; the answer for each url is picked by its host.
    function both(groqAnswer: () => Response, openRouterAnswer: () => Response) {
      const urls: string[] = [];
      const send: TranscribeFetch = async (url) => {
        urls.push(url);
        return url.startsWith("https://api.groq.com") ? groqAnswer() : openRouterAnswer();
      };
      return { send, urls };
    }

    test.each([401, 403, 429, 500, 503])("a Groq %i hands the take to OpenRouter, booking only what was billed", async (status) => {
      const guard = ledger();
      const { send, urls } = both(
        () => new Response("{}", { status }),
        () => Response.json(ANSWER),
      );
      const heard = await transcriber(send, guard, undefined, WithGroq).transcribe(AUDIO, { format: "m4a" });
      expect(heard.text).toBe("Hey Sylo, are we on for lunch?");
      expect(urls).toHaveLength(2);
      expect(urls[1]).toBe(`${env.MODEL_BASE_URL}/audio/transcriptions`);
      expect(guard.booked).toHaveLength(status >= 500 ? 2 : 1);
    });

    test.each([400, 413])("a Groq %i is final: OpenRouter would fare no better", async (status) => {
      const { send, urls } = both(
        () => new Response("{}", { status }),
        () => Response.json(ANSWER),
      );
      const error = await failure(transcriber(send, undefined, undefined, WithGroq).transcribe(AUDIO, { format: "m4a" }));
      expect((error as TranscribeError).code).toBe(status === 400 ? "invalid" : "too_large");
      expect(urls).toHaveLength(1);
    });

    test("a day limit stops both, and a Groq answer is not repeated on OpenRouter", async () => {
      const { send, urls } = both(
        () => Response.json({ text: "from groq" }),
        () => Response.json(ANSWER),
      );
      expect((await transcriber(send, undefined, undefined, WithGroq).transcribe(AUDIO, { format: "m4a" })).text).toBe("from groq");
      expect(urls).toHaveLength(1);
      const stopped = await failure(transcriber(send, ledger(false), undefined, WithGroq).transcribe(AUDIO, { format: "m4a" }));
      expect((stopped as TranscribeError).code).toBe("day_limit");
      expect(urls).toHaveLength(1);
    });

    test("when OpenRouter fails too, its error is the one reported", async () => {
      const { send } = both(
        () => new Response("{}", { status: 429 }),
        () => new Response("{}", { status: 413 }),
      );
      const error = await failure(transcriber(send, undefined, undefined, WithGroq).transcribe(AUDIO, { format: "m4a" }));
      expect((error as TranscribeError).code).toBe("too_large");
    });
  });

  test("sends a language Groq takes (two letters) and leaves out any other", () => {
    expect(transcriptionForm("m", AUDIO, { format: "m4a", language: "ko" }).get("language")).toBe("ko");
    expect(transcriptionForm("m", AUDIO, { format: "m4a", language: "en-US" }).has("language")).toBe(false);
    expect(transcriptionForm("m", AUDIO, { format: "m4a", language: "EN" }).has("language")).toBe(false);
  });

  test("an error holds nothing of the key or the words", async () => {
    const { send } = groq(() => {
      throw new Error("gsk-test-key Names and terms: Sylo");
    });
    const error = await failure(transcriber(send, undefined, undefined, WithGroq).transcribe(AUDIO, { format: "m4a", terms: "Names and terms: Sylo." }));
    expect(JSON.stringify([(error as Error).message, (error as Error).name])).not.toContain("gsk-test-key");
    expect((error as Error).message).not.toContain("Sylo");
  });

  test("is there with only its key, wins over OpenRouter's, and falls back to OpenRouter without it", () => {
    expect(transcriberFromEnv({ GROQ_API_KEY: "gsk-test-key" })).toBeDefined();
    expect(transcriberFromEnv({ ...WITH_KEY, GROQ_API_KEY: "" })).toBeDefined();
    expect(transcriberFromEnv({ MODEL_BASE_URL: env.MODEL_BASE_URL, GROQ_API_KEY: "" })).toBeUndefined();
    expect(transcriptionForm("m", AUDIO, { format: "ogg" }).get("file")).toBeInstanceOf(File);
  });

  test("OpenRouter's request is unchanged while the key is absent", async () => {
    const { send, sent } = provider(ok(ANSWER));
    await transcriber(send, undefined, undefined, WITH_KEY).transcribe(AUDIO, { format: "m4a" });
    expect(sent[0]?.url).toBe(`${env.MODEL_BASE_URL}/audio/transcriptions`);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });
});
