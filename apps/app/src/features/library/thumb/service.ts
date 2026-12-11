/**
 * The thumbnail service: what a tile is drawn from, made once, kept, and asked for under the connection's reads. No screen, no platform: the pieces it
 * needs (the reads, the page renderer, the pacer, the sealed cache, the clock) are handed in, so a test drives it with its own.
 *
 *   const thumbs = createThumbs(deps);
 *   thumbs.peek(item)            // the thumbnail held for this item as it is now, or undefined
 *   thumbs.want(item)            // asks for it; returns how to let go (a tile that leaves the screen before its turn is dropped)
 *   thumbs.subscribe(listener)   // hears a thumbnail made or let go
 *   thumbs.renderersChanged()    // a page renderer came or went: jobs that waited for one run
 *   thumbs.forget()              // the session ended: nothing of the person's stays
 *
 * Rules it keeps:
 *  - A tile whose item carries a reference to a thumbnail your Sylo keeps is drawn from that (./stored-thumbs.ts: read in batches, never from a body). A
 *    stale one is drawn until a device with the current renderer replaces it.
 *  - What is made here is made for the whole account: after it is made by the renderer (or a text head) it is PUT (`deps.put`), so every device and every
 *    later open draws it from the list. A put refused `stale` (the item changed meanwhile) is dropped; one lost to another device's is `done`; a connection
 *    that can not write (a browser companion) puts nothing.
 *  - Contents already in hand (`offer`: a page opened) are made first, with no read. A body is read only to back-fill an item with no current thumbnail:
 *    ONE job at a time, at most `perMinute` reads a minute (the connection allows 30 for everything the person does: a thumbnail never takes more than a
 *    third), only while the app is in the foreground, first come first served (the tiles on screen asked first), a job whose tile is gone before its turn
 *    dropped without a read.
 *  - A job reads the contents once and makes ONE small thing of them: a page, an SVG or a picture drawn by the thumbnailer (./host.ts: no script runs,
 *    nothing loads; one fit, one small JPEG for all three), or a text file's first lines. None of the three is read while the platform's renderer is not
 *    there yet; where a platform has none (a build without the native view) an SVG or a picture is handed to the tile as its own address, drawn plain.
 *  - Held in memory up to `keepChars` (the least recently used go); the sealed cache is the stored thumbnails' (./stored-thumbs.ts), by what they were made of.
 *  - A job that failed for a passing reason (busy, no keys yet, no answer) is asked again after 5 s, 30 s and 2 min; one that failed for good (the file is
 *    gone, its bytes are not the ones listed, the renderer could not draw it) is not asked again until the file changes.
 */
import { drawableSvg, endsAsSvg } from "../../../core/files/kind";

import type { LibraryItem } from "../types";
import { THUMB_ASSET_MAX, THUMB_RENDERER, type ThumbKind } from "./host";
import { type MediaKind, type MediaMade, type MediaSource, thumbOfMade } from "./media-shared";
import { imageSize, svgWithinCap, withinPixelCap } from "./pixel-cap";
import { imageMime, type ThumbHow, type ThumbSpec, textHead, thumbKey, thumbSpec } from "./spec";
import { putOf, type StoredThumbs, type Thumb } from "./stored-thumbs";

export type { Thumb } from "./stored-thumbs";

/** What a put came to (the wire's outcome): undefined when it could not be sent. `unwritable`: this connection can not put at all (a browser companion). */
export type PutOutcome = "done" | "no_keys" | "busy" | "not_found" | "stale" | "invalid" | "unwritable" | undefined;

export type Read = { kind: "bytes"; bytes: Uint8Array } | { kind: "text"; text: string } | { kind: "refused"; code: string };

/** Renders a page's markup, an SVG's text or a picture's `data:image/` address (`kind`, a page when left out) to a small JPEG address, or undefined when it can not be drawn. */
export type RenderPage = (source: string, id: string, kind?: ThumbKind) => Promise<Drawn>;

/**
 * The renderer's one other answer: its hidden view died or never answered (./host-health.ts), which says nothing of the page. The job is asked again
 * later (RETRY_MS) instead of being given up on for good, so one file that kills the view does not blank every thumbnail behind it.
 */
export const HOST_LOST = Object.freeze({ lost: true } as const);
/** What a renderer answers: the picture's address, undefined for a document it could not draw, or that the host was lost. */
export type Drawn = string | undefined | typeof HOST_LOST;

