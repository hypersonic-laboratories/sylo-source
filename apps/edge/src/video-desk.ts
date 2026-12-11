// The clips your Sylo makes, in its tools (commands spec, rule 203). One desk over the clip maker (`model/video-make.ts`, the only code that sends a video request) and the
// person's Files: it asks the account's Sparks and day before anything leaves, caps a turn's clips so a loop cannot run away, and keeps the answer as a file
// of the person's, `video/mp4`, in the folder Clips. A clip costs about 40% of a free week, so its per-turn cap is tighter than a picture's. There is no count of clips for a day: the Sparks of the week and the account's day bound the cost.
//
// A clip's route is not zero retention (see `model/video-make.ts`): the log line says so with `retained: true`. A prompt and a picture are the person's content: what is logged
// of one is a count, a size, a code and the dollars, never a word or a byte.
import { CommandError } from "@sylo/cli/command";
import type { Files, VideoEntry, VideoInput, Videos } from "@sylo/cli/context";
import { transformCostOf } from "@sylo/loop/attachment-image";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { artifactTitle } from "@sylo/protocol/client/artifacts";
import type { Booker, PersonBooker, SpendLimit } from "./account-spend.ts";
import type { ArtifactDesk, ArtifactWork } from "./artifacts.ts";
import type { FilesWork } from "./files/files-desk.ts";
import { type Log, logEvent } from "./log.ts";
import type { SpendGuard } from "./model/spend.ts";
import {
  ESTIMATE_VIDEO_USD,
  MAX_VIDEO_BYTES,
  VIDEO_RETENTION,
  VideoError,
  type VideoMaker,
  type VideoRequest,
  type VideoShape,
  type VideoSource,
  type VideoSpend,
} from "./model/video-make.ts";
import { sparksOf } from "./sparks.ts";

/**
 * The work a clip is made in: the work a document is written in and the work a file is kept in, one object, and the guards the work books under
 * (`AccountSpend.booker`). A clip is kept through the files desk, which is handed this same work (`videosFor`), so the clip is the app's in the Drive's bar by the
 * app the work names, and what it costs is the app's in its Sparks by the work's `books`: a clip cannot be kept under one work and booked under another.
 */
export type VideoWork = Omit<ArtifactWork, "app"> & FilesWork & { readonly books: Booker | PersonBooker };

/** The part of the person's Files a clip is kept through: the desk makes the work's own place in it, from the work. */
export interface ClipFiles {
  filesFor(work: FilesWork): Files;
}

/** The folder a clip is kept in. */
export const CLIPS_FOLDER = "Clips";

/** The account's spend as the desk needs it to ask: the Sparks of the week and the day's dollars, asked before (`AccountSpend`). What a clip costs is booked through the work's own `books`. */
export interface VideoLedger {
  /** What stops another clip, counting `held`: the dollars and calls of clips already on their way, which are not booked until they finish. */
  limit(held?: { readonly usd: number; readonly calls: number }): SpendLimit | undefined;
}

export interface VideoDeskHost {
  readonly artifacts: ArtifactDesk;
  /** The maker, with the run's meter and the work's guard (the work's own `books("video")`) behind it; undefined where no key is set. */
  readonly videoMaker: (meter: VideoSpend | undefined, spend: SpendGuard) => VideoMaker | undefined;
  /** Cloudflare Images, to read the proportions of a picture given; without it the clip has the shape asked for. */
  readonly engine: ImageEngine | undefined;
  readonly videoLedger: VideoLedger;
  /** A picture the person attached, by its id: bytes of the WebP the attachments keep. */
  readonly attached: (id: string) => Promise<{ readonly mimeType: string; readonly bytes: Uint8Array } | undefined>;
  readonly log?: Log;
}

