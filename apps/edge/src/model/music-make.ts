// A song from words or from the person's own lyrics: the only code that sends a music request, and the only code that reads the ElevenLabs key. It is built per piece of
// work with that work's own guard (`MusicMakers.maker(meter, guard)`), so the day is asked before anything leaves and the price is booked to the work after.
//
// NOT ZERO RETENTION. ElevenLabs keeps each generation in its history; Zero Retention Mode covers this endpoint only for select enterprise accounts. So a kept song's
// id is handed back to `forget`, which asks the provider to delete that copy, and `MUSIC_RETENTION` names the fact for the log and the docs, as clips do.
//
// Nothing in a request names the person, and no error carries a word of the prompt, the lyrics or the key.

import { checkPlan, lyricsPlan, type PlanChunk } from "@sylo/protocol/client/music-plan";
import { sleep, untilAborted } from "./abort.ts";
import type { SpendGuard } from "./spend.ts";

/** How the provider treats what it is sent: it keeps the generation in its history, so this route is not a zero-retention one (see the top of this file). */
export const MUSIC_RETENTION = "retained" as const;
/** Pinned: `music_v1` is removed on 2027-01-31. */
export const MUSIC_MODEL = "music_v2_5";
/** 192 kbps is offered only on higher plans; it is raised only once a live call proves it on the plan bought. */
export const MUSIC_OUTPUT_FORMAT = "mp3_44100_128";
/** The provider's price for a generated minute on every plan, in USD. */
export const MUSIC_USD_PER_MINUTE = 0.15;
/** The most bytes of a song that are kept: a file in the person's Files is 10 MiB at most (4:00 at 128 kbps is 3.8 MB). */
export const MAX_MUSIC_BYTES = 10_485_760;
/** How long a song may take from request to its last byte. */
export const MUSIC_TIMEOUT_MS = 300_000;
/** The song's id comes in a response header the reference does not name: this is provisional until a live call names it. */
export const MUSIC_SONG_ID_HEADER = "song-id";
/** The shortest and longest song the person may ask for, in seconds, and the length when none is given. */
export const MUSIC_SECONDS = Object.freeze({ min: 30, max: 240, default: 150 });
/** The longest prompt and style, in code points. */
export const MUSIC_LIMITS = Object.freeze({ prompt: 1_500, style: 200 });

const ORIGIN = "https://api.elevenlabs.io";
const FORGET_TIMEOUT_MS = 10_000;
const SONG_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const DEFAULT_FAKE_DELAY_MS = 20_000;

export interface MusicEnv {
  readonly ELEVENLABS_API_KEY?: string | undefined;
  readonly MUSIC_ZERO_RETENTION?: string | undefined;
  readonly MUSIC_PROVIDER?: string | undefined;
  readonly MUSIC_FAKE_DELAY_MS?: string | undefined;
  readonly SYLO_ENV?: string | undefined;
}

export type MusicFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where a song reports what it cost, in USD: a run's spend meter. */
export interface MusicSpend {
  add(costUsd: number): void;
}

/** What one song is asked for: words or lyrics (exactly one), a style, and its length in seconds. */
export interface MusicRequest {
  readonly prompt?: string | undefined;
  readonly lyrics?: string | undefined;
  readonly style?: string | undefined;
  readonly instrumental?: boolean | undefined;
  readonly seconds: number;
}

export interface MadeSong {
  readonly bytes: Uint8Array;
  readonly costUsd: number;
  readonly seconds: number;
  /** The provider's id for the generation, for `forget`; absent when its answer carried none. */
  readonly songId: string | undefined;
}

export interface MusicMaker {
  make(request: MusicRequest, signal?: AbortSignal): Promise<MadeSong>;
  /** Asks the provider to delete its copy: "gone" once it says 200 or 404, "again" for anything else, which is asked at the next wake. */
  forget(songId: string): Promise<"gone" | "again">;
}

/** The music service of a place: what builds a maker for one piece of work, with that work's meter and guard. */
export interface MusicMakers {
  maker(meter: MusicSpend | undefined, guard: SpendGuard): MusicMaker;
  readonly retention: "retained" | "zero";
}

export type MusicCode = "invalid_flag_value" | "unavailable" | "busy" | "day_limit" | "refused" | "none" | "lost";

const MESSAGES = Object.freeze({
  invalid_flag_value: "That song can't be asked for like that.",
  unavailable: "The music service didn't answer.",
  busy: "The music service is busy.",
  day_limit: "The account's day of paid work is used up.",
  refused: "The music service would not make that.",
  none: "The music service answered with no song.",
  lost: "The music request left but its answer never arrived.",
} as const satisfies Record<MusicCode, string>);

