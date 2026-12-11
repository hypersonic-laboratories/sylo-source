// Speech to text for a voice message, through OpenRouter on the model's own endpoint and key: the only code that sends a take. The audio reaches
// OpenRouter and the host that transcribes it under the same zero-retention routing as every model call; nothing in the request names the
// person, and no error carries a sound, a word of the transcript or a custom word.

import { MAX_VOICE_BYTES, type VoiceFormat, voiceFormats } from "@sylo/protocol/client/voice";
import { untilAborted } from "./abort.ts";
import { ModelConfig, type ModelEnv } from "./config.ts";
import { askJson, categoryOf, type HomeGateway, limited, signalOf } from "./home-gateway.ts";
import { PRIVACY_ROUTING, PrivacyOptionsError } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

export interface TranscribeEnv extends ModelEnv {
  /** The OpenRouter speech-to-text model; `DEFAULT_TRANSCRIPTION_MODEL` when absent. Not read when `GROQ_API_KEY` is set. */
  readonly TRANSCRIPTION_MODEL_ID?: string;
  /**
   * A Worker secret. With it a take goes straight to Groq's Whisper large v3 turbo; without it, to `TRANSCRIPTION_MODEL_ID` through OpenRouter.
   * A take sent to Groq has none of OpenRouter's zero-retention routing: Groq's own terms for the key's account are the privacy.
   */
  readonly GROQ_API_KEY?: string;
}

// Voxtral Small Transcribe, not Whisper: OpenRouter ignores `provider.order`, `only` and `ignore` for speech-to-text, and serves Whisper large v3
// turbo from its cheapest zero-retention host most takes. That host dropped words ("Ask Sylo" came back "Ask."), cut sentences
// short ("dentist.  and add"), gave up on a Korean take once the custom words were sent as a prompt, and answered in 1 to 3.5 s. Voxtral kept
// every word on the same takes, answered in about 0.7 s (p90 1.3 s), writes one space between sentences, and costs $0.24 an hour.
export const DEFAULT_TRANSCRIPTION_MODEL = "mistralai/voxtral-small-transcribe-3-0";
/** Groq's OpenAI-compatible endpoint and its name for Whisper large v3 turbo (Sylo 3's speech-to-text). */
export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
export const GROQ_TRANSCRIPTION_MODEL = "whisper-large-v3-turbo";
export const TRANSCRIBE_TIMEOUT_MS = 45_000;

export type TranscribeFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where a transcription reports what it cost, in USD: a run's spend meter. */
export interface TranscribeSpend {
  add(costUsd: number): void;
}

export interface TranscribeRequest {
  readonly format: VoiceFormat;
  /** The Whisper prompt: the person's custom words, as `wordsPrompt` writes them. Only a Whisper host uses it; the words are also put right in the text afterwards. */
  readonly terms?: string;
  /** An ISO 639-1 code to pin the language to; the engine detects it when absent. */
  readonly language?: string;
}

export interface Transcription {
  /** What was said, trimmed; '' when nothing was heard. */
  readonly text: string;
  readonly seconds: number;
  readonly costUsd: number;
}

export interface Transcriber {
  transcribe(audio: Uint8Array, request: TranscribeRequest, signal?: AbortSignal): Promise<Transcription>;
}

export type TranscribeCode = "unavailable" | "busy" | "day_limit" | "invalid" | "too_large";

const MESSAGES = Object.freeze({
  unavailable: "The speech-to-text service didn't answer.",
  busy: "The speech-to-text service is busy.",
  day_limit: "The account's day of paid work is used up.",
  invalid: "The speech-to-text service could not read the recording.",
  too_large: "The recording is too large to transcribe.",
} as const satisfies Record<TranscribeCode, string>);

/** A take that could not be turned into text. The message is fixed per code and holds nothing of the audio or the words. */
export class TranscribeError extends Error {
  readonly code: TranscribeCode;

  constructor(code: TranscribeCode, options?: { cause?: unknown }) {
    super(MESSAGES[code], options);
    this.name = "TranscribeError";
    this.code = code;
  }
}

