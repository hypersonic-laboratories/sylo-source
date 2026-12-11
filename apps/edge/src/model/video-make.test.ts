// The clip maker in workerd: built from env, submitting, polling and downloading through a fetch that is mocked (a recorded shape of OpenRouter's video API),
// with the cost booked under the account's guard, no identifier in a request, and no word of the prompt or byte of a picture in an error. The route is not zero
// retention, and a test says so rather than letting the picture routing be assumed.
import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import { type HomeGateway, HomeGatewayRefused } from "./home-gateway.ts";
import type { SpendGuard } from "./spend.ts";
import {
  assertAnonymousVideo,
  ESTIMATE_VIDEO_USD,
  looksLikeMp4,
  MAX_VIDEO_BYTES,
  STYLE_WORDS,
  styledPrompt,
  VIDEO_MODEL,
  VIDEO_RETENTION,
  VIDEO_SECONDS,
  VIDEO_SHAPES,
  VideoError,
  type VideoFetch,
  videoBody,
  videoCost,
  videoMakerFromEnv,
} from "./video-make.ts";

const KEY = "sk-or-test-key";
const WITH_KEY = { MODEL_BASE_URL: env.MODEL_BASE_URL, OPENROUTER_API_KEY: KEY };
const PROMPT = "a paper boat on a rainy street, zanzibar";
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4, 5]);
const JOB = "gen-vid-123-abc";

interface Sent {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown> | undefined;
}