/** A song that could not be made. The message is fixed per code (the plan's refusals are fixed sentences too) and holds nothing of the prompt, the lyrics or the key. */
export class MusicError extends Error {
  readonly code: MusicCode;
  /** True when the service ran the song and it was booked, whatever the code says: the take's place in the day is then kept. */
  readonly booked: boolean;
  readonly status: number | undefined;

  constructor(code: MusicCode, options?: { cause?: unknown; booked?: boolean; status?: number; detail?: string }) {
    super(options?.detail ?? MESSAGES[code], options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MusicError";
    this.code = code;
    this.booked = options?.booked ?? false;
    this.status = options?.status;
  }
}

export type MusicBody =
  | { readonly model_id: string; readonly prompt: string; readonly music_length_ms: number; readonly force_instrumental: boolean }
  | { readonly model_id: string; readonly composition_plan: { readonly chunks: readonly PlanChunk[] } };

function chars(text: string): number {
  return Array.from(text).length;
}

/**
 * The only body builder: the flag rules, the plan and its check, so a request the provider would refuse is a refusal here that has taken nothing. Words go as one
 * prompt with the style merged in; lyrics go as `composition_plan` alone, since the provider allows the other members only with a prompt.
 */
export function musicBody(input: MusicRequest): MusicBody {
  const prompt = input.prompt?.trim() ?? "";
  const lyrics = input.lyrics?.trim() ?? "";
  const style = input.style?.trim() ?? "";
  const lengthMs = input.seconds * 1000;
  const flaw = flagFlaw(input, prompt, lyrics, style);
  if (flaw !== undefined) {
    throw new MusicError("invalid_flag_value", { detail: flaw });
  }
  if (lyrics === "") {
    return {
      model_id: MUSIC_MODEL,
      prompt: style === "" ? prompt : `${prompt}\n\nStyle: ${style}`,
      music_length_ms: lengthMs,
      force_instrumental: input.instrumental === true,
    };
  }
  const planned = lyricsPlan(lyrics, lengthMs, style === "" ? undefined : style);
  const broken = planned.ok ? checkPlan(planned.plan, lengthMs) : planned.message;
  if (!planned.ok || broken !== undefined) {
    throw new MusicError("invalid_flag_value", { ...(broken === undefined ? {} : { detail: broken }) });
  }
  return { model_id: MUSIC_MODEL, composition_plan: { chunks: planned.plan.chunks } };
}

/** The flag rules that need no plan: why the request is refused, or undefined. */
function flagFlaw(input: MusicRequest, prompt: string, lyrics: string, style: string): string | undefined {
  if ((prompt === "") === (lyrics === "")) {
    return "Give either a description or lyrics, not both and not neither.";
  }
  if (lyrics !== "" && input.instrumental === true) {
    return "A song with lyrics can't be instrumental.";
  }
  if (!Number.isInteger(input.seconds) || input.seconds < MUSIC_SECONDS.min || input.seconds > MUSIC_SECONDS.max) {
    return "A song is 30 to 240 seconds long.";
  }
  if (chars(style) > MUSIC_LIMITS.style) {
    return "The style can be at most 200 characters.";
  }
  return chars(prompt) > MUSIC_LIMITS.prompt ? "The description can be at most 1500 characters." : undefined;
}

/** The runtime half of the guarantee: the exact object about to be sent names no person and asks the provider to keep nothing, and a plan travels alone. */
export function assertAnonymousMusic(body: object): void {
  for (const field of ["seed", "finetune_id", "store_for_inpainting", "sign_with_c2pa", "conditioning_ref", "user", "session_id", "metadata"]) {
    if (field in body) {
      throw new TypeError(`the music request carries \`${field}\``);
    }
  }
  if ("composition_plan" in body) {
    for (const field of ["prompt", "music_length_ms", "force_instrumental"]) {
      if (field in body) {
        throw new TypeError(`the music request carries a plan and \`${field}\``);
      }
    }
  }
}

/** What one take costs in USD: the minutes at the provider's price, rounded up to the cent. */
export function musicCost(seconds: number): number {
  return Math.ceil((seconds / 60) * MUSIC_USD_PER_MINUTE * 100 - 1e-9) / 100;
}

/** Whether the deployment asks the provider not to log (`enable_logging=false`), which only an account with Zero Retention Mode may do. */
export function musicRetention(env: MusicEnv): "retained" | "zero" {
  return env.MUSIC_ZERO_RETENTION === "on" ? "zero" : MUSIC_RETENTION;
}

/** An MP3 starts with an ID3 header or an MPEG frame sync. */
export function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 4) {
    return false;
  }
  const [a = 0, b = 0, c = 0] = bytes;
  return (a === 0x49 && b === 0x44 && c === 0x33) || (a === 0xff && (b & 0xe0) === 0xe0);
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

