// The pictures your Sylo makes, in its tools (commands spec, rules 201 and 202; client protocol, rules 910 to 914). One desk over the picture maker
// (`model/picture-make.ts`, the only code that sends a picture request) and the library: it asks the account's Sparks and day before anything
// leaves, caps a turn's pictures so a loop cannot run away, makes the answer the one WebP the attachments keep (decoded outside the isolate
// that holds the person's keys), and hands it to the library as an item that hangs under the next message.
//
// A prompt and a picture are the person's content: what is logged of one is a count, a size, a code and the dollars, never a word or a byte.
import { CommandError } from "@sylo/cli/command";
import type { PictureEntry, PictureInput, Pictures } from "@sylo/cli/context";
import { makeAttachmentImage, transformCostOf } from "@sylo/loop/attachment-image";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { artifactTitle } from "@sylo/protocol/client/artifacts";
import type { Booker, PersonBooker, SpendLimit } from "./account-spend.ts";
import type { ArtifactDesk, ArtifactWork } from "./artifacts.ts";
import { type Log, logEvent } from "./log.ts";
import { ESTIMATE_PICTURE_USD, PictureError, type PictureMaker, type PictureRequest, type PictureSource, type PictureSpend } from "./model/picture-make.ts";
import type { SpendGuard } from "./model/spend.ts";
import { sparksOf } from "./sparks.ts";

const ENGINE_CALL_MS = 20_000;

/**
 * The account's spend as the desk needs it to ask: the Sparks of the week and the day's dollars, asked before (`AccountSpend`). `held` is the dollars and calls of
 * pictures already on their way, which are not booked until they finish. What a picture costs is booked through the work's own `books`, never through the desk's.
 */
export interface PictureLedger {
  limit(held?: { readonly usd: number; readonly calls: number }): SpendLimit | undefined;
}

/**
 * The work a picture is made in: the work a document is written in, with the guards the work books under (`AccountSpend.booker`). A task a Hub app's call started
 * is handed guards that name the app, so a picture it makes is the app's in its Sparks as well as the person's, and no picture is booked without the work.
 */
export type PictureWork = ArtifactWork & { readonly books: Booker | PersonBooker };

export interface ImageDeskHost {
  readonly artifacts: ArtifactDesk;
  /** The maker, with the run's meter and the work's guard (the work's own `books("images")`) behind it; undefined where no key is set. */
  readonly maker: (meter: PictureSpend | undefined, spend: SpendGuard) => PictureMaker | undefined;
  /** Cloudflare Images; without it no picture can be made safe to keep. */
  readonly engine: ImageEngine | undefined;
  readonly ledger: PictureLedger;
  /** A picture the person attached, by its id: bytes of the WebP the attachments keep. */
  readonly attached: (id: string) => Promise<{ readonly mimeType: string; readonly bytes: Uint8Array } | undefined>;
  readonly log?: Log;
}

const UNAVAILABLE = Object.freeze({
  code: "unavailable",
  message: "Pictures can't be made right now.",
  hint: "Tell the person it wasn't made, and try again if they ask.",
});
const SPARKS_OUT = Object.freeze({
  code: "limit_reached",
  message: "The person's Sparks for this week are used up, so no picture now.",
  hint: "Tell them it works again when their Sparks renew.",
});
const DAY_OUT = Object.freeze({
  code: "limit_reached",
  message: "I've reached my limit for today, so no more pictures until tomorrow.",
});
const NO_SOURCE = Object.freeze({
  code: "not_found",
  message: "No picture has that id.",
  hint: "Use the id from sylo image make, or from the person's message.",
});
const NOT_YOURS = Object.freeze({
  code: "not_allowed",
  message: "Only the person's own conversation changes a picture it did not make.",
  hint: "Make a new picture, or tell the person what to change.",
});
const TOO_MANY = Object.freeze({
  code: "invalid_flag_value",
  message: "Too many pictures to use at once.",
  hint: "Use fewer, or make one picture from the first few and then change it.",
});
const REFUSED = Object.freeze({
  code: "invalid_flag_value",
  message: "The picture service would not draw that.",
  hint: "Change the words, or tell the person it can't be drawn.",
});

export class ImageDesk {
  readonly #host: ImageDeskHost;
  readonly #log: Log;
  /** The pictures each work has on their way, by the work's key: taken before the first await so pictures asked for together are held to the work's few. */
  readonly #inFlight = new Map<string, number>();