export type ThumbDeps = {
  read: (spec: ThumbSpec) => Promise<Read>;
  renderer: () => RenderPage | undefined;
  /** Whether this platform has a renderer at all (it may not be mounted yet): a drawing or a picture waits for it. Where there is none (a build without the native view), they are drawn plain. */
  rendering?: () => boolean;
  /** Resolves when one more read may be made. */
  pace: () => Promise<void>;
  /** How many bodies are read ahead of the one being drawn (default 1: none): the drawing is quick once the renderer is warm, the read is the wait. */
  readAhead?: number;
  now: () => number;
  after: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
  /** The thumbnails your Sylo keeps with the items. */
  stored?: StoredThumbs;
  /** Whether a put could go now: the connection is open, takes thumbnails and can write. A made thumbnail is not put (and not made for it) while it is not. */
  canPut?: () => boolean;
  /** Puts a thumbnail this device made, for the whole account. */
  put?: (item: LibraryItem, thumb: NonNullable<ReturnType<typeof putOf>>) => Promise<PutOutcome>;
  /** Whether the app is in the foreground: a body is read to back-fill only while it is. */
  foreground?: () => boolean;
  /** The platform's decoder for a picture the thumbnailer can not draw, a video's frame and length, or a PDF's first page (./media.ts); none where it can not make them from bytes. */
  media?: (kind: MediaKind, source: MediaSource, mime: string) => Promise<MediaMade | undefined>;
  /** base64 of some bytes. */
  base64: (bytes: Uint8Array) => string;
  /** Characters of thumbnails held in memory. */
  keepChars?: number;
};

type Held = { key: string; thumb: Thumb; chars: number };
type Made = { kind: "made"; thumb: Thumb; plain?: true };
type Job = { item: LibraryItem; spec: ThumbSpec; key: string; wanted: number; due: number; tries: number; final: boolean; inHand?: string; started?: true };
/** What a read came to: the contents, a reason to try again later or never, or that the tile left before the read was made. */
type Got = Read | { kind: "retry" } | { kind: "final" } | { kind: "skip" };

/**
 * Bodies read a minute to back-fill items that have no thumbnail yet, two thirds of what the connection allows (30 for everything the person does: the
 * other third is theirs); a thumbnail kept with its item reads none. A Library of 15 items nobody has drawn yet is read in one burst and drawn as the
 * bodies arrive, not at a tenth of a minute each.
 */
export const PER_MINUTE = 20;
/** Bodies the app reads ahead of the one being drawn. */
export const READ_AHEAD = 3;
/** Asked again after a passing failure: 5 s, 30 s, 2 min, then not until the tile is shown again. */
export const RETRY_MS: readonly number[] = [5_000, 30_000, 120_000];
/** What the renderer makes of a source, as a promise whatever the renderer is. */
function draw(render: RenderPage, source: string, id: string, kind?: ThumbKind): Promise<Drawn> {
  return render(source, id, kind);
}

/** What a drawing came to: the thumbnail, a document that can not be drawn (for good), or a host that was lost (asked again later). */
function drawn(uri: Drawn): Made | { kind: "retry" } | { kind: "final" } {
  if (typeof uri === "object") return { kind: "retry" };
  return uri === undefined ? { kind: "final" } : { kind: "made", thumb: { t: "image", uri } };
}

const charsOf = (thumb: Thumb): number => (thumb.t === "image" ? thumb.uri.length : thumb.text.length);

/** The passing refusals: asking again may be answered. Anything else is final for this version of the file. */
const PASSING = new Set(["no_keys", "busy", "unavailable"]);

