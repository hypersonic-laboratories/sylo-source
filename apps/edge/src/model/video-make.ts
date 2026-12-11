// A short clip from words, or from a picture brought to life: the only code that sends a video request. It goes through OpenRouter's video API on the model's own
// endpoint and key (submit, poll, download), under the same account guard as every paid call: the day is asked before anything leaves and the cost is booked after.
//
// NOT ZERO RETENTION. Every other model call and picture is sent with `zdr: true` and `data_collection: "deny"`, checked in code before it leaves. A video cannot be:
// OpenRouter says in writing that video generation is not eligible for zero data retention (the provider keeps the clip briefly so the asker can fetch it) and routes
// none when `zdr` is set. The person's owner decided to accept that for clips until a zero-retention route exists (Cloudflare AI Gateway's Unified Billing lists video
// models as zero retention but needs prepaid credits; fal and xAI need an agreement or a new key). Everything provider-specific is behind `VideoMaker`, so that route
// replaces this file's `makeOnce` alone. `VIDEO_RETENTION` names the fact, and the desk's log and the docs repeat it. At home the relay's gateway makes the clip
// with this same code (the home spec, rule 27's `video`), so the route and its retention are the same wherever the Sylo lives.
//
// Nothing in a request names the person, and no error carries a word of the prompt or a byte of a picture.

import type { VideoStyle } from "@sylo/cli/context";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { sleep, untilAborted } from "./abort.ts";
import { ModelConfig, type ModelEnv } from "./config.ts";
import { categoryOf, type HomeGateway, jsonBody, limited, signalOf } from "./home-gateway.ts";
import type { SpendGuard } from "./spend.ts";

/** How a clip's provider treats what it is sent. It keeps the clip for the asker to fetch, so this route is not a zero-retention one (see the top of this file). */
export const VIDEO_RETENTION = "retained" as const;

/**
 * Hailuo 3 Max (MiniMax) at 768p for five seconds: $0.08 a second, so $0.40 a clip, about 14 seconds to make (measured), 5 to 6 MB. It takes words, or a picture as
 * the clip's first frame, in 16:9, 9:16 and 1:1. OpenRouter lists no "Fast" variant of Hailuo 2.3; this one is the family's cheaper, faster model, and its 480p
 * ($0.05 a second) is the draft price. Hailuo 2.3 (1080p, 16:9 only, 6 or 10 seconds, $0.0817 a second: $0.49 for the shortest) is the dearer alternative.
 */
export const VIDEO_MODEL = "minimax/hailuo-3-max";
export const VIDEO_RESOLUTION = "768p";
/** A clip's length: fixed, so its size stays under a file's 10 MiB (a 768p clip of 5 seconds is 5 to 6.5 MB) and its price is known. */
export const VIDEO_SECONDS = 5;
/** What a clip is booked at when the provider reports no cost (or its answer never came whole): the model's price for the length, rounded up. */
export const ESTIMATE_VIDEO_USD = 0.45;
/** The most bytes of a clip that are kept: a file in the person's Files is 10 MiB at most. */
export const MAX_VIDEO_BYTES = 10_485_760;
/** How long a clip may take from request to download. Measured: about 15 seconds; the rest is room for a busy hour. */
export const VIDEO_TIMEOUT_MS = 300_000;
/** The wait between asking after a clip. */
export const VIDEO_POLL_MS = 3_000;
/** The most bytes read of a status answer. */
const MAX_STATUS_BYTES = 65_536;

/** The shapes a clip can have, by the aspect ratio the model makes. */
export const VIDEO_SHAPES = Object.freeze({ wide: "16:9", tall: "9:16", square: "1:1" } as const);
export type VideoShape = keyof typeof VIDEO_SHAPES;

/** The looks a clip may be asked to have, in the words that are added to the prompt. Never a model's or an artist's name. */
export const STYLE_WORDS: Readonly<Record<VideoStyle, string>> = Object.freeze({
  cinematic: "cinematic film look, shallow depth of field, dramatic lighting, smooth camera movement",
  anime: "hand-drawn anime style, expressive linework, soft painted backgrounds",
  claymation: "stop-motion claymation, handmade clay figures, visible fingerprints, warm studio light",
  watercolour: "moving watercolour painting, soft bleeding washes of colour, paper texture",
  "vintage-film": "vintage 16mm film, grain, faded warm colours, gentle flicker",
  "3d-animation": "polished 3D animated feature film, soft global illumination, rounded friendly shapes",
  sketch: "animated pencil sketch, loose graphite lines on paper, boiling line motion",
});

