// A picture made from words, from pictures to follow or from a picture to change: the only code that sends a picture request. It goes through OpenRouter, on the
// model's own endpoint and key, under the same zero-retention routing as every model call (`provider.zdr` and `data_collection: deny`, checked before it leaves):
// words alone to one model and pictures given to another, each the one that was judged best at its job among the models that have a zero-retention endpoint. A
// deployment may instead pin one OpenRouter model for both, or the open-weight FLUX.2 [klein] 9B on Cloudflare's Workers AI, through the Worker's `AI` binding.
// Nothing in a request names the person, and no error carries a word of the prompt or a byte of a picture.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { untilAborted } from "./abort.ts";
import { ModelConfig, type ModelEnv } from "./config.ts";
import { categoryOf, type HomeGateway, jsonBody, limited, signalOf } from "./home-gateway.ts";
import { PRIVACY_ROUTING, PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

/** What the pictures need of the Workers AI binding: `run`, with no AI Gateway option, so no log or cache of the prompt or the pictures is kept anywhere. */
export interface PictureAi {
  run(model: string, inputs: { readonly multipart: { readonly body: ReadableStream<Uint8Array>; readonly contentType: string } }): Promise<unknown>;
}

export interface PictureEnv extends ModelEnv {
  /**
   * The one model that draws, for words and for pictures given: an OpenRouter slug (it must have a zero-retention endpoint, or every request is refused by
   * OpenRouter), or the Workers AI id `WORKERS_PICTURE_MODEL` (the only one drawn with on Workers AI, and only where `AI` is bound). Absent, words alone go to
   * `DRAW_PICTURE_MODEL` and pictures given go to `CHANGE_PICTURE_MODEL`.
   */
  readonly IMAGE_MODEL_ID?: string;
  /** Cloudflare Workers AI, used only where `IMAGE_MODEL_ID` names `WORKERS_PICTURE_MODEL`: in the account Sylo already runs in, no key, and no AI Gateway. */
  readonly AI?: PictureAi;
}

/**
 * Words alone: MAI-Image-2.6 (Microsoft, on Azure), about $0.039 a 1K picture and 25 seconds. It was ranked best of eight at drawing from words in two blind rounds
 * (docs/specs/commands/v1.md, rule 201), has a zero-retention endpoint on OpenRouter, and takes one picture at most, in JPEG or PNG, so never one to change.
 */
export const DRAW_PICTURE_MODEL = "microsoft/mai-image-2.6";
/**
 * Pictures given, to change or to follow: Gemini 3 Pro Image (Google, on Vertex), about $0.137 a 1K picture and 18 seconds, which takes up to 14 pictures. It was
 * ranked best at changing a picture and at using several in two blind rounds, ahead of Gemini 3.1 Flash Image ($0.067) and Flash Lite Image ($0.034), and has a
 * zero-retention endpoint on OpenRouter.
 */
export const CHANGE_PICTURE_MODEL = "google/gemini-3-pro-image";
/** Whether a model answers with a picture and no text, which OpenRouter asks for as `modalities: ["image"]`: the MAI-Image family. */
function pictureOnly(model: string): boolean {
  return model.startsWith("microsoft/mai-image-");
}

/** Whether a model takes pictures given: the MAI-Image family takes one at most, in JPEG or PNG, so none of the kind a request gives (WebP, up to four). */
function takesPictures(model: string): boolean {
  return !pictureOnly(model);
}
/**
 * FLUX.2 [klein] 9B (Black Forest Labs, distilled to 4 steps, open weights) on Workers AI: text to picture, one picture to change and up to four to follow, in
 * one model, at $0.015 for the first megapixel drawn, $0.002 for each more and $0.002 for each megapixel of picture given (Cloudflare's pricing page).
 */
export const WORKERS_PICTURE_MODEL = "@cf/black-forest-labs/flux-2-klein-9b";
/**
 * What a Workers AI picture is booked at, since it reports no price: $0.017 and $0.002 for each picture given. Its price list is $0.015 for the first megapixel drawn,
 * $0.002 for each more (1344 by 768 is 1.03) and $0.002 for each megapixel given, so with each picture given counted as a whole megapixel, though it is at most a
 * quarter of one, the dearest case (four given) is $0.0231 against the $0.025 booked.
 */
export const WORKERS_PICTURE_BASE_USD = 0.017;
export const WORKERS_PICTURE_SOURCE_USD = 0.002;
export function workersPictureUsd(sources: number): number {
  return WORKERS_PICTURE_BASE_USD + WORKERS_PICTURE_SOURCE_USD * sources;
}
/**
 * Workers AI answers some requests with `3043: Internal server error` within a fraction of a second (about 4 in 10 in the first measurement, nothing drawn), and
 * its output check flags some benign pictures (`3030`, after the picture is drawn) differently for each seed: so a picture is tried up to this many times, each with
 * a seed of its own. A flagged attempt ran, so it is booked; a 3043 did not.
 */
export const WORKERS_ATTEMPTS = 3;
/** The most pictures a picture may follow or change: Workers AI's four. */
export const PICTURE_SOURCES_MAX = 4;
/** Workers AI takes pictures given to it no larger than 512 by 512: the desk shrinks each to this side first. */
export const WORKERS_SOURCE_SIDE = 511;
/** What a Workers AI picture is drawn at, by shape: multiples of 16 within the model's 256 to 1920, about a megapixel each. */
export const WORKERS_SIZES = Object.freeze({ square: [1024, 1024], wide: [1344, 768], tall: [768, 1344] } as const);
export const PICTURE_TIMEOUT_MS = 90_000;
/** The most bytes of the answer's picture that are read: the drawing model's PNG of 1K is about a megabyte, and the Images binding takes 10 MiB. */
export const MAX_PICTURE_BYTES = 10_485_760;
/** The most bytes of the whole answer that are read: the picture as base64 text is a third more than its bytes, and the rest of the answer is small. */
export const MAX_ANSWER_BYTES = 15_728_640;

// What a picture is booked at when the provider reports no cost (or its answer never arrived whole): the 1K price of the model, rounded up, so the day is never
// under-counted; a model with no entry is booked at the dearest. A cost the provider does report is booked as reported.
export const ESTIMATE_PICTURE_USD = 0.15;
const ESTIMATES_USD: Readonly<Record<string, number>> = Object.freeze({ [DRAW_PICTURE_MODEL]: 0.05, [CHANGE_PICTURE_MODEL]: ESTIMATE_PICTURE_USD });

export function estimateUsd(model: string): number {
  return ESTIMATES_USD[model] ?? ESTIMATE_PICTURE_USD;
}

/** The shapes a picture can have, by the aspect ratio the model draws. */
export const PICTURE_SHAPES = Object.freeze({ square: "1:1", wide: "16:9", tall: "9:16" } as const);
export type PictureShape = keyof typeof PICTURE_SHAPES;

export type PictureFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where a picture reports what it cost, in USD: a run's spend meter. */
export interface PictureSpend {
  add(costUsd: number): void;
}

/** A picture given to the model: one to change, or one of several to follow. Its bytes and type. */
export interface PictureSource {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/webp" | "image/jpeg" | "image/png";
}

export interface PictureRequest {
  readonly prompt: string;
  readonly shape?: PictureShape;
  /** The pictures given: with one, the prompt says how to change it; with several, how to use them ("the dog of image 1 in the room of image 2"). */
  readonly sources?: readonly PictureSource[];
}

export interface MadePicture {
  readonly bytes: Uint8Array;
  readonly costUsd: number;
}

export interface PictureMaker {
  /** The most pictures a request may give. */
  readonly sourcesMax: number;
  /** The longest side, in pixels, a picture given must be shrunk to first; none where the model takes them as they are. */
  readonly sourceSide?: number;
  make(request: PictureRequest, signal?: AbortSignal): Promise<MadePicture>;
}

export type PictureCode = "unavailable" | "busy" | "day_limit" | "refused" | "unsupported" | "none" | "lost";

const MESSAGES = Object.freeze({
  unavailable: "The picture service didn't answer.",
  busy: "The picture service is busy.",
  day_limit: "The account's day of paid work is used up.",
  refused: "The picture service would not draw that.",
  unsupported: "The picture service here cannot change or follow pictures.",
  none: "The picture service answered with no picture.",
  lost: "The picture request left but its answer never arrived.",
} as const satisfies Record<PictureCode, string>);

/** A picture that could not be made. The message is fixed per code and holds nothing of the prompt or the picture. */
export class PictureError extends Error {
  readonly code: PictureCode;
  /** True when the service ran a picture for this request and it was booked, whatever the code says: its place in the day is then kept. */
  readonly booked: boolean;

  constructor(code: PictureCode, options?: { cause?: unknown; booked?: boolean }) {
    super(MESSAGES[code], options);
    this.name = "PictureError";
    this.code = code;
    this.booked = options?.booked ?? false;
  }
}

/** The picture maker, or undefined while no key is set (a picture then answers `unavailable`). */
export function pictureMakerFromEnv(
  env: PictureEnv,
  send: PictureFetch = (url, init) => fetch(url, init),
  spend?: PictureSpend,
  guard?: SpendGuard,
  build: typeof pictureBody = pictureBody,
): PictureMaker | undefined {
  // At home the gateway draws, with the model it chooses (the home spec, rule 27).
  if (env.HOME_GATEWAY !== undefined) {
    return homePictureMaker(env.HOME_GATEWAY, guard);
  }
  const named = env.IMAGE_MODEL_ID ?? "";
  // Only the model whose price is known here draws through Workers AI; any other `@cf/` id is not booked right, so it is not drawn with.
  if (named === WORKERS_PICTURE_MODEL) {
    return env.AI === undefined ? undefined : workersMaker(env.AI, WORKERS_PICTURE_MODEL, spend, guard);
  }
  if (
    named.startsWith("@cf/") ||
    env.MODEL_BASE_URL === undefined ||
    env.MODEL_BASE_URL === "" ||
    env.OPENROUTER_API_KEY === undefined ||
    env.OPENROUTER_API_KEY === ""
  ) {
    return undefined;
  }
  let draw: ModelConfig;
  let change: ModelConfig;
  try {
    // ModelConfig checks the endpoint, the key and the model id and keeps the key private.
    const configFor = (model: string) => new ModelConfig({ model, baseUrl: env.MODEL_BASE_URL as string, apiKey: env.OPENROUTER_API_KEY as string });
    draw = configFor(named || DRAW_PICTURE_MODEL);
    change = named === "" ? configFor(CHANGE_PICTURE_MODEL) : draw;
  } catch {
    return undefined;
  }
  return {
    sourcesMax: PICTURE_SOURCES_MAX,
    make: (request, signal) => makeOnce((request.sources?.length ?? 0) === 0 ? draw : change, send, spend, guard, request, signal, build),
  };
}

type WirePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface PictureBody {
  readonly model: string;
  readonly messages: readonly [{ readonly role: "user"; readonly content: readonly WirePart[] }];
  readonly modalities: readonly ["image"] | readonly ["image", "text"];
  readonly provider: typeof PRIVACY_ROUTING;
  readonly image_config?: { readonly aspect_ratio: string };
  readonly stream: false;
}

/** The request body for one picture: the model's privacy routing, the words and the picture to change if there is one, and no user or session id. */
export function pictureBody(model: string, request: PictureRequest): PictureBody {
  const parts: WirePart[] = [{ type: "text", text: request.prompt }];
  for (const source of request.sources ?? []) {
    parts.push({ type: "image_url", image_url: { url: `data:${source.mimeType};base64,${base64(source.bytes)}` } });
  }
  return {
    model,
    messages: [{ role: "user", content: parts }],
    modalities: pictureOnly(model) ? ["image"] : ["image", "text"],
    provider: PRIVACY_ROUTING,
    ...(request.shape === undefined ? {} : { image_config: { aspect_ratio: PICTURE_SHAPES[request.shape] } }),
    stream: false,
  };
}

/** The runtime half of the guarantee, as `assertPrivateRequest` is for a chat: the exact object about to be sent holds the routing and no identifier. */
export function assertPrivatePicture(body: PictureBody): void {
  const { zdr, data_collection: collection } = body.provider;
  if (zdr !== true || collection !== "deny") {
    throw new PrivacyOptionsError("the request allows data collection or retention");
  }
  for (const field of ["user", "session_id", "metadata"]) {
    if (field in body) {
      throw new PrivacyOptionsError(`the request carries \`${field}\``);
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

function unbase64(text: string): Uint8Array | undefined {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) {
      bytes[at] = binary.charCodeAt(at);
    }
    return bytes;
  } catch {
    return undefined;
  }
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

/** What one answered picture cost in USD: as reported, else the model's estimate. */
export function pictureCost(payload: unknown, model: string = CHANGE_PICTURE_MODEL): number {
  const reported = member(member(payload, "usage"), "cost");
  return typeof reported === "number" && Number.isFinite(reported) && reported > 0 ? reported : estimateUsd(model);
}

const DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u;

/** The first picture of the answer, as bytes: `choices[0].message.images[0].image_url.url`, a data URL. Undefined when it holds none. */
export function pictureOf(payload: unknown): Uint8Array | undefined {
  const choices = member(payload, "choices");
  const images = Array.isArray(choices) ? member(member(choices[0], "message"), "images") : undefined;
  const url = Array.isArray(images) ? member(member(images[0], "image_url"), "url") : undefined;
  const found = typeof url === "string" ? DATA_URL.exec(url) : null;
  const bytes = found === null ? undefined : unbase64(found[1] as string);
  return bytes === undefined || bytes.length === 0 || bytes.length > MAX_PICTURE_BYTES ? undefined : bytes;
}

/** The answer as JSON, read no further than `MAX_ANSWER_BYTES`: past that it is refused whole, so a huge answer never fills the isolate's memory. */
async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    throw new PictureError("none");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw new PictureError("none");
    }
    chunks.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(whole));
}

