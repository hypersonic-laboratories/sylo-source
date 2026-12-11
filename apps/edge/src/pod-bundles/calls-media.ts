// The metered media and search calls of the app API (spec addendum B): `ai.image`, `ai.video` with `ai.job`, `ai.see`, `ai.transcribe`, `ai.embed`, `web.search` and `web.news`. Each is its own
// capability (checked by `AppCalls` before a handler here runs) and reaches its paid service only through the metered layer in `../model/`, handed a guard that books the app's id with the
// account's Sparks; each also takes one of the app's own day caps first, which holds in every loop mode. Words an app sends out pass the masker. Results go to the app alone.
import { CommandError } from "@sylo/cli/command";
import type { VideoStyle, WebSearch } from "@sylo/cli/context";
import type { SparksCategory } from "@sylo/protocol/client/frames";
import { type CustomWord, MAX_VOICE_BYTES, type VoiceFormat } from "@sylo/protocol/client/voice";
import { applyWords, compileWords, wordsPrompt } from "@sylo/protocol/client/words";
import { MAX_AI_ANSWER, maskAppText } from "../hub-apps/ai.ts";
import type { HubAppCaps, MediaCounted } from "../hub-apps/caps.ts";
import { SyloError } from "../hub-apps/sandbox.ts";
import type { See } from "../model/app-see.ts";
import type { Embedder } from "../model/embed.ts";
import type { NewsSearch } from "../model/news-search.ts";
import type { PictureMaker } from "../model/picture-make.ts";
import type { SpendGuard } from "../model/spend.ts";
import type { Transcriber } from "../model/transcribe.ts";
import { STYLE_WORDS, type VideoMaker } from "../model/video-make.ts";

/** What each of an app's media and search calls may be made in a UTC day: loop breakers; the account's Sparks are the money limit. */
export const MEDIA_CAPS: Readonly<Record<MediaCounted, number>> = Object.freeze({
  images: 20,
  videos: 3,
  see: 100,
  hear: 50,
  embed: 200,
  search: 100,
  news: 100,
  // Not paid calls: loop breakers for what an app posts to the chat, and for its reads and writes of the person's Drive, journal, pages and connectors.
  posts: 10,
  drive: 1000,
  reads: 500,
  connect: 200,
});
/** The most clips one app may have under way at once, how long a finished job is kept, and the most jobs kept. */
export const MOST_RUNNING_VIDEOS = 2;
const JOB_KEPT_MS = 30 * 60_000;
const MOST_JOBS = 16;
const MAX_PROMPT = 2000;
const MAX_QUERY = 200;
const MAX_TEXTS = 32;
const MAX_TEXT = 8000;
const MAX_WORDS = 50;
const MAX_SEEN_BYTES = 5 * 1024 * 1024;
const MAX_HITS = 10;
const DEFAULT_HITS = 5;
const EMBED_DIGITS = 1e5;

/** The services the desk reaches, each built with the guard of the app that asks (category apps and the app's id). Absent where the deployment has no key. */
export interface AppMedia {
  guard(record: string, category: SparksCategory): SpendGuard;
  picture(guard: SpendGuard): PictureMaker | undefined;
  video(guard: SpendGuard): VideoMaker | undefined;
  see(guard: SpendGuard): See | undefined;
  transcriber(guard: SpendGuard): Transcriber | undefined;
  embedder(guard: SpendGuard): Embedder | undefined;
  search(guard: SpendGuard): WebSearch;
  news(): NewsSearch | undefined;
  /** The person's custom words, which every transcription applies. */
  words(): readonly CustomWord[];
}

/** One file of the app, as a handler reads and writes it. */
export interface MediaFiles {
  put(bytes: Uint8Array, name: string): Promise<string>;
  read(id: unknown): Promise<{ readonly bytes: Uint8Array; readonly type?: string; readonly name?: string }>;
}