/** The prompt with its look: the person's own words first, the style after, so a style never replaces what they asked for. */
export function styledPrompt(prompt: string, style?: VideoStyle): string {
  return style === undefined ? prompt : `${prompt.trim()}. Style: ${STYLE_WORDS[style]}.`;
}

/** The picture a clip starts from: its bytes and type. */
export interface VideoSource {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/webp" | "image/jpeg" | "image/png";
}

export interface VideoRequest {
  readonly prompt: string;
  readonly shape?: VideoShape;
  readonly style?: VideoStyle;
  /** The picture to bring to life: the clip's first frame. */
  readonly source?: VideoSource;
}

export interface MadeVideo {
  readonly bytes: Uint8Array;
  readonly costUsd: number;
  readonly seconds: number;
}

export type VideoFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where a clip reports what it cost, in USD: a run's spend meter. */
export interface VideoSpend {
  add(costUsd: number): void;
}

export interface VideoMaker {
  make(request: VideoRequest, signal?: AbortSignal): Promise<MadeVideo>;
}

export type VideoCode = "unavailable" | "busy" | "day_limit" | "refused" | "none" | "lost";

const MESSAGES = Object.freeze({
  unavailable: "The video service didn't answer.",
  busy: "The video service is busy.",
  day_limit: "The account's day of paid work is used up.",
  refused: "The video service would not make that.",
  none: "The video service answered with no clip.",
  lost: "The video request left but its answer never arrived.",
} as const satisfies Record<VideoCode, string>);

/** A clip that could not be made. The message is fixed per code and holds nothing of the prompt or the picture. */
export class VideoError extends Error {
  readonly code: VideoCode;
  /** True when the service ran a clip for this request and it was booked, whatever the code says: its place in the day is then kept. */
  readonly booked: boolean;
  /** The provider's HTTP status when it answered with one that ended the request: a number, for the log, never a body. */
  readonly status: number | undefined;

  constructor(code: VideoCode, options?: { cause?: unknown; booked?: boolean; status?: number }) {
    super(MESSAGES[code], options);
    this.name = "VideoError";
    this.code = code;
    this.booked = options?.booked ?? false;
    this.status = options?.status;
  }
}

/** The clip maker, or undefined while no key is set (a clip then answers `unavailable`). At home it asks the relay's gateway, which makes it here. */
export function videoMakerFromEnv(
  env: ModelEnv,
  send: VideoFetch = (url, init) => fetch(url, init),
  spend?: VideoSpend,
  guard?: SpendGuard,
  pollMs: number = VIDEO_POLL_MS,
): VideoMaker | undefined {
  const gateway = env.HOME_GATEWAY;
  if (gateway !== undefined) {
    return homeVideoMaker(gateway, guard);
  }
  if (env.MODEL_BASE_URL === undefined || env.MODEL_BASE_URL === "" || env.OPENROUTER_API_KEY === undefined || env.OPENROUTER_API_KEY === "") {
    return undefined;
  }
  let config: ModelConfig;
  try {
    // ModelConfig checks the endpoint, the key and the model id and keeps the key private.
    config = new ModelConfig({ model: VIDEO_MODEL, baseUrl: env.MODEL_BASE_URL, apiKey: env.OPENROUTER_API_KEY });
  } catch {
    return undefined;
  }
  return { make: (request, signal) => makeOnce(config, send, spend, guard, request, signal, pollMs) };
}

export interface VideoBody {
  readonly model: string;
  readonly prompt: string;
  readonly resolution: string;
  readonly duration: number;
  readonly aspect_ratio: string;
  readonly frame_images?: readonly [{ readonly type: "image_url"; readonly image_url: { readonly url: string }; readonly frame_type: "first_frame" }];
}

/** How the gateway's `video` row names each shape (the home spec, rule 27). */
const HOME_SHAPES = Object.freeze({ square: "square", tall: "portrait", wide: "landscape" } as const);

/**
 * Clips at home, through the gateway's `video` row: the words, the shape, the look and the picture to start from; the clip back as the service made it. The relay books
 * it in the account's ledger, so nothing is booked here. A clip cut on its way may have been billed, so its place in the day is kept, as in the cloud.
 */