function failure(status: number): PictureError {
  if (status === 429 || status === 402) {
    return new PictureError("busy");
  }
  if (status === 400 || status === 403 || status === 422) {
    return new PictureError("refused");
  }
  return new PictureError("unavailable");
}

async function makeOnce(
  config: ModelConfig,
  send: PictureFetch,
  spend: PictureSpend | undefined,
  guard: SpendGuard | undefined,
  request: PictureRequest,
  signal: AbortSignal | undefined,
  build: typeof pictureBody,
): Promise<MadePicture> {
  // A pinned model that takes no pictures cannot do the kind asked: said so in words that name no model, before anything leaves or is booked.
  if ((request.sources?.length ?? 0) > 0 && !takesPictures(config.model)) {
    throw new PictureError("unsupported");
  }
  // The account's day of paid work is used up (the ceiling every model call and search is held to): refused before anything leaves.
  if (guard?.allows() === false) {
    throw new PictureError("day_limit");
  }
  const body = build(config.model, request);
  assertPrivatePicture(body);
  const deadline = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(PICTURE_TIMEOUT_MS)]);
  const headers = new Headers([
    ["authorization", config.authorization()],
    ["content-type", "application/json"],
  ]);
  // The request leaves with the call to `send`: from there a stop, a timeout or a lost connection does not unbill it, since a request that is not streamed
  // keeps running at the service. A caller that stopped before this point sent nothing.
  if (signal?.aborted === true) {
    throw signal.reason;
  }
  let response: Response;
  try {
    // `redirect: "manual"`, as the chat send has it: a 3xx is never followed, so the prompt, the pictures and the key go nowhere but the endpoint; it answers `unavailable`.
    response = await untilAborted(
      send(config.chatCompletionsUrl, { method: "POST", headers, body: JSON.stringify(body), signal: deadline, redirect: "manual" }),
      deadline,
    );
  } catch (error) {
    throw lost(guard, spend, error, config.model);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw failure(response.status);
  }
  // The service answered 2xx, so it drew and billed the picture though the answer never reached us whole: booked at the estimate.
  let payload: unknown;
  try {
    payload = await untilAborted(boundedJson(response), deadline);
  } catch (error) {
    throw lost(guard, spend, error, config.model);
  }
  const costUsd = pictureCost(payload, config.model);
  book(guard, spend, costUsd);
  const bytes = pictureOf(payload);
  if (bytes === undefined) {
    throw new PictureError("none");
  }
  return { bytes, costUsd };
}