/** Runs `work` on the app's files, committing them when it answers: the desk's one way to its files. */
export type RunFiles = <T>(who: { readonly record: string; readonly stands: () => boolean }, work: (files: MediaFiles) => Promise<T>) => Promise<T>;

export interface MediaWho {
  readonly record: string;
  readonly signal: AbortSignal;
  readonly stands: () => boolean;
}

export type MediaHandler = (who: MediaWho, args: Record<string, unknown>) => Promise<unknown>;

interface Job {
  readonly record: string;
  readonly at: number;
  state: "running" | "done" | "failed";
  file?: string;
  code?: string;
}

const text = (value: unknown, max: number): string => {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new SyloError("invalid");
  }
  return value;
};

/** `value` when it is one of `allowed`, nothing when it is absent; anything else is invalid. */
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  const found = allowed.find((each) => each === value);
  if (found === undefined) {
    throw new SyloError("invalid");
  }
  return found;
}

/** The one word an app is told for a refusal of a metered service. */
export function mediaRefusal(error: unknown): SyloError {
  if (error instanceof SyloError) {
    return error;
  }
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown; error?: { code?: unknown } }) : {};
  const named = error instanceof CommandError ? error.error.code : code.code;
  switch (named) {
    case "day_limit":
    case "limit_reached":
      return new SyloError("out_of_sparks");
    case "busy":
      return new SyloError("rate_limited", 30);
    case "refused":
      return new SyloError("content_refused");
    case "too_large":
      return new SyloError("too_large");
    case "invalid":
    case "unsupported":
      return new SyloError("invalid");
    default:
      return new SyloError("provider_unavailable");
  }
}

const VOICE_BY_TYPE: Readonly<Record<string, VoiceFormat>> = Object.freeze({
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
});
const VOICE_BY_EXTENSION: Readonly<Record<string, VoiceFormat>> = Object.freeze({ webm: "webm", m4a: "m4a", ogg: "ogg", wav: "wav", mp3: "mp3" });

function formatOf(type: string | undefined, name: string | undefined): VoiceFormat | undefined {
  const byType = type === undefined ? undefined : VOICE_BY_TYPE[type.toLowerCase()];
  return byType ?? VOICE_BY_EXTENSION[(name?.split(".").at(-1) ?? "").toLowerCase()];
}

const IMAGE_TYPES: readonly string[] = Object.freeze(["image/png", "image/jpeg", "image/webp"]);

/**
 * The handlers of the media and search methods. `files` is the desk's way to the app's files, `now` its clock; the video jobs are kept in memory, so a restart of the object
 * leaves a clip that was under way as one that never finishes (the app polls, then asks again).
 */