function homeVideoMaker(gateway: HomeGateway, guard: SpendGuard | undefined): VideoMaker {
  return {
    async make(request, signal) {
      const body = {
        prompt: request.prompt,
        shape: HOME_SHAPES[request.shape ?? "wide"],
        ...(request.style === undefined ? {} : { style: request.style }),
        ...(request.source === undefined ? {} : { input: encodeBase64url(request.source.bytes) }),
      };
      const call = { role: "video", category: categoryOf(guard, "video"), feature: "video", body: jsonBody(body), ...signalOf(signal) } as const;
      const response = await gateway.call(call).catch((error: unknown) => {
        throw new VideoError(limited(error) ? "day_limit" : "unavailable", { cause: error });
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new VideoError("unavailable");
      }
      let bytes: Uint8Array | undefined;
      try {
        bytes = await bounded(response, MAX_VIDEO_BYTES);
      } catch (error) {
        throw new VideoError("lost", { cause: error, booked: true });
      }
      if (bytes === undefined || !looksLikeMp4(bytes)) {
        throw new VideoError("none", { booked: true });
      }
      return { bytes, costUsd: 0, seconds: VIDEO_SECONDS };
    },
  };
}

/** The request body for one clip: the words with their look, the picture to start from if there is one, and no user or session id. */
export function videoBody(model: string, request: VideoRequest): VideoBody {
  return {
    model,
    prompt: styledPrompt(request.prompt, request.style),
    resolution: VIDEO_RESOLUTION,
    duration: VIDEO_SECONDS,
    aspect_ratio: VIDEO_SHAPES[request.shape ?? "wide"],
    ...(request.source === undefined
      ? {}
      : {
          frame_images: [
            { type: "image_url", image_url: { url: `data:${request.source.mimeType};base64,${base64(request.source.bytes)}` }, frame_type: "first_frame" },
          ] as const,
        }),
  };
}

/** The runtime half of the guarantee that matters here: the exact object about to be sent carries no identifier, and none of the routing a zero-retention call carries (which this route cannot honour). */
export function assertAnonymousVideo(body: object): void {
  for (const field of ["user", "session_id", "metadata", "callback_url", "provider"]) {
    if (field in body) {
      throw new TypeError(`the video request carries \`${field}\``);
    }
  }
}

// Slices of a multiple of 3 bytes encode to base64 with no padding between them, so the pieces join into one string without a whole-picture binary string.
const BASE64_SLICE = 0x6000;

function base64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_SLICE) {
    pieces.push(btoa(String.fromCharCode(...bytes.subarray(at, at + BASE64_SLICE))));
  }
  return pieces.join("");
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/u;

/** What one finished clip cost in USD: as reported, else the estimate. */
export function videoCost(payload: unknown): number {
  const reported = member(member(payload, "usage"), "cost");
  return typeof reported === "number" && Number.isFinite(reported) && reported > 0 ? reported : ESTIMATE_VIDEO_USD;
}

/** Reads a body no further than `limit` bytes; past that it is refused whole, so a huge answer never fills the isolate's memory. */
async function bounded(response: Response, limit: number): Promise<Uint8Array | undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