interface Script {
  readonly submit?: () => Response;
  readonly polls?: (() => Response)[];
  readonly content?: () => Response;
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const done = (cost?: number): Response =>
  json({
    id: JOB,
    status: "completed",
    unsigned_urls: [`https://example.invalid/videos/${JOB}/content?index=0`],
    ...(cost === undefined ? {} : { usage: { cost } }),
  });

/** A scripted OpenRouter: the submit, then each poll in turn (the last repeats), then the content. */
function provider(script: Script = {}): { readonly send: VideoFetch; readonly sent: Sent[]; readonly redirects: (string | undefined)[] } {
  const sent: Sent[] = [];
  const redirects: (string | undefined)[] = [];
  let polled = 0;
  const send: VideoFetch = async (url, init) => {
    redirects.push(init.redirect);
    sent.push({
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
    });
    if (init.method === "POST") {
      return script.submit?.() ?? json({ id: JOB, status: "pending" });
    }
    if (url.includes("/content")) {
      return script.content?.() ?? new Response(MP4);
    }
    const polls = script.polls ?? [() => json({ id: JOB, status: "in_progress" }), () => done(0.4)];
    const next = polls[Math.min(polled, polls.length - 1)] as () => Response;
    polled += 1;
    return next();
  };
  return { send, sent, redirects };
}

function guard(over: Partial<SpendGuard> = {}): SpendGuard & { readonly booked: [number, number | undefined][] } {
  const booked: [number, number | undefined][] = [];
  return { allows: () => true, record: (usd, calls) => void booked.push([usd, calls]), booked, ...over };
}

const FAST = 1;

describe("the clip maker's route", () => {
  test("is the one that is not zero retention, and says so", () => {
    expect(VIDEO_RETENTION).toBe("retained");
  });

  test("is built only with a key and an endpoint, or at home with the gateway and no key", () => {
    expect(videoMakerFromEnv({ ...WITH_KEY, OPENROUTER_API_KEY: "" })).toBeUndefined();
    expect(videoMakerFromEnv({ OPENROUTER_API_KEY: KEY })).toBeUndefined();
    expect(videoMakerFromEnv({ HOME_GATEWAY: { call: async () => new Response() } })).toBeDefined();
    expect(videoMakerFromEnv(WITH_KEY)).toBeDefined();
  });
});

type GatewayCall = Parameters<HomeGateway["call"]>[0];

/** A home's gateway that answers each call with `answer`, and the calls it took. */
function gateway(answer: (call: GatewayCall) => Promise<Response>): { readonly gateway: HomeGateway; readonly calls: GatewayCall[] } {
  const calls: GatewayCall[] = [];
  return {
    gateway: {
      call: async (call) => {
        calls.push(call);
        return await answer(call);
      },
    },
    calls,
  };
}

const clipAnswer = (bytes: Uint8Array = MP4): Promise<Response> => Promise.resolve(new Response(bytes, { headers: { "content-type": "video/mp4" } }));

describe("making a clip at home", () => {
  test("asks the gateway's video row for the words, the shape, the look and the first frame, and books nothing itself", async () => {
    const { gateway: home, calls } = gateway(() => clipAnswer());
    const books = guard({ category: "video" });
    const maker = videoMakerFromEnv({ HOME_GATEWAY: home }, undefined, undefined, books);
    const made = await maker?.make({ prompt: PROMPT, shape: "tall", style: "anime", source: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" } });
    expect(made).toEqual({ bytes: MP4, costUsd: 0, seconds: VIDEO_SECONDS });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ role: "video", category: "video", feature: "video" });
    // The words and the look go apart, so the gateway adds the look's words as the cloud's maker does; no model, key or length is the runtime's to name.
    expect(JSON.parse(new TextDecoder().decode(calls[0]?.body))).toEqual({ prompt: PROMPT, shape: "portrait", style: "anime", input: "AQID" });
    expect(books.booked).toEqual([]);
  });

  test("a clip from words alone is wide, as in the cloud", async () => {
    const { gateway: home, calls } = gateway(() => clipAnswer());
    await videoMakerFromEnv({ HOME_GATEWAY: home })?.make({ prompt: PROMPT });
    expect(JSON.parse(new TextDecoder().decode(calls[0]?.body))).toEqual({ prompt: PROMPT, shape: "landscape" });
  });

  test("the account's limits are its day's limit, and any other refusal is unavailable, neither booked", async () => {
    for (const [code, expected] of [
      ["no_sparks", "day_limit"],
      ["limit_reached", "day_limit"],
      ["provider_failed", "unavailable"],
      ["unknown_role", "unavailable"],
    ] as const) {
      const { gateway: home } = gateway(() => Promise.reject(new HomeGatewayRefused(code)));
      const failed = await videoMakerFromEnv({ HOME_GATEWAY: home })
        ?.make({ prompt: PROMPT })
        .catch((error: unknown) => error);
      expect(failed, code).toBeInstanceOf(VideoError);
      expect(failed, code).toMatchObject({ code: expected, booked: false });
    }
  });

  test("an answer that isn't an MP4, is too large or is cut on its way may have been billed, so it keeps its place in the day", async () => {
    const cut = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(MP4);
        controller.error(new HomeGatewayRefused("provider_failed", "cut"));
      },
    });
    for (const [answer, code] of [
      [() => clipAnswer(new TextEncoder().encode("<html>not a clip</html>")), "none"],
      [() => clipAnswer(new Uint8Array(MAX_VIDEO_BYTES + 1)), "none"],
      [() => Promise.resolve(new Response(cut)), "lost"],
    ] as const) {
      const { gateway: home } = gateway(answer);
      const failed = await videoMakerFromEnv({ HOME_GATEWAY: home })
        ?.make({ prompt: PROMPT })
        .catch((error: unknown) => error);
      expect(failed, code).toMatchObject({ code, booked: true });
    }
  });
});