export function mediaHandlers(
  host: { readonly media: AppMedia; readonly limits: HubAppCaps; readonly now: () => number; readonly random: () => number },
  files: RunFiles,
) {
  const { media, limits } = host;
  const jobs = new Map<string, Job>();

  // Takes one of the app's day for `kind`, and gives it back when the service was never reached.
  async function metered<T>(who: MediaWho, kind: MediaCounted, run: () => Promise<T>): Promise<T> {
    if (!limits.takeMedia(who.record, kind, MEDIA_CAPS[kind])) {
      throw new SyloError("rate_limited", 3600);
    }
    try {
      return await run();
    } catch (error) {
      // The account's day refused it before anything left, so it is not one of the app's calls; one that left and failed was paid for.
      const refusal = mediaRefusal(error);
      if (refusal.code === "out_of_sparks") {
        limits.giveMedia(who.record, kind);
      }
      throw refusal;
    }
  }

  function sweep(now: number): void {
    for (const [id, each] of jobs) {
      if (each.state !== "running" && now - each.at > JOB_KEPT_MS) {
        jobs.delete(id);
      }
    }
  }

  async function image(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const prompt = maskAppText(text(args.prompt, MAX_PROMPT));
    const shape = oneOf(args.shape, ["square", "wide", "tall"] as const);
    const maker = media.picture(media.guard(who.record, "images"));
    if (maker === undefined) {
      throw new SyloError("unavailable");
    }
    const made = await metered(who, "images", () => maker.make({ prompt, ...(shape === undefined ? {} : { shape }) }, who.signal));
    const id = await files(who, (kept) => kept.put(made.bytes, "picture.png"));
    return { file: id, bytes: made.bytes.length };
  }

  async function finishVideo(clip: Job, bytes: Uint8Array): Promise<void> {
    clip.file = await files({ record: clip.record, stands: () => true }, (kept) => kept.put(bytes, "clip.mp4"));
    clip.state = "done";
  }

  async function video(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const prompt = maskAppText(text(args.prompt, MAX_PROMPT));
    const shape = oneOf(args.shape, ["wide", "tall", "square"] as const);
    const style = oneOf(args.style, Object.keys(STYLE_WORDS) as VideoStyle[]);
    const maker = media.video(media.guard(who.record, "video"));
    if (maker === undefined) {
      throw new SyloError("unavailable");
    }
    const now = host.now();
    sweep(now);
    const running = [...jobs.values()].filter((each) => each.record === who.record && each.state === "running").length;
    if (running >= MOST_RUNNING_VIDEOS || jobs.size >= MOST_JOBS) {
      throw new SyloError("rate_limited", 60);
    }
    if (!limits.takeMedia(who.record, "videos", MEDIA_CAPS.videos)) {
      throw new SyloError("rate_limited", 3600);
    }
    const id = `j${Math.floor(host.random() * 2 ** 32).toString(36)}${now.toString(36)}`;
    const started: Job = { record: who.record, at: now, state: "running" };
    jobs.set(id, started);
    // The clip outlives this call, so it is not held to the call's signal.
    void maker
      .make({ prompt, ...(shape === undefined ? {} : { shape }), ...(style === undefined ? {} : { style }) }, AbortSignal.timeout(330_000))
      .then((made) => finishVideo(started, made.bytes))
      .catch((error: unknown) => {
        started.state = "failed";
        started.code = mediaRefusal(error).code;
        if (started.code === "out_of_sparks") {
          limits.giveMedia(started.record, "videos");
        }
      });
    return { job: id };
  }

  async function job(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const found = typeof args.id === "string" ? jobs.get(args.id) : undefined;
    if (found === undefined || found.record !== who.record) {
      throw new SyloError("not_found");
    }
    return { state: found.state, ...(found.file === undefined ? {} : { file: found.file }), ...(found.code === undefined ? {} : { error: found.code }) };
  }

  async function see(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const question = maskAppText(text(args.prompt, MAX_PROMPT));
    const looker = media.see(media.guard(who.record, "other"));
    if (looker === undefined) {
      throw new SyloError("unavailable");
    }
    const picture = await files(who, (kept) => kept.read(args.file));
    if (picture.bytes.length > MAX_SEEN_BYTES || picture.type === undefined || !IMAGE_TYPES.includes(picture.type)) {
      throw new SyloError(picture.bytes.length > MAX_SEEN_BYTES ? "too_large" : "invalid");
    }
    const answer = await metered(who, "see", async () => {
      const seen = await Promise.resolve(looker({ bytes: picture.bytes, mimeType: picture.type as string }, question, who.signal));
      if (!seen.ok) {
        throw new SyloError(seen.code === "unavailable" ? "provider_unavailable" : "model_unavailable");
      }
      return seen.text;
    });
    return { text: answer.slice(0, MAX_AI_ANSWER) };
  }

  async function transcribe(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const given = args.words === undefined ? [] : args.words;
    if (!Array.isArray(given) || given.length > MAX_WORDS || given.some((each) => typeof each !== "string" || each.trim() === "" || each.length > 40)) {
      throw new SyloError("invalid");
    }
    const language = args.language === undefined ? undefined : text(args.language, 8);
    const hearer = media.transcriber(media.guard(who.record, "other"));
    if (hearer === undefined) {
      throw new SyloError("unavailable");
    }
    const clip = await files(who, (kept) => kept.read(args.file));
    const format = formatOf(clip.type, clip.name);
    if (format === undefined || clip.bytes.length === 0) {
      throw new SyloError("invalid");
    }
    if (clip.bytes.length > MAX_VOICE_BYTES) {
      throw new SyloError("too_large");
    }
    // The person's own words always apply and come first; the app's join them.
    const mine = media.words();
    const terms = wordsPrompt([...mine, ...(given as string[]).map((word) => ({ word: maskAppText(word.trim()) }))]);
    const heard = await metered(who, "hear", () =>
      hearer.transcribe(clip.bytes, { format, ...(terms === "" ? {} : { terms }), ...(language === undefined ? {} : { language }) }, who.signal),
    );
    return { text: applyWords(compileWords(mine), heard.text.trim()).text.slice(0, MAX_AI_ANSWER), seconds: heard.seconds };
  }

  async function embed(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const texts = args.texts;
    if (
      !Array.isArray(texts) ||
      texts.length === 0 ||
      texts.length > MAX_TEXTS ||
      texts.some((each) => typeof each !== "string" || each === "" || each.length > MAX_TEXT)
    ) {
      throw new SyloError("invalid");
    }
    const embedder = media.embedder(media.guard(who.record, "other"));
    if (embedder === undefined) {
      throw new SyloError("unavailable");
    }
    const masked = (texts as string[]).map((each) => maskAppText(each));
    const made = await metered(who, "embed", () => embedder.embed(masked, who.signal));
    return { vectors: made.vectors.map((vector) => Array.from(vector, (n) => Math.round(n * EMBED_DIGITS) / EMBED_DIGITS)) };
  }

  const limitOf = (value: unknown): number => {
    if (value === undefined) {
      return DEFAULT_HITS;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_HITS) {
      throw new SyloError("invalid");
    }
    return value;
  };

  async function search(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const query = maskAppText(text(args.q, MAX_QUERY));
    const limit = limitOf(args.limit);
    const found = await metered(who, "search", () => media.search(media.guard(who.record, "other")).search({ query, limit, sites: [] }, who.signal));
    return {
      results: found.slice(0, limit).map((hit) => ({ title: hit.title.slice(0, 200), url: hit.url.slice(0, 500), snippet: hit.snippet.slice(0, 1000) })),
    };
  }

  async function news(who: MediaWho, args: Record<string, unknown>): Promise<unknown> {
    const query = maskAppText(text(args.q, MAX_QUERY));
    const limit = limitOf(args.limit);
    const source = media.news();
    if (source === undefined) {
      throw new SyloError("unavailable");
    }
    const guard = media.guard(who.record, "other");
    const answer = await metered(who, "news", async () => {
      if (!guard.allows()) {
        throw new SyloError("out_of_sparks");
      }
      const got = await source.search(query, limit, who.signal);
      // The provider's fee is booked once per request it took.
      for (const fee of got.fees ?? Array.from({ length: got.calls }, () => source.feeUsd)) {
        guard.record(fee, 1);
      }
      return got.items;
    });
    return {
      items: answer.slice(0, limit).map((item) => ({
        title: item.title.slice(0, 200),
        snippet: item.snippet.slice(0, 400),
        source: item.source.slice(0, 100),
        at: item.at ?? null,
        url: item.url.slice(0, 500),
      })),
    };
  }

  const handlers: Readonly<Record<string, MediaHandler>> = {
    "ai.image": image,
    "ai.video": video,
    "ai.job": job,
    "ai.see": see,
    "ai.transcribe": transcribe,
    "ai.embed": embed,
    "web.search": search,
    "web.news": news,
  };
  return handlers;
}