async function jsonOf(response: Response): Promise<unknown> {
  const bytes = await bounded(response, MAX_STATUS_BYTES);
  if (bytes === undefined) {
    throw new VideoError("none");
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function failure(status: number): VideoError {
  if (status === 429 || status === 402) {
    return new VideoError("busy", { status });
  }
  if (status === 400 || status === 403 || status === 422) {
    return new VideoError("refused", { status });
  }
  return new VideoError("unavailable", { status });
}

/** An MP4 starts with a box whose type, at byte 4, is `ftyp`. */
export function looksLikeMp4(bytes: Uint8Array): boolean {
  return bytes.length > 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
}

type Call = (url: string, init: RequestInit) => Promise<Response>;

async function makeOnce(
  config: ModelConfig,
  send: VideoFetch,
  spend: VideoSpend | undefined,
  guard: SpendGuard | undefined,
  request: VideoRequest,
  signal: AbortSignal | undefined,
  pollMs: number,
): Promise<MadeVideo> {
  // The account's day of paid work is used up (the ceiling every model call, search and picture is held to): refused before anything leaves.
  if (guard?.allows() === false) {
    throw new VideoError("day_limit");
  }
  const body = videoBody(config.model, request);
  assertAnonymousVideo(body);
  const deadline = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(VIDEO_TIMEOUT_MS)]);
  const headers = new Headers([["authorization", config.authorization()]]);
  if (signal?.aborted === true) {
    throw signal.reason;
  }
  // `redirect: "manual"`: a 3xx is never followed, so the prompt, the picture and the key go nowhere but the endpoint; it answers `unavailable`.
  const call: Call = (url, init) => untilAborted(send(url, { ...init, signal: deadline, redirect: "manual" }), deadline);
  // A request that left and got no whole answer may have been accepted: it is booked at the estimate and keeps its place in the day. So is a job that is
  // never seen finished, since a stop, a timeout or a lost connection does not cancel or unbill it at the service.
  const id = await submit(call, `${config.baseUrl}/videos`, headers, JSON.stringify(body), deadline).catch((error: unknown) => {
    throw error instanceof VideoError ? error : lost(guard, spend, error);
  });
  const finished = await untilFinished(call, `${config.baseUrl}/videos/${id}`, headers, deadline, pollMs).catch((error: unknown) => {
    throw error instanceof VideoError && error.code === "refused" ? error : lost(guard, spend, error);
  });
  const costUsd = videoCost(finished);
  book(guard, spend, costUsd);
  const bytes = await download(call, `${config.baseUrl}/videos/${id}/content?index=0`, headers, deadline);
  return { bytes, costUsd, seconds: VIDEO_SECONDS };
}

/** Sends the request: the job's id. */
async function submit(call: Call, url: string, headers: Headers, json: string, deadline: AbortSignal): Promise<string> {
  const submitted = await call(url, { method: "POST", headers: new Headers([...headers, ["content-type", "application/json"]]), body: json });
  if (!submitted.ok) {
    await submitted.body?.cancel();
    throw failure(submitted.status);
  }
  const id = member(await untilAborted(jsonOf(submitted), deadline), "id");
  if (typeof id !== "string" || !JOB_ID.test(id)) {
    throw new VideoError("none");
  }
  return id;
}

/** The finished clip's bytes. The clip is already booked, so every failure here keeps its place in the day. */
async function download(call: Call, url: string, headers: Headers, deadline: AbortSignal): Promise<Uint8Array> {
  let bytes: Uint8Array | undefined;
  try {
    const content = await call(url, { method: "GET", headers });
    if (!content.ok) {
      await content.body?.cancel();
      throw new VideoError("unavailable", { booked: true, status: content.status });
    }
    bytes = await untilAborted(bounded(content, MAX_VIDEO_BYTES), deadline);
  } catch (error) {
    throw error instanceof VideoError ? error : new VideoError("lost", { cause: error, booked: true });
  }
  if (bytes === undefined || !looksLikeMp4(bytes)) {
    throw new VideoError("none", { booked: true });
  }
  return bytes;
}

/** Asks after the job until it is done: its final status answer. A failed job was not billed and is `refused`; a job that never finishes is the caller's `lost`. */
async function untilFinished(call: Call, url: string, headers: Headers, deadline: AbortSignal, pollMs: number): Promise<unknown> {
  for (;;) {
    await sleep(pollMs, deadline);
    const polled = await call(url, { method: "GET", headers });
    if (!polled.ok) {
      await polled.body?.cancel();
      // A status the service cannot give for a moment is asked again; a refusal of the job itself ends it.
      if (polled.status === 429 || polled.status >= 500) {
        continue;
      }
      throw new VideoError("unavailable", { status: polled.status });
    }
    const answer = await untilAborted(jsonOf(polled), deadline);
    const status = member(answer, "status");
    if (status === "completed") {
      return answer;
    }
    if (status === "failed") {
      throw new VideoError("refused");
    }
  }
}

function lost(guard: SpendGuard | undefined, spend: VideoSpend | undefined, error: unknown): VideoError {
  book(guard, spend, ESTIMATE_VIDEO_USD);
  return new VideoError("lost", { cause: error, booked: true });
}

/** Counted once the service finished the clip, whatever the download holds: it made and billed it. */
function book(guard: SpendGuard | undefined, spend: VideoSpend | undefined, costUsd: number): void {
  spend?.add(costUsd);
  guard?.record(costUsd, 1);
}