const UNAVAILABLE = Object.freeze({
  code: "unavailable",
  message: "Clips can't be made right now.",
  hint: "Tell the person it wasn't made, and try again if they ask.",
});
const NO_FILES = Object.freeze({
  code: "unavailable",
  message: "The clip was made but can't be kept in the person's Files right now.",
  hint: "Tell the person it wasn't kept; do not make the clip again in this reply.",
});
const NO_ROOM = Object.freeze({
  code: "limit_reached",
  message: "The person's Files has no room for a clip, so none was made and nothing was spent.",
  hint: "Tell the person to free up space or clear some of this chat's files; do not try again until they have.",
});
const NO_FILES_YET = Object.freeze({
  code: "unavailable",
  message: "The person's Files isn't open yet, so no clip was made and nothing was spent.",
  hint: "Tell the person to open Sylo on a device where Files is set up; do not try again until then.",
});
const SPARKS_OUT = Object.freeze({
  code: "limit_reached",
  message: "The person's Sparks for this week are used up, so no clip now.",
  hint: "Tell them it works again when their Sparks renew.",
});
const DAY_OUT = Object.freeze({
  code: "limit_reached",
  message: "I've reached my limit for today, so no more clips until tomorrow.",
});
const NO_SOURCE = Object.freeze({
  code: "not_found",
  message: "No picture has that id.",
  hint: "Use the id from sylo image make, or from the person's message.",
});
const NOT_YOURS = Object.freeze({
  code: "not_allowed",
  message: "Only the person's own conversation brings a picture it did not make to life.",
  hint: "Make a clip from words, or tell the person what you need.",
});
const REFUSED = Object.freeze({
  code: "invalid_flag_value",
  message: "The video service would not make that.",
  hint: "Change the words, or tell the person it can't be made.",
});

export class VideoDesk {
  readonly #host: VideoDeskHost;
  readonly #log: Log;
  /** The clips each work has asked for, by the work's key: taken before the first await so clips asked for together are held to the work's few. */
  /** The clips on their way, in all and for each work: counted from the moment they are asked for until the maker has booked them or failed, so clips asked for together are all held against what is left. */
  #flying = 0;
  readonly #flyingBy = new Map<string, number>();