  constructor(host: ImageDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * The pictures a work makes, as `sylo image` reaches them. `meter` is the run's own spend meter, when it keeps one. `conversation` is true only for the
   * person's own conversation, the one work that may change a picture it did not make: another work's, or one the person attached.
   */
  picturesFor(work: PictureWork, meter?: PictureSpend, conversation = false): Pictures {
    return { make: (input, signal) => this.#make(work, meter, conversation, input, signal) };
  }

  async #make(work: PictureWork, meter: PictureSpend | undefined, shared: boolean, input: PictureInput, signal: AbortSignal): Promise<PictureEntry> {
    const maker = this.#host.maker(meter, work.books("images"));
    const { engine } = this.#host;
    if (maker === undefined || engine === undefined) {
      throw new CommandError(UNAVAILABLE);
    }
    // The work's few is taken before anything is awaited, so pictures asked for together, as the model does in one reply, cannot pass it together.
    this.#room(work);
    this.#reserve(work);
    try {
      // The Library's room is checked before anything is made or paid for, for this picture and every other on its way (a Library never lets go of an item
      // to make room, so a full one is told to the person, who deletes something).
      await this.#libraryRoom();
      return await this.#run(work, maker, engine, shared, input, signal);
    } finally {
      this.#settle(work);
    }
  }

  async #run(work: PictureWork, maker: PictureMaker, engine: ImageEngine, shared: boolean, input: PictureInput, signal: AbortSignal): Promise<PictureEntry> {
    const request: PictureRequest = await this.#request(work, shared, input, maker, engine);
    let made: Awaited<ReturnType<PictureMaker["make"]>>;
    try {
      made = await maker.make(request, signal);
    } catch (error) {
      throw this.#failed(error, signal);
    }
    const kept = await makeAttachmentImage(made.bytes, engine, {
      // The picture is paid for by now, so its transform is counted and goes ahead even when that crosses the line the picture itself was let in under.
      charge: () => {
        work.books("images").record(transformCostOf(engine), 1);
        return true;
      },
      callMs: ENGINE_CALL_MS,
    });
    if (!kept.ok) {
      this.#log("picture.refused", { code: kept.code });
      throw new CommandError(kept.code === "budget" ? DAY_OUT : UNAVAILABLE);
    }
    const title = artifactTitle(input.prompt) ?? "Picture";
    const ref = await this.#host.artifacts.addPicture(work, { title, webp: kept.main, width: kept.w, height: kept.h });
    this.#log("picture.made", {
      bytes: kept.main.length,
      usd: made.costUsd,
      sparks: sparksOf(made.costUsd),
      edit: input.from !== undefined,
      sources: request.sources?.length ?? 0,
    });
    return { id: ref.id, width: kept.w, height: kept.h };
  }

  // The account's Sparks and day first, in the person's words; the picture maker asks the day again before it sends.
  #room(work: PictureWork): void {
    this.#host.artifacts.pictureRoom(work, this.#inFlight.get(work.key) ?? 0);
    // Every picture already on its way is counted as spent at its estimate, so pictures asked for together cannot all pass the same room.
    const flying = [...this.#inFlight.values()].reduce((sum, n) => sum + n, 0);
    const limit = this.#host.ledger.limit(flying === 0 ? undefined : { usd: flying * ESTIMATE_PICTURE_USD, calls: flying });
    if (limit === "week") {
      throw new CommandError(SPARKS_OUT);
    }
    if (limit === "day") {
      throw new CommandError(DAY_OUT);
    }
  }

  // The pictures to follow or change, in the order the person gave them: each a picture of the library first (22 characters), else one the person attached, which
  // only the person's own conversation reads. A maker that takes only small pictures (`sourceSide`) is given each shrunk, the shrink counted as the library counts one.
  async #request(work: PictureWork, shared: boolean, input: PictureInput, maker: PictureMaker, engine: ImageEngine): Promise<PictureRequest> {
    const shape = input.shape === undefined ? {} : { shape: input.shape };
    if (input.from === undefined) {
      return { prompt: input.prompt, ...shape };
    }
    const ids = [
      ...new Set(
        input.from
          .split(",")
          .map((id) => id.trim().replace(/^#/u, ""))
          .filter((id) => id !== ""),
      ),
    ];
    if (ids.length > maker.sourcesMax) {
      throw new CommandError({ ...TOO_MANY, message: `At most ${maker.sourcesMax} pictures can be used at once.` });
    }
    const sources: PictureSource[] = [];
    for (const id of ids) {
      sources.push(await this.#source(work, shared, id, maker, engine));
    }
    return { prompt: input.prompt, ...shape, sources };
  }

  async #source(work: PictureWork, shared: boolean, id: string, maker: PictureMaker, engine: ImageEngine): Promise<PictureSource> {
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
    if (maker.sourceSide !== undefined) {
      try {
        bytes = await engine.transform(bytes, { width: maker.sourceSide, height: maker.sourceSide, quality: 90 });
      } catch (error) {
        throw new CommandError(UNAVAILABLE, { cause: error });
      }
      work.books("images").record(transformCostOf(engine), 1);
    }
    return { bytes, mimeType: "image/webp" };
  }

  async #libraryRoom(): Promise<void> {
    await this.#host.artifacts.libraryRoom([...this.#inFlight.values()].reduce((sum, n) => sum + n, 0));
  }

  #reserve(work: PictureWork): void {
    this.#inFlight.set(work.key, (this.#inFlight.get(work.key) ?? 0) + 1);
  }

  // The work's place for a picture on its way is given up once it has ended, made or not: a made one is then counted by the library's own list of the work's pictures.
  #settle(work: PictureWork): void {
    const left = (this.#inFlight.get(work.key) ?? 1) - 1;
    if (left > 0) {
      this.#inFlight.set(work.key, left);
    } else {
      this.#inFlight.delete(work.key);
    }
  }

  // What the maker threw, in fixed words. The caller's own stop is rethrown as it was.
  #failed(error: unknown, signal: AbortSignal): unknown {
    if (!(error instanceof PictureError)) {
      return error;
    }
    const { code } = error;
    this.#log("picture.refused", { code });
    if (code === "lost" && signal.aborted) {
      return error.cause;
    }
    switch (code) {
      case "day_limit":
        return new CommandError(DAY_OUT, { cause: error });
      case "refused":
        return new CommandError(REFUSED, { cause: error });
      case "unsupported":
        return new CommandError(
          { code: "not_allowed", message: "This picture service can't change or follow pictures.", hint: "Draw a new picture from words instead." },
          { cause: error },
        );
      case "busy":
        return new CommandError({ code: "unavailable", message: "The picture service is busy.", hint: "Try again shortly." }, { cause: error });
      default:
        return new CommandError(UNAVAILABLE, { cause: error });
    }
  }
}