/** A request that was sent but whose answer never arrived whole is booked at the estimate and keeps its place in the day; a failure to read an answer stays as it was. */
function lost(guard: SpendGuard | undefined, spend: PictureSpend | undefined, error: unknown, model: string): PictureError {
  book(guard, spend, estimateUsd(model));
  return error instanceof PictureError ? error : new PictureError("lost", { cause: error });
}

/** Counted once the service answered, whatever the answer holds: it drew and billed the picture. */
function book(guard: SpendGuard | undefined, spend: PictureSpend | undefined, costUsd: number): void {
  spend?.add(costUsd);
  guard?.record(costUsd, 1);
}

// ── Workers AI ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The multipart form Workers AI's FLUX.2 models take, even for words alone: the prompt, the size, and each picture given as `input_image_<n>`. */
export function workersForm(request: PictureRequest, seed: number): FormData {
  const [width, height] = WORKERS_SIZES[request.shape ?? "square"];
  const form = new FormData();
  form.append("prompt", request.prompt);
  form.append("width", String(width));
  form.append("height", String(height));
  form.append("seed", String(seed));
  (request.sources ?? []).forEach((source, at) => {
    form.append(`input_image_${at}`, new Blob([source.bytes], { type: source.mimeType }), `source-${at}`);
  });
  return form;
}