  constructor(host: VideoDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * The clips a work makes, as `sylo video` reaches them. `files` is the person's Files, which the clip is kept in as the work: its place in them is made here from
   * the same work the clip is made and booked in, never handed in beside it. `meter` is the run's own spend meter, when it keeps one.
   * `conversation` is true only for the person's own conversation, the one work that may bring to life a picture it did not make.
   */
  videosFor(work: VideoWork, files: ClipFiles | undefined, meter?: VideoSpend, conversation = false): Videos {
    const shared = (): boolean => conversation;
    return { make: (input, signal) => this.#make(work, files?.filesFor(work), meter, shared(), input, signal) };
  }

  async #make(
    work: VideoWork,
    files: Files | undefined,
    meter: VideoSpend | undefined,
    shared: boolean,
    input: VideoInput,
    signal: AbortSignal,
  ): Promise<VideoEntry> {
    const maker = this.#host.videoMaker(meter, work.books("video"));
    if (maker === undefined || files === undefined) {
      throw new CommandError(UNAVAILABLE);
    }
    // The clips already on their way are taken before anything is awaited, so clips asked for together cannot pass the account's day together.
    this.#room();
    this.#flying += 1;
    const others = this.#flyingBy.get(work.key) ?? 0;
    this.#flyingBy.set(work.key, others + 1);
    try {
      return await this.#makeAndKeep(work, files, maker, shared, input, signal, others);
    } finally {
      this.#flying -= 1;
      const left = (this.#flyingBy.get(work.key) ?? 1) - 1;
      if (left > 0) {
        this.#flyingBy.set(work.key, left);
      } else {
        this.#flyingBy.delete(work.key);
      }
    }
  }

  // Everything after the places are taken. Files is asked for room first: a clip Files is sure to refuse is never paid for.
  async #makeAndKeep(
    work: VideoWork,
    files: Files,
    maker: VideoMaker,
    shared: boolean,
    input: VideoInput,
    signal: AbortSignal,
    others: number,
  ): Promise<VideoEntry> {
    const room = await files.room(MAX_VIDEO_BYTES, others);
    if (room !== "ok") {
      throw new CommandError(room === "unavailable" ? NO_FILES_YET : NO_ROOM);
    }
    const request = await this.#request(work, shared, input);
    let made: Awaited<ReturnType<VideoMaker["make"]>>;
    try {
      made = await maker.make(request, signal);
    } catch (error) {
      throw this.#failed(error, signal);
    }
    const saved = await files.save({
      bytes: made.bytes,
      name: clipName(input.prompt),
      media: "video/mp4",
      source: { kind: "output" },
      path: CLIPS_FOLDER,
    });
    if (!saved.ok) {
      this.#log("video.unkept", { why: saved.why, usd: made.costUsd });
      throw new CommandError(NO_FILES);
    }
    this.#log("video.made", {
      bytes: made.bytes.length,
      usd: made.costUsd,
      sparks: sparksOf(made.costUsd),
      seconds: made.seconds,
      fromPicture: request.source !== undefined,
      styled: input.style !== undefined,
      retained: VIDEO_RETENTION === "retained",
    });
    return { id: saved.entry.id, seconds: made.seconds };
  }

  // The account's Sparks and day first, in the person's words; the clip maker asks the day again before it sends.
  #room(): void {
    const limit = this.#host.videoLedger.limit(this.#flying === 0 ? undefined : { usd: this.#flying * ESTIMATE_VIDEO_USD, calls: this.#flying });
    if (limit === "week") {
      throw new CommandError(SPARKS_OUT);
    }
    if (limit === "day") {
      throw new CommandError(DAY_OUT);
    }
  }

  // The picture to bring to life: a picture of the library first (22 characters), else one the person attached, which only the person's own conversation reads. The clip
  // takes the picture's proportions, since a clip of another shape would crop it; the proportions are read as the library reads one, and counted as the library counts one.
  async #request(work: VideoWork, shared: boolean, input: VideoInput): Promise<VideoRequest> {
    const shape = input.shape;
    const style = input.style === undefined ? {} : { style: input.style };
    if (input.from === undefined) {
      return { prompt: input.prompt, ...(shape === undefined ? {} : { shape }), ...style };
    }
    const source = await this.#source(work, shared, input.from);
    return { prompt: input.prompt, shape: (await this.#shapeOf(work, source.bytes)) ?? shape ?? "wide", source, ...style };
  }

  async #source(work: VideoWork, shared: boolean, id: string): Promise<VideoSource> {
    let bytes = await this.#host.artifacts.pictureBytes(work, id, shared);
    if (bytes === undefined) {
      if (!shared) {
        throw new CommandError(NOT_YOURS);
      }
      bytes = (await this.#host.attached(id))?.bytes;
      if (bytes === undefined) {
        throw new CommandError(NO_SOURCE);
      }
    }
    return { bytes, mimeType: "image/webp" };
  }

  async #shapeOf(work: VideoWork, bytes: Uint8Array): Promise<VideoShape | undefined> {
    const { engine } = this.#host;
    if (engine === undefined) {
      return undefined;
    }
    try {
      const info = await engine.info(bytes);
      work.books("video").record(transformCostOf(engine), 1);
      const ratio = info.width / info.height;
      if (ratio >= 1.2) {
        return "wide";
      }
      return ratio <= 0.83 ? "tall" : "square";
    } catch {
      return undefined;
    }
  }

  // What the maker threw, in fixed words. The caller's own stop is rethrown as it was.
  #failed(error: unknown, signal: AbortSignal): unknown {
    if (!(error instanceof VideoError)) {
      return error;
    }
    const { code } = error;
    this.#log("video.refused", error.status === undefined ? { code } : { code, status: error.status });
    if (code === "lost" && signal.aborted) {
      return error.cause;
    }
    switch (code) {
      case "day_limit":
        return new CommandError(DAY_OUT, { cause: error });
      case "refused":
        return new CommandError(REFUSED, { cause: error });
      case "busy":
        return new CommandError({ code: "unavailable", message: "The video service is busy.", hint: "Try again shortly." }, { cause: error });
      default:
        return new CommandError(UNAVAILABLE, { cause: error });
    }
  }
}

/** A clip's file name: the words it was asked for, cut short, with no slash or control character; `.mp4`. */
export function clipName(prompt: string): string {
  const words = (artifactTitle(prompt) ?? "Clip")
    .replace(/[\\/\p{Cc}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return `${[...words].slice(0, 60).join("").trim() || "Clip"}.mp4`;
}