export function createThumbs(deps: ThumbDeps) {
  const keepChars = deps.keepChars ?? 6_000_000;
  const held = new Map<string, Held>();
  let heldChars = 0;
  const jobs = new Map<string, Job>();
  const listeners = new Set<() => void>();
  let running = false;
  let timer: unknown;
  let epoch = 0;
  /** The item being made now, and whether it went while it was: what is made of it is not kept. */
  let making: string | undefined;
  let madeGone = false;

  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  // a stored thumbnail read, or let go, is told on like one made here
  deps.stored?.subscribe(tell);

  function hold(id: string, entry: Held): void {
    const old = held.get(id);
    if (old) heldChars -= old.chars;
    held.delete(id);
    held.set(id, entry);
    heldChars += entry.chars;
    for (const [oldest, value] of held) {
      if (heldChars <= keepChars || held.size <= 1) break;
      held.delete(oldest);
      heldChars -= value.chars;
    }
  }

  function peek(item: LibraryItem): Thumb | undefined {
    const key = thumbKey(item);
    const have = held.get(item.id);
    if (have?.key === key) return have.thumb;
    // the one your Sylo keeps, stale or not: drawn until a device with the current renderer replaces it
    return deps.stored?.peek(item);
  }

  /** What waits for the renderer rather than being drawn plain: a page always, a drawing or a picture where the platform has one. */
  const waits = (how: ThumbHow): boolean => how === "html" || ((how === "svg" || how === "image") && deps.rendering?.() === true);

  /** The next job that is due: contents in hand first (no read), then the back-fill, only in the foreground. */
  function pickJob(): Job | undefined {
    const now = deps.now();
    const eligible = (job: Job) => job.started === undefined && !job.final && job.due <= now && !(waits(job.spec.how) && deps.renderer() === undefined);
    for (const job of jobs.values()) {
      if (job.inHand !== undefined && eligible(job)) return job;
    }
    if (deps.foreground?.() === false) return undefined;
    for (const job of jobs.values()) {
      if (job.wanted > 0 && job.inHand === undefined && eligible(job)) return job;
    }
    return undefined;
  }

  /**
   * Runs the jobs that are due, until none is; sets a timer for the soonest one that waits to be asked again. Bodies are read up to `readAhead` ahead of the
   * one being drawn (each read asks the pacer for its turn, in order), and drawn one at a time, in the order the tiles asked: a read is the wait, a draw by a
   * warm renderer is quick, so one tile's read never leaves the renderer idle and one slow read does not hold up the ones behind it.
   */
  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    const mine = epoch;
    const ahead = Math.max(1, deps.readAhead ?? 1);
    const lane: { job: Job; got: Promise<Got> }[] = [];
    // start reads while there is room (a job whose contents are in hand has nothing to read)
    const fill = () => {
      while (lane.length < ahead) {
        const job = pickJob();
        if (job === undefined) break;
        job.started = true;
        lane.push({ job, got: gotFor(job, mine) });
      }
    };
    try {
      // a burst of tiles asks in the same turn: let them all land, so the first reads start together and in the order asked
      await Promise.resolve();
      for (;;) {
        if (mine !== epoch) return;
        fill();
        const next = lane.shift();
        if (next === undefined) break;
        const got = await next.got;
        if (mine !== epoch) return;
        // the ones behind are read while this one is drawn
        fill();
        await run(next.job, got);
      }
    } finally {
      if (mine === epoch) running = false;
      for (const left of lane) left.job.started = undefined;
    }
    if (mine !== epoch) return;
    const waiting = [...jobs.values()].filter((job) => (job.wanted > 0 || job.inHand !== undefined) && !job.final && job.due > deps.now());
    if (waiting.length > 0 && timer === undefined) {
      const soonest = Math.min(...waiting.map((job) => job.due));
      timer = deps.after(
        () => {
          timer = undefined;
          void pump();
        },
        Math.max(0, soonest - deps.now()) + 1,
      );
    }
  }

  /** What a job's contents are: the words in hand, or a read once the pacer says so. */
  async function gotFor(job: Job, mine: number): Promise<Got> {
    if (job.inHand !== undefined) return { kind: "text", text: job.inHand };
    await deps.pace();
    // the tile left while it waited its turn, or the session ended: nothing is read for it
    if (mine !== epoch || job.wanted <= 0 || jobs.get(job.item.id) !== job) return { kind: "skip" };
    try {
      return await deps.read(job.spec);
    } catch {
      return { kind: "retry" };
    }
  }

  async function run(job: Job, got: Got): Promise<void> {
    const mine = epoch;
    job.started = undefined;
    // the item went (deleted here or elsewhere) while its contents were being read: nothing is made of them
    if (got.kind === "skip" || jobs.get(job.item.id) !== job) return;
    making = job.item.id;
    madeGone = false;
    const outcome = await make(job.spec, job.item.id, got);
    const gone = madeGone;
    making = undefined;
    madeGone = false;
    if (mine !== epoch || gone) return;
    if (outcome.kind === "made") {
      jobs.delete(job.item.id);
      const entry = { key: job.key, thumb: outcome.thumb, chars: charsOf(outcome.thumb) };
      hold(job.item.id, entry);
      tell();
      // a drawing or picture handed to the tile as it is (no renderer here) is not put: a device with a renderer draws it, once, for everyone
      if (outcome.plain !== true) void store(job.item, outcome.thumb, 0);
      return;
    }
    job.tries += 1;
    if (outcome.kind === "final" || job.tries > RETRY_MS.length) {
      job.final = true;
      tell();
      return;
    }
    job.due = deps.now() + (RETRY_MS[job.tries - 1] ?? 120_000);
  }

  /** Puts what was made so every device draws it from the list. `stale` (the item changed meanwhile) is dropped; another device's put that won is `done`; a connection that can not write puts nothing. */
  async function store(item: LibraryItem, thumb: Thumb, tries: number): Promise<void> {
    const mine = epoch;
    const body = putOf(thumb);
    if (deps.put === undefined || body === undefined || item.contentOf === undefined || deps.canPut?.() === false) return;
    let outcome: PutOutcome;
    try {
      outcome = await deps.put(item, body);
    } catch {
      outcome = undefined;
    }
    if (mine !== epoch) return;
    if (outcome === "done") {
      deps.stored?.note(item, item.contentOf, THUMB_RENDERER, thumb);
      return;
    }
    if ((outcome === undefined || outcome === "busy" || outcome === "no_keys") && tries < RETRY_MS.length) {
      deps.after(() => void store(item, thumb, tries + 1), RETRY_MS[tries] ?? 120_000);
    }
  }

  async function make(spec: ThumbSpec, id: string, answer: Got): Promise<Made | { kind: "retry" } | { kind: "final" }> {
    const how: ThumbHow = spec.how;
    const render = how === "text" ? undefined : deps.renderer();
    if (render === undefined && waits(how)) return { kind: "retry" };
    if (answer.kind === "retry" || answer.kind === "final") return answer;
    if (answer.kind === "skip") return { kind: "retry" };
    if (answer.kind === "refused") return PASSING.has(answer.code) ? { kind: "retry" } : { kind: "final" };
    try {
      if (how === "html") {
        if (render === undefined) return { kind: "retry" };
        const html = answer.kind === "text" ? answer.text : new TextDecoder("utf-8").decode(answer.bytes);
        return drawn(await draw(render, html, id));
      }
      if (how === "svg") {
        // a document's drawing arrives as its words, a file's as bytes
        const bytes = answer.kind === "text" ? new TextEncoder().encode(answer.text) : answer.kind === "bytes" ? answer.bytes : undefined;
        if (bytes === undefined || !drawableSvg(bytes)) return { kind: "final" };
        const text = answer.kind === "text" ? answer.text : new TextDecoder("utf-8").decode(bytes);
        if (answer.kind === "text" && !endsAsSvg(text)) return { kind: "final" };
        // the size it declares decides first, from its text: over the cap it is drawn by nothing, not by the thumbnailer and not plain by the tile
        if (!svgWithinCap(text)) return { kind: "final" };
        if (render !== undefined && text.length <= THUMB_ASSET_MAX) return drawn(await draw(render, text, id, "svg"));
        return { kind: "made", plain: true, thumb: { t: "image", uri: `data:image/svg+xml;base64,${deps.base64(bytes)}` } };
      }
      if (how === "text" && answer.kind === "text") {
        const head = textHead(new TextEncoder().encode(answer.text));
        return head === undefined || head.trim() === "" ? { kind: "final" } : { kind: "made", thumb: { t: "text", text: head } };
      }
      if (answer.kind !== "bytes") return { kind: "final" };
      if (how === "image") {
        const mime = imageMime(answer.bytes);
        if (mime === undefined) return { kind: "final" };
        // the size its header declares decides first: a small file can declare gigabytes of pixels, and nothing decodes it (not the thumbnailer, not the tile)
        if (!withinPixelCap(imageSize(answer.bytes))) return { kind: "final" };
        const uri = `data:${mime};base64,${deps.base64(answer.bytes)}`;
        if (render !== undefined && uri.length <= THUMB_ASSET_MAX) return drawn(await draw(render, uri, id, "image"));
        return { kind: "made", plain: true, thumb: { t: "image", uri } };
      }
      if (how === "photo" || how === "video" || how === "pdf") {
        const made = deps.media === undefined ? undefined : await deps.media(how === "photo" ? "image" : how, { bytes: answer.bytes }, spec.mime ?? "");
        return made === undefined ? { kind: "final" } : { kind: "made", thumb: thumbOfMade(made, deps.base64) };
      }
      const text = textHead(answer.bytes);
      return text === undefined || text.trim() === "" ? { kind: "final" } : { kind: "made", thumb: { t: "text", text } };
    } catch {
      return { kind: "final" };
    }
  }

  function want(item: LibraryItem): () => void {
    const spec = thumbSpec(item);
    // nothing this device can make (a video or a PDF on a phone) is still drawn from the thumbnail another device, or this one at upload, put with the file
    if (spec === undefined) return deps.stored?.want(item) ?? (() => undefined);
    const key = thumbKey(item);
    const letGo = deps.stored?.want(item) ?? (() => undefined);
    // a current thumbnail is kept with the item (or made here already): nothing to make
    if (held.get(item.id)?.key === key || deps.stored?.isCurrent(item) === true) {
      tell();
      return letGo;
    }
    let job = jobs.get(item.id);
    if (job === undefined || job.key !== key) {
      job = { item, spec, key, wanted: 0, due: 0, tries: 0, final: false };
      jobs.set(item.id, job);
    }
    job.wanted += 1;
    // shown again: a job that gave up is asked once more
    if (job.final && job.wanted === 1) {
      job.final = false;
      job.tries = 0;
      job.due = 0;
    }
    void pump();
    let released = false;
    const mine = job;
    return () => {
      if (released) return;
      released = true;
      letGo();
      mine.wanted -= 1;
      if (mine.wanted <= 0 && mine.inHand === undefined && jobs.get(item.id) === mine) jobs.delete(item.id);
    };
  }

  /** The contents of an item are in hand (a page opened): its thumbnail is made of them with no read, if it has no current one. */
  function offer(item: LibraryItem, contents: string): void {
    const spec = thumbSpec(item);
    if (spec === undefined || (spec.how !== "html" && spec.how !== "text" && spec.how !== "svg")) return;
    const key = thumbKey(item);
    if (held.get(item.id)?.key === key || deps.stored?.isCurrent(item) === true) return;
    let job = jobs.get(item.id);
    if (job === undefined || job.key !== key) {
      job = { item, spec, key, wanted: 0, due: 0, tries: 0, final: false };
      jobs.set(item.id, job);
    }
    job.inHand = contents;
    job.final = false;
    void pump();
  }

  /** Whether this device is still making, or fetching, the item's thumbnail: a tile with none shows a quiet loading face for as long as this is so, and no longer. */
  function pending(item: LibraryItem): boolean {
    if (deps.stored?.pending(item) === true) return true;
    if (thumbSpec(item) === undefined) return false;
    const job = jobs.get(item.id);
    if (job === undefined || job.key !== thumbKey(item)) {
      // the tile has not asked yet (it does as it is drawn), unless the fetch gave up on it
      return deps.stored?.gaveUp(item) !== true;
    }
    if (job.final) return false;
    // a page on a platform with no renderer (a build without the native view) is never made here: its tile is not left waiting
    return !(waits(job.spec.how) && deps.renderer() === undefined && deps.rendering?.() === false);
  }

  return {
    peek,
    want,
    offer,
    pending,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    renderersChanged(): void {
      void pump();
    },
    /** The item is gone (deleted here or on another device): its thumbnail, kept or on its way, goes with it, so what it showed is not left behind. */
    drop(id: string): void {
      const old = held.get(id);
      if (old) heldChars -= old.chars;
      held.delete(id);
      jobs.delete(id);
      if (making === id) madeGone = true;
      deps.stored?.drop(id);
      tell();
    },
    /** The session ended: nothing held, nothing waiting, nothing running is answered. */
    forget(): void {
      epoch += 1;
      running = false;
      held.clear();
      heldChars = 0;
      jobs.clear();
      deps.stored?.forget();
      if (timer !== undefined) deps.clear(timer);
      timer = undefined;
      tell();
    },
    /** For tests: how many jobs are waiting. */
    waiting: () => jobs.size,
  };
}

export type Thumbs = ReturnType<typeof createThumbs>;