describe("making a clip", () => {
  test("submits, asks after the job, downloads the clip and books the reported cost once under the guard", async () => {
    const { send, sent, redirects } = provider();
    const spent: number[] = [];
    const account = guard();
    const made = await videoMakerFromEnv(WITH_KEY, send, { add: (usd) => void spent.push(usd) }, account, FAST)?.make({ prompt: PROMPT, shape: "tall" });
    expect(made?.bytes).toEqual(MP4);
    expect(made).toMatchObject({ costUsd: 0.4, seconds: VIDEO_SECONDS });
    expect(sent.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /api/v1/videos",
      `GET /api/v1/videos/${JOB}`,
      `GET /api/v1/videos/${JOB}`,
      `GET /api/v1/videos/${JOB}/content`,
    ]);
    expect(sent[0]?.body).toEqual({ model: VIDEO_MODEL, prompt: PROMPT, resolution: "768p", duration: 5, aspect_ratio: "9:16" });
    // the key goes to each call, and no redirect is followed
    expect(sent.every((call) => call.headers.get("authorization") === `Bearer ${KEY}`)).toBe(true);
    expect(redirects.every((mode) => mode === "manual")).toBe(true);
    // booked once, in the account's day and the run's meter, with one call
    expect(account.booked).toEqual([[0.4, 1]]);
    expect(spent).toEqual([0.4]);
  });

  test("sends the picture as the first frame, and the style after the person's own words", async () => {
    const { send, sent } = provider();
    await videoMakerFromEnv(WITH_KEY, send, undefined, guard(), FAST)?.make({
      prompt: "the dog wags its tail",
      shape: "wide",
      style: "claymation",
      source: { bytes: new Uint8Array([1, 2, 3]), mimeType: "image/webp" },
    });
    expect(sent[0]?.body).toMatchObject({
      prompt: `the dog wags its tail. Style: ${STYLE_WORDS.claymation}.`,
      aspect_ratio: "16:9",
      frame_images: [{ type: "image_url", image_url: { url: "data:image/webp;base64,AQID" }, frame_type: "first_frame" }],
    });
  });

  test("carries no identifier, no routing, no callback: the body is the model, the words, the length, the shape and a first frame", () => {
    const body = videoBody(VIDEO_MODEL, { prompt: PROMPT, source: { bytes: new Uint8Array([9]), mimeType: "image/png" } });
    expect(Object.keys(body).sort()).toEqual(["aspect_ratio", "duration", "frame_images", "model", "prompt", "resolution"]);
    expect(() => assertAnonymousVideo(body)).not.toThrow();
    for (const field of ["user", "session_id", "metadata", "callback_url", "provider"]) {
      expect(() => assertAnonymousVideo({ ...body, [field]: "x" }), field).toThrow(field);
    }
  });

  test("refuses before anything leaves when the account's day is used up", async () => {
    const { send, sent } = provider();
    const account = guard({ allows: () => false });
    await expect(videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)?.make({ prompt: PROMPT })).rejects.toMatchObject({ code: "day_limit" });
    expect(sent).toEqual([]);
    expect(account.booked).toEqual([]);
  });

  test("books the estimate when the service reports no cost", async () => {
    const { send } = provider({ polls: [() => done()] });
    const account = guard();
    const made = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)?.make({ prompt: PROMPT });
    expect(made?.costUsd).toBe(ESTIMATE_VIDEO_USD);
    expect(account.booked).toEqual([[ESTIMATE_VIDEO_USD, 1]]);
  });

  test("a job the service says failed is refused and is not booked", async () => {
    const { send } = provider({ polls: [() => json({ id: JOB, status: "failed", error: "moderation of zanzibar" })] });
    const account = guard();
    const error = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)
      ?.make({ prompt: PROMPT })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(VideoError);
    expect(error).toMatchObject({ code: "refused", booked: false });
    expect(String((error as Error).message)).not.toContain("zanzibar");
    expect(account.booked).toEqual([]);
  });

  test("a status at the submit is told in fixed words and booked as nothing", async () => {
    for (const [status, code] of [
      [429, "busy"],
      [402, "busy"],
      [400, "refused"],
      [422, "refused"],
      [500, "unavailable"],
      [302, "unavailable"],
    ] as const) {
      const account = guard();
      const { send } = provider({ submit: () => new Response("zanzibar", { status }) });
      const error = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)
        ?.make({ prompt: PROMPT })
        .catch((reason: unknown) => reason);
      expect(error, String(status)).toMatchObject({ code, booked: false, status });
      expect(String((error as Error).message)).not.toContain("zanzibar");
      expect(account.booked, String(status)).toEqual([]);
    }
  });

  test("a submit that left but never answered whole is booked at the estimate and keeps its place", async () => {
    const account = guard();
    const send: VideoFetch = async () => {
      throw new TypeError("connection dropped zanzibar");
    };
    const error = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)
      ?.make({ prompt: PROMPT })
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "lost", booked: true });
    expect(String((error as Error).message)).not.toContain("zanzibar");
    expect(account.booked).toEqual([[ESTIMATE_VIDEO_USD, 1]]);
  });

  test("a job whose id is not an id is not followed anywhere", async () => {
    const { send, sent } = provider({ submit: () => json({ id: "../../keys?x=1", status: "pending" }) });
    await expect(videoMakerFromEnv(WITH_KEY, send, undefined, guard(), FAST)?.make({ prompt: PROMPT })).rejects.toMatchObject({ code: "none" });
    expect(sent).toHaveLength(1);
  });

  test("a status that cannot be given for a moment is asked again", async () => {
    const { send, sent } = provider({ polls: [() => new Response("", { status: 503 }), () => new Response("", { status: 429 }), () => done(0.25)] });
    const made = await videoMakerFromEnv(WITH_KEY, send, undefined, guard(), FAST)?.make({ prompt: PROMPT });
    expect(made?.costUsd).toBe(0.25);
    expect(sent.filter((call) => call.method === "GET" && !call.url.includes("/content"))).toHaveLength(3);
  });

  test("a stop after the job exists books the estimate and keeps its place: the service may still bill it", async () => {
    const account = guard();
    const stop = new AbortController();
    const { send } = provider({
      polls: [
        () => {
          stop.abort(new Error("stopped"));
          return json({ id: JOB, status: "in_progress" });
        },
      ],
    });
    const error = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)
      ?.make({ prompt: PROMPT }, stop.signal)
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "lost", booked: true });
    expect(account.booked).toEqual([[ESTIMATE_VIDEO_USD, 1]]);
  });

  test("a clip that is not an MP4, is too large or will not download is booked, and kept in the day", async () => {
    for (const content of [
      () => new Response(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])),
      () => new Response(new Uint8Array(MAX_VIDEO_BYTES + 1)),
      () => new Response("", { status: 404 }),
    ]) {
      const account = guard();
      const { send } = provider({ content });
      const error = await videoMakerFromEnv(WITH_KEY, send, undefined, account, FAST)
        ?.make({ prompt: PROMPT })
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(VideoError);
      expect((error as VideoError).booked).toBe(true);
      expect(account.booked).toEqual([[0.4, 1]]);
    }
  });
});

describe("a clip's pieces", () => {
  test("every shape has an aspect ratio the model takes, and every look has words", () => {
    expect(VIDEO_SHAPES).toEqual({ wide: "16:9", tall: "9:16", square: "1:1" });
    expect(Object.values(STYLE_WORDS).every((words) => words.length > 20)).toBe(true);
    expect(styledPrompt("a boat")).toBe("a boat");
    expect(styledPrompt("a boat ", "anime")).toBe(`a boat. Style: ${STYLE_WORDS.anime}.`);
  });

  test("the cost is what the service reported when it is a price, else the estimate", () => {
    expect(videoCost({ usage: { cost: 0.4 } })).toBe(0.4);
    expect(videoCost({ usage: { cost: 0 } })).toBe(ESTIMATE_VIDEO_USD);
    expect(videoCost({ usage: { cost: "0.4" } })).toBe(ESTIMATE_VIDEO_USD);
    expect(videoCost({})).toBe(ESTIMATE_VIDEO_USD);
  });

  test("an MP4 is told by its box type", () => {
    expect(looksLikeMp4(MP4)).toBe(true);
    expect(looksLikeMp4(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(looksLikeMp4(new TextEncoder().encode("<html>not a clip at all</html>"))).toBe(false);
  });
});