function failure(status: number): MusicError {
  if (status === 429 || status === 402) {
    return new MusicError("busy", { status });
  }
  if (status === 400 || status === 401 || status === 403 || status === 422) {
    return new MusicError("refused", { status });
  }
  return new MusicError("unavailable", { status });
}

/** The fake is allowed only where SYLO_ENV names a local run, the personal dev environment or staging; production and an unset name refuse it, whatever else is set. */
const FAKE_ENVS = ["local", "dev", "staging"] as const;
function fakeAllowed(env: MusicEnv): boolean {
  return env.MUSIC_PROVIDER === "fake" && (FAKE_ENVS as readonly string[]).includes(env.SYLO_ENV ?? "");
}

/** The maker for one piece of work, or undefined while there is no key and no allowed fake (a song then answers `unavailable`). */
export function musicMakerFromEnv(env: MusicEnv, send: MusicFetch = fetchOf, spend?: MusicSpend, guard?: SpendGuard): MusicMaker | undefined {
  if (env.MUSIC_PROVIDER === "fake" && !fakeAllowed(env)) {
    return undefined;
  }
  const fake = fakeAllowed(env);
  const key = fake ? "fake" : env.ELEVENLABS_API_KEY;
  if (key === undefined || key === "") {
    return undefined;
  }
  const query = `output_format=${MUSIC_OUTPUT_FORMAT}${musicRetention(env) === "zero" ? "&enable_logging=false" : ""}`;
  // The default send is the fake only when the fake is allowed; a send handed in (a test's) stands in for either.
  const wire = send === fetchOf && fake ? fakeMusicSend(fakeDelay(env)) : send;
  return {
    make: (request, signal) => makeOnce({ key, query, send: wire }, spend, guard, request, signal),
    forget: (songId) => forgetOnce(key, wire, songId),
  };
}

/** Decides once whether the place has music and hands out makers, each built for one piece of work with that work's own guard. */
export function musicMakersFromEnv(env: MusicEnv, send?: MusicFetch): MusicMakers | undefined {
  if (musicMakerFromEnv(env, send, undefined, undefined) === undefined) {
    return undefined;
  }
  return {
    maker(meter, guard) {
      const maker = musicMakerFromEnv(env, send, meter, guard);
      if (maker === undefined) {
        throw new MusicError("unavailable");
      }
      return maker;
    },
    retention: musicRetention(env),
  };
}

function fetchOf(url: string, init: RequestInit): Promise<Response> {
  return fetch(url, init);
}

interface Wire {
  readonly key: string;
  readonly query: string;
  readonly send: MusicFetch;
}

async function makeOnce(
  wire: Wire,
  spend: MusicSpend | undefined,
  guard: SpendGuard | undefined,
  request: MusicRequest,
  signal: AbortSignal | undefined,
): Promise<MadeSong> {
  // The account's day of paid work is used up: refused before anything leaves.
  if (guard?.allows() === false) {
    throw new MusicError("day_limit");
  }
  const body = musicBody(request);
  assertAnonymousMusic(body);
  if (signal?.aborted === true) {
    throw signal.reason;
  }
  const costUsd = musicCost(request.seconds);
  const deadline = AbortSignal.any([...(signal === undefined ? [] : [signal]), AbortSignal.timeout(MUSIC_TIMEOUT_MS)]);
  const headers = new Headers([
    ["xi-api-key", wire.key],
    ["content-type", "application/json"],
  ]);
  // A request that left and got no whole answer may have been made and billed: it is booked at the price, whether it timed out, was cancelled or was cut.
  const lost = (error: unknown): MusicError => {
    book(guard, spend, costUsd);
    return new MusicError("lost", { cause: error, booked: true });
  };
  let response: Response;
  try {
    // `redirect: "manual"`: a 3xx is never followed, so the words and the key go nowhere but the provider; it answers `unavailable`.
    response = await untilAborted(
      wire.send(`${ORIGIN}/v1/music?${wire.query}`, { method: "POST", headers, body: JSON.stringify(body), signal: deadline, redirect: "manual" }),
      deadline,
    );
  } catch (error) {
    throw lost(error);
  }
  if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel();
    throw new MusicError("unavailable", { status: response.status });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw failure(response.status);
  }
  const id = response.headers.get(MUSIC_SONG_ID_HEADER) ?? undefined;
  const songId = id !== undefined && SONG_ID.test(id) ? id : undefined;
  let bytes: Uint8Array | undefined;
  try {
    bytes = await untilAborted(bounded(response, MAX_MUSIC_BYTES), deadline);
  } catch (error) {
    throw lost(error);
  }
  // The service made and billed it whatever the body holds.
  book(guard, spend, costUsd);
  if (bytes === undefined || !looksLikeMp3(bytes)) {
    throw new MusicError("none", { booked: true });
  }
  return { bytes, costUsd, seconds: request.seconds, songId };
}