/** The picture of a Workers AI answer, `{ image: <base64> }`, as bytes; undefined when it holds none, or too much. */
export function workersPictureOf(payload: unknown): Uint8Array | undefined {
  const image = member(payload, "image");
  const bytes = typeof image === "string" && /^[A-Za-z0-9+/]+={0,2}$/u.test(image) ? unbase64(image) : undefined;
  return bytes === undefined || bytes.length === 0 || bytes.length > MAX_PICTURE_BYTES ? undefined : bytes;
}

/** Workers AI holds a drawn picture back with `3030: Your output has been flagged`; it differs by seed, so it is tried again. An input-side refusal is not. */
const WORKERS_OUTPUT_FLAGGED = /output[^.]*flagged/iu;
const WORKERS_FLAGGED = /\b3030\b|flagged|safety|not allowed/iu;
const WORKERS_TRANSIENT = /\b3043\b|internal server error/iu;
/** What a refusal by the service carries and a dropped connection does not: the binding's four digit code and a colon (`3043: Internal server error`). */
const WORKERS_STATUS = /\b[3-5]\d{3}:/u;

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name} ${error.message}` : "";
}

function workersFailure(error: unknown, booked: boolean): PictureError {
  const text = errorText(error);
  if (WORKERS_FLAGGED.test(text)) {
    return new PictureError("refused", { cause: error, booked });
  }
  if (/\b3040\b|capacity|too many|\b429\b/iu.test(text)) {
    return new PictureError("busy", { cause: error, booked });
  }
  return new PictureError("unavailable", { cause: error, booked });
}

interface WorkersCall {
  readonly ai: PictureAi;
  readonly model: string;
  readonly spend: PictureSpend | undefined;
  readonly guard: SpendGuard | undefined;
}

/** The multipart body and its content type: FormData has no serialized form of its own, so a Response over it makes the stream and the boundary. */
function workersBody(request: PictureRequest): { readonly body: ReadableStream<Uint8Array>; readonly contentType: string } {
  const serialized = new Response(workersForm(request, (crypto.getRandomValues(new Uint32Array(1))[0] as number) % 2_000_000_000));
  const contentType = serialized.headers.get("content-type");
  if (serialized.body === null || contentType === null) {
    throw new PictureError("unavailable");
  }
  return { body: serialized.body, contentType };
}

// One try. The request leaves with the call to `run`, with the one argument: no AI Gateway, so nothing of the prompt or the pictures is logged or cached on the way.
// A stop or a timeout after it left, or an error with no code from the service (a connection dropped), is booked at the estimate: Workers AI may have run it.
async function workersAttempt(call: WorkersCall, request: PictureRequest, deadline: AbortSignal): Promise<unknown> {
  // Built before the try: a body that cannot be built sent nothing, so it must not be booked as a request that was lost.
  const multipart = workersBody(request);
  try {
    return await untilAborted(call.ai.run(call.model, { multipart }), deadline);
  } catch (error) {
    if (!deadline.aborted && WORKERS_STATUS.test(errorText(error))) {
      throw error;
    }
    book(call.guard, call.spend, workersPictureUsd(request.sources?.length ?? 0));
    throw new PictureError("lost", { cause: error, booked: true });
  }
}

/** Whether a failure is tried again: a picture held back by the output check, or an internal error that drew nothing, up to `WORKERS_ATTEMPTS` tries in all. */
function workersAgain(text: string, tried: number, deadline: AbortSignal): boolean {
  return tried < WORKERS_ATTEMPTS && !deadline.aborted && (WORKERS_OUTPUT_FLAGGED.test(text) || WORKERS_TRANSIENT.test(text));
}

/** After a failed try: a picture drawn and held back ran, so it is booked and its place in the day is kept. Returns how many have been held back so far, or throws. */
function workersSettle(call: WorkersCall, costUsd: number, error: unknown, tried: number, held: number, deadline: AbortSignal): number {
  if (error instanceof PictureError) {
    throw error;
  }
  const text = errorText(error);
  // Only a picture that was drawn and held back ran, and is booked; a refusal of what was asked (the input) drew nothing and gives the place in the day back.
  const now = WORKERS_OUTPUT_FLAGGED.test(text) ? held + 1 : held;
  if (now > held) {
    book(call.guard, call.spend, costUsd);
  }
  if (!workersAgain(text, tried, deadline)) {
    throw workersFailure(error, now > 0);
  }
  return now;
}

async function workersRun(call: WorkersCall, request: PictureRequest, signal: AbortSignal | undefined): Promise<MadePicture> {
  const deadline = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(PICTURE_TIMEOUT_MS)]);
  const costUsd = workersPictureUsd(request.sources?.length ?? 0);
  let held = 0;
  for (let tried = 1; ; tried += 1) {
    // The account's day is asked before each try, not only the first: a try after a held-back picture is more paid work, and it must not pass the ceiling.
    if (tried > 1 && call.guard?.allows() === false) {
      throw new PictureError("day_limit", { booked: held > 0 });
    }
    try {
      const bytes = workersPictureOf(await workersAttempt(call, request, deadline));
      book(call.guard, call.spend, costUsd);
      if (bytes === undefined) {
        throw new PictureError("none");
      }
      return { bytes, costUsd };
    } catch (error) {
      held = workersSettle(call, costUsd, error, tried, held, deadline);
    }
  }
}

function workersMaker(ai: PictureAi, model: string, spend: PictureSpend | undefined, guard: SpendGuard | undefined): PictureMaker {
  return {
    sourcesMax: PICTURE_SOURCES_MAX,
    sourceSide: WORKERS_SOURCE_SIDE,
    make: async (request, signal) => {
      // The account's day of paid work is used up (the ceiling every model call and search is held to), or too many pictures given: refused before anything leaves.
      if (guard?.allows() === false) {
        throw new PictureError("day_limit");
      }
      if ((request.sources?.length ?? 0) > PICTURE_SOURCES_MAX) {
        throw new PictureError("refused");
      }
      if (signal?.aborted === true) {
        throw signal.reason;
      }
      return await workersRun({ ai, model, spend, guard }, request, signal);
    },
  };
}

/** How the gateway's `picture` row names each shape (the home spec, rule 27). */
const HOME_SHAPES = Object.freeze({ square: "square", tall: "portrait", wide: "landscape" } as const);

/** Pictures at home, through the gateway's `picture` row: the prompt, the shape and the pictures given, the picture back as the model made it. */
function homePictureMaker(gateway: HomeGateway, guard: SpendGuard | undefined): PictureMaker {
  return {
    sourcesMax: 4,
    async make(request: PictureRequest, signal): Promise<MadePicture> {
      const inputs = (request.sources ?? []).map((source) => encodeBase64url(source.bytes));
      const body = { prompt: request.prompt, shape: HOME_SHAPES[request.shape ?? "square"], ...(inputs.length === 0 ? {} : { inputs }) };
      const call = { role: "picture", category: categoryOf(guard, "images"), feature: "picture", body: jsonBody(body), ...signalOf(signal) } as const;
      const response = await gateway.call(call).catch((error: unknown) => {
        throw new PictureError(limited(error) ? "day_limit" : "unavailable", { cause: error });
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PictureError("unavailable");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length === 0) {
        throw new PictureError("none");
      }
      return { bytes, costUsd: 0 };
    },
  };
}