// The default model's price per second of audio (Voxtral Small Transcribe: $0.24 an hour), so a call the provider didn't price is never under-counted.
// A dearer model named in TRANSCRIPTION_MODEL_ID is booked at what the provider reports; only a call it didn't price falls back to this.
export const ESTIMATE_USD_PER_SECOND = 0.0000666667;
/** Groq's price for Whisper large v3 turbo ($0.04 an hour), billed at least this many seconds a call; Groq's answer reports neither cost nor seconds. */
export const GROQ_USD_PER_SECOND = 0.0000111111;
export const GROQ_MINIMUM_SECONDS = 10;
// A phone's voice recording runs at about 24 kbps, 3000 bytes a second; only used when the provider reports neither cost nor seconds.
const BYTES_PER_SECOND = 3000;
const LANGUAGE = /^[a-z]{2,3}$/u;
const GROQ_LANGUAGE = /^[a-z]{2}$/u;
const WHISPER = /^openai\/whisper/u;
const MIME = Object.freeze({ webm: "audio/webm", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav", mp3: "audio/mpeg" } as const satisfies Record<
  VoiceFormat,
  string
>);

interface Route {
  readonly config: ModelConfig;
  readonly direct: boolean;
}

/** Groq answers a take in under a second, so a take it is still holding after this is sent on to the next route, not waited for. */
export const GROQ_TIMEOUT_MS = 15_000;
// A route that could not be reached or was too busy hands the take to the next; a take the provider called unreadable or too large would fare no better.
const handsOn = (code: TranscribeCode): boolean => code === "unavailable" || code === "busy";

function routeFor(direct: boolean, env: TranscribeEnv): Route | undefined {
  const apiKey = direct ? env.GROQ_API_KEY : env.OPENROUTER_API_KEY;
  const baseUrl = direct ? GROQ_BASE_URL : env.MODEL_BASE_URL;
  if (!present(baseUrl) || !present(apiKey)) {
    return undefined;
  }
  try {
    // ModelConfig checks the endpoint, the key and the model id and keeps the key private; MODEL_ID is only the binding its id errors name.
    return {
      direct,
      config: new ModelConfig({ model: direct ? GROQ_TRANSCRIPTION_MODEL : env.TRANSCRIPTION_MODEL_ID || DEFAULT_TRANSCRIPTION_MODEL, baseUrl, apiKey }),
    };
  } catch {
    return undefined;
  }
}

/**
 * The transcriber for a voice message, or undefined while no key is set (voice then answers `unavailable`). Groq direct when its key is set,
 * with OpenRouter behind it when that key is set too, for a take Groq could not hear (its key refused, the limit reached, down); else OpenRouter.
 */
export function transcriberFromEnv(
  env: TranscribeEnv,
  send: TranscribeFetch = (url, init) => fetch(url, init),
  spend?: TranscribeSpend,
  guard?: SpendGuard,
): Transcriber | undefined {
  // At home the gateway hears it, with the model it chooses (the home spec, rule 27).
  if (env.HOME_GATEWAY !== undefined) {
    return homeTranscriber(env.HOME_GATEWAY, guard);
  }
  const routes = [routeFor(true, env), routeFor(false, env)].filter((route) => route !== undefined);
  if (routes.length === 0) {
    return undefined;
  }
  return {
    transcribe: async (audio, request, signal) => {
      for (const [at, route] of routes.entries()) {
        try {
          return await transcribeOnce(route, send, spend, guard, audio, request, signal);
        } catch (error) {
          if (at === routes.length - 1 || !(error instanceof TranscribeError) || !handsOn(error.code)) {
            throw error;
          }
        }
      }
      throw new TranscribeError("unavailable");
    },
  };
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

interface TranscriptionBody {
  readonly model: string;
  readonly input_audio: { readonly data: string; readonly format: VoiceFormat };
  readonly language?: string;
  readonly provider: typeof PRIVACY_ROUTING & { readonly options?: Readonly<Record<string, { readonly prompt: string }>> };
}

/**
 * The request body for one take. OpenRouter hands on only the serving provider's options, so the prompt goes under each provider that serves
 * Whisper, and only for a Whisper model: no other engine reads it (measured on Voxtral), and the words should not leave for nothing.
 */
export function transcriptionBody(model: string, audio: Uint8Array, request: TranscribeRequest): TranscriptionBody {
  const terms = request.terms?.trim() ?? "";
  const options = terms === "" || !WHISPER.test(model) ? undefined : { groq: { prompt: terms }, deepinfra: { prompt: terms } };
  return {
    model,
    input_audio: { data: base64(audio), format: request.format },
    ...(request.language !== undefined && LANGUAGE.test(request.language) ? { language: request.language } : {}),
    provider: { ...PRIVACY_ROUTING, ...(options === undefined ? {} : { options }) },
  };
}

/** The take as the multipart form Groq's endpoint takes: the file, the model, and the language and the prompt (the custom words) only when given. */
export function transcriptionForm(model: string, audio: Uint8Array, request: TranscribeRequest): FormData {
  const form = new FormData();
  form.set("file", new Blob([audio], { type: MIME[request.format] }), `voice.${request.format}`);
  form.set("model", model);
  // Groq takes ISO 639-1 (two letters) and answers 400 to anything else
  if (request.language !== undefined && GROQ_LANGUAGE.test(request.language)) {
    form.set("language", request.language);
  }
  const terms = request.terms?.trim() ?? "";
  if (terms !== "") {
    form.set("prompt", terms);
  }
  return form;
}

/** The runtime half of the guarantee, as `assertPrivateRequest` is for a chat: the exact object about to be sent holds the routing and no identifier. */
export function assertPrivateTranscription(body: TranscriptionBody): void {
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

// Slices of a multiple of 3 bytes encode to base64 with no padding between them, so the pieces join into one string without a whole-take binary string.
const BASE64_SLICE = 0x6000;

function base64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_SLICE) {
    pieces.push(btoa(String.fromCharCode(...bytes.subarray(at, at + BASE64_SLICE))));
  }
  return pieces.join("");
}

function estimatedCost(seconds: number, direct: boolean): number {
  const usd = direct ? Math.max(seconds, GROQ_MINIMUM_SECONDS) * GROQ_USD_PER_SECOND : seconds * ESTIMATE_USD_PER_SECOND;
  return Math.round(usd * 1e6) / 1e6;
}

/** What is sent for one take: Groq gets the multipart form (it sets its own content type, with the boundary), OpenRouter the checked JSON body. */
function outgoing(config: ModelConfig, direct: boolean, audio: Uint8Array, request: TranscribeRequest): { headers: Headers; body: string | FormData } {
  if (direct) {
    return { headers: new Headers([["authorization", config.authorization()]]), body: transcriptionForm(config.model, audio, request) };
  }
  const json = transcriptionBody(config.model, audio, request);
  assertPrivateTranscription(json);
  return {
    headers: new Headers([
      ["authorization", config.authorization()],
      ["content-type", "application/json"],
    ]),
    body: JSON.stringify(json),
  };
}

function assertAllowed(guard: SpendGuard | undefined, audio: Uint8Array, request: TranscribeRequest): void {
  if (audio.length === 0 || !voiceFormats.includes(request.format)) {
    throw new TranscribeError("invalid");
  }
  if (audio.length > MAX_VOICE_BYTES) {
    throw new TranscribeError("too_large");
  }
  // The account's day of paid work is used up (the ceiling every model call and search is held to): refused before anything leaves.
  if (guard?.allows() === false) {
    throw new TranscribeError("day_limit");
  }
}

async function transcribeOnce(
  { config, direct }: Route,
  send: TranscribeFetch,
  spend: TranscribeSpend | undefined,
  guard: SpendGuard | undefined,
  audio: Uint8Array,
  request: TranscribeRequest,
  signal: AbortSignal | undefined,
): Promise<Transcription> {
  assertAllowed(guard, audio, request);
  const { headers, body } = outgoing(config, direct, audio, request);
  const deadline = AbortSignal.any([AbortSignal.timeout(direct ? GROQ_TIMEOUT_MS : TRANSCRIBE_TIMEOUT_MS), ...(signal === undefined ? [] : [signal])]);
  // Past this point the provider may have billed the call, so every way out books it: at its cost if it said, else at an estimate.
  let booked = false;
  const book = (usd: number): void => {
    booked = true;
    spend?.add(usd);
    guard?.record(usd, 1);
  };
  try {
    const response = await untilAborted(send(`${config.baseUrl}/audio/transcriptions`, { method: "POST", headers, body, signal: deadline }), deadline);
    if (!response.ok) {
      await response.body?.cancel();
      throw refusal(response.status);
    }
    const payload: unknown = await untilAborted(response.json(), deadline);
    const seconds = reportedSeconds(payload) ?? audio.length / BYTES_PER_SECOND;
    const costUsd = reportedCost(payload) ?? estimatedCost(seconds, direct);
    book(costUsd);
    const text = member(payload, "text");
    if (typeof text !== "string") {
      throw new TranscribeError("unavailable");
    }
    return { text: tidyTranscript(text), seconds, costUsd };
  } catch (error) {
    // A refusal the provider made before it did any work costs nothing; anything else may have been billed, so it is booked at the estimate.
    if (!booked && !(error instanceof Refusal)) {
      book(estimatedCost(audio.length / BYTES_PER_SECOND, direct));
    }
    throw error instanceof TranscribeError ? error : new TranscribeError("unavailable", { cause: error });
  }
}

/**
 * A transcript as the person would have typed it. A Whisper host joins its segments with a space of its own, so a sentence break arrives as two
 * ("Bart?  I'm"), and a message shows both. A run of spaces or tabs becomes one space, and spaces around a line break go; the line breaks the
 * engine wrote stay (three or more in a row become one blank line), and both ends are trimmed.
 */
export function tidyTranscript(text: string): string {
  // Runs are collapsed before the spaces beside a line break are trimmed, so nothing here backtracks over a long run of blanks.
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/[^\S\n]{2,}/gu, " ")
    .replace(/[^\S\n]?\n[^\S\n]?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** The provider answered, but not with a transcript: a status that says whose fault it is. Not billed. */
class Refusal extends TranscribeError {}

function refusal(status: number): TranscribeError {
  if (status === 401 || status === 403) {
    // the key was refused before any work: nothing was billed, and the person sees what any outage shows
    return new Refusal("unavailable");
  }
  if (status === 429) {
    return new Refusal("busy");
  }
  if (status === 413) {
    return new Refusal("too_large");
  }
  if (status === 400 || status === 422) {
    return new Refusal("invalid");
  }
  // Anything else, a 5xx above all, may have been billed or not; the caller books it as lost.
  return new TranscribeError("unavailable");
}

function reportedCost(payload: unknown): number | undefined {
  const cost = member(member(payload, "usage"), "cost");
  return typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : undefined;
}

function reportedSeconds(payload: unknown): number | undefined {
  const seconds = member(member(payload, "usage"), "seconds");
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function member(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

/** Voice messages' words at home, through the gateway's `transcription` row (the home spec, rule 27): the audio, its format and the person's words. */
function homeTranscriber(gateway: HomeGateway, guard: SpendGuard | undefined): Transcriber {
  return {
    async transcribe(audio, request, signal): Promise<Transcription> {
      const params = {
        format: request.format,
        ...(request.language === undefined ? {} : { language: request.language }),
        ...(request.terms === undefined || request.terms === "" ? {} : { terms: request.terms }),
      };
      const call = { role: "transcription", category: categoryOf(guard, "chat"), feature: "transcription", params, body: audio, ...signalOf(signal) } as const;
      const answer = await askJson(gateway, call).catch((error: unknown) => {
        throw new TranscribeError(limited(error) ? "day_limit" : "unavailable", { cause: error });
      });
      if (typeof answer.text !== "string" || typeof answer.seconds !== "number") {
        throw new TranscribeError("invalid");
      }
      return { text: answer.text.trim(), seconds: answer.seconds, costUsd: 0 };
    },
  };
}