function book(guard: SpendGuard | undefined, spend: MusicSpend | undefined, costUsd: number): void {
  spend?.add(costUsd);
  guard?.record(costUsd, 1);
}

async function forgetOnce(key: string, send: MusicFetch, songId: string): Promise<"gone" | "again"> {
  if (!SONG_ID.test(songId)) {
    return "gone";
  }
  try {
    const signal = AbortSignal.timeout(FORGET_TIMEOUT_MS);
    const response = await untilAborted(
      send(`${ORIGIN}/v1/history/${songId}`, { method: "DELETE", headers: new Headers([["xi-api-key", key]]), signal, redirect: "manual" }),
      signal,
    );
    await response.body?.cancel();
    return response.status === 200 || response.status === 404 ? "gone" : "again";
  } catch {
    return "again";
  }
}

function fakeDelay(env: MusicEnv): number {
  const asked = Number(env.MUSIC_FAKE_DELAY_MS);
  return env.MUSIC_FAKE_DELAY_MS !== undefined && Number.isFinite(asked) && asked >= 0 ? asked : DEFAULT_FAKE_DELAY_MS;
}

const FRAME_BYTES = 417;
const FRAME_MS = (1152 / 44_100) * 1000;
/** A frame with sound in it every second or so, so a recording can tell the song plays; every other frame is digital silence. */
const TONE_EVERY_FRAMES = 38;

/** An MP3 of about `seconds`: an ID3v2.4 header naming no one, then MPEG-1 Layer III 128 kbps 44.1 kHz frames of silence with a short burst each second. */
export function fakeMp3(seconds: number): Uint8Array {
  const frames = Math.ceil((seconds * 1000) / FRAME_MS);
  const header = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
  const out = new Uint8Array(header.length + frames * FRAME_BYTES);
  out.set(header);
  let at = header.length;
  for (let frame = 0; frame < frames; frame += 1, at += FRAME_BYTES) {
    out.set([0xff, 0xfb, 0x90, 0x00], at);
    if (frame % TONE_EVERY_FRAMES === 0) {
      for (let i = 36; i < FRAME_BYTES; i += 1) {
        out[at + i] = (i * 37 + frame) & 0xff;
      }
    }
  }
  return out;
}

/**
 * A stand-in for the provider at the `send` boundary, for tests and for a dev environment with no key: it answers a song request after `delayMs` with an MP3 of the asked
 * length and an id header, and a delete with 200. Everything above it (guard, day, hold, booking at the real price, Files) runs as with the real provider. Sends nothing anywhere.
 */
export function fakeMusicSend(delayMs: number = DEFAULT_FAKE_DELAY_MS): MusicFetch {
  let count = 0;
  return async (_url, init) => {
    if (init.method === "DELETE") {
      return new Response(null, { status: 200 });
    }
    if (init.signal != null) {
      await sleep(delayMs, init.signal);
    }
    const asked: unknown = JSON.parse(typeof init.body === "string" ? init.body : "{}");
    const plan = (asked as { composition_plan?: { chunks?: { duration_ms?: number }[] } }).composition_plan;
    const lengthMs = plan?.chunks?.reduce((sum, chunk) => sum + (chunk.duration_ms ?? 0), 0) ?? (asked as { music_length_ms?: number }).music_length_ms ?? 0;
    count += 1;
    return new Response(fakeMp3(lengthMs / 1000), {
      status: 200,
      headers: { "content-type": "audio/mpeg", [MUSIC_SONG_ID_HEADER]: `fake_${Date.now().toString(36)}_${count}` },
    });
  };
}
