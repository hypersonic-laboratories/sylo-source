// The person's feed on the wire (client protocol, rules 326 to 336): the `feed` marker and the brief in the sync of every connection of minor 26
// or more and after each change; the posts a run wrote, or the person deleted or put back, each as a `feed_post`; the list a device pages in; and
// the five ops a device sends (an update, a new brief, a delete, an undo), each answered `feed_result` on its own connection. What is written is
// the desk's in feed.ts; where it is kept is the sealed store's.
//
// The posts are the person's content: what is logged here is an op's kind, outcome and code, and counts, never an id or a word.
//
// A telling follows a change and names the posts the change touched, so a device holds every post it was told of and lists only to page in the
// rest. It goes to every connection first and the answer to the op that caused it follows on its own, as the notes' and pages' do.

import type { FeedMove, FeedStore } from "@sylo/loop/feed-store";
import { likedPosts } from "@sylo/loop/feed-taste";
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  FEED_DEFAULT_BRIEF,
  type FeedBriefWire,
  type FeedGone,
  type FeedWirePost,
  feedGoneSchema,
  feedWirePostSchema,
  wirePost,
} from "@sylo/protocol/client/feed";
import type { FeedPageFrame, FeedRateFrame, FeedResultFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { FEED_MEDIA_A_MINUTE, FEED_PAGE_BYTES, MAX_FEED_POSTS } from "@sylo/protocol/client/frames";
import { utf8Length } from "@sylo/protocol/json";
import type { FeedAnswer, FeedChange, FeedDesk } from "./feed.ts";
import { type Log, type LogFields, logEvent } from "./log.ts";
import { Allowance } from "./notes.ts";
import { wantsKey } from "./sealed-store.ts";

const CHANGED_KEY = "feed.changed";
const TOLD_KEY = "feed.told";
/**
 * Set (content-free: a flag, never a word about the person) when a pick was written knowing something of the person: what they follow or told their Sylo. A feed
 * written around that is not one that knows nothing, so while its brief is still the starting words the brief is told as theirs (`edited`) and the card that
 * asks what they are into does not open first. Kept by the desk (feed.ts), told here.
 */
export const FEED_KNOWS_KEY = "feed.knows";
const NEVER = "1970-01-01T00:00:00.000Z";

type Op = "refresh" | "brief" | "delete" | "restore" | "move" | "rate";
type FeedRating = FeedRateFrame["rating"];
type Code = "no_keys" | "busy" | "not_found" | "refused";

export interface FeedWireHost {
  readonly feed: FeedStore;
  /** The desk that writes: what it is asked and tells. */
  readonly desk: Pick<FeedDesk, "working" | "lastEnd" | "request" | "setBrief" | "remove" | "restore" | "move" | "rate">;
  /** The marker of the store the feed is kept in (rule 138): the notes desk's. */
  readonly marker: () => string;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly now: () => number;
  /** Whether the feed can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's ops and lists for the person (rule 150). */
  readonly ops: Allowance;
  readonly lists: Allowance;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly keepAlive?: (work: Promise<unknown>) => void;
  readonly log?: Log;
}

export class FeedWire {
  readonly #host: FeedWireHost;
  readonly #log: Log;
  /**
   * What was last told as the marker (without its time), kept beside the object so a restart does not tell again what every connection
   * holds; and as the brief, in memory only, since the brief is the person's words and nothing of it is kept in the clear. A change that
   * changes neither tells nothing of it.
   */
  #marker: string | undefined;
  readonly #media = new WeakMap<WebSocket, Allowance>();
  #brief: string | undefined;
  /** Tellings run one after another, so two changes close together tell what each touched in order. */
  #telling: Promise<void> = Promise.resolve();

  constructor(host: FeedWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The `feed` and `feed_brief` of a sync (rule 327): none while the feed can't be read (rule 327), and the connection goes on without them. */
  async syncFrames(): Promise<ServerFrame[]> {
    if (!this.#host.ready()) {
      return [];
    }
    try {
      // Only a telling sets what every connection was told: a sync reaches one connection, and a change that lands between a desk's change and
      // its telling must still be told to the others.
      const { marker, brief } = await this.#read();
      return [
        { ...marker, changed: this.#changed() },
        { type: "feed_brief", brief },
      ];
    } catch (error) {
      if (wantsKey(error)) {
        return [];
      }
      throw error;
    }
  }

  /**
   * The feed changed. `posts` are the ids of those a run wrote, or the person deleted or put back: each is told as it is now, or as the
   * tombstone it became (rule 329). Then the marker, with the time that stands for the change when posts or the brief changed (rule 327), and
   * the brief if it is not what every connection was told. Never fails its caller: a feed that can't be read now is told when it can.
   */
  tell(posts: readonly string[] = []): Promise<void> {
    this.#telling = this.#telling.then(() => this.#tell(posts)).catch((error: unknown) => this.#tellFailed(error, posts));
    this.#host.keepAlive?.(this.#telling);
    return this.#telling;
  }

  /**
   * A device asks for a page of the feed (rule 328): answered on its connection alone with one `feed_page`. A connection before places (`placed`
   * false) is served the order it knows, newest written first, since a page out of that order would be refused (rule 485).
   */
  async list(socket: WebSocket, requestId: string, before: { readonly at: number; readonly post: string } | undefined, placed = true): Promise<void> {
    let code: Code | undefined;
    let page: { posts: FeedWirePost[]; more: boolean } = { posts: [], more: false };
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.lists.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        page = await this.#page(before, placed);
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    this.#log("feed.list", { outcome: code === undefined ? "done" : "refused", ...(code === undefined ? { posts: page.posts.length } : { code }) });
    const frame: FeedPageFrame =
      code === undefined
        ? { type: "feed_page", requestId, ...page, store: this.#host.marker() }
        : { type: "feed_page", requestId, posts: [], more: false, code };
    this.#host.sendTo(socket, frame);
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  /** The person (or the app opening) asks for an update (rule 331). */
  refresh(socket: WebSocket, opId: string, trigger: "open" | "pull"): Promise<void> {
    return this.#answer(socket, opId, "refresh", async () => answered(await this.#host.desk.request(trigger)), { trigger });
  }

  /** The person changed the brief (rule 331): a real change is kept and starts one post at once. */
  setBrief(socket: WebSocket, opId: string, text: string): Promise<void> {
    return this.#answer(socket, opId, "brief", async () => answered(await this.#host.desk.setBrief(text)));
  }

  /** The person deleted a post (rule 332): done once, so a delete sent again for a post already deleted is answered `done`. */
  delete(socket: WebSocket, opId: string, post: string): Promise<void> {
    return this.#answer(socket, opId, "delete", async () => this.#toggle(post, (id) => this.#host.desk.remove(id)));
  }

  /** The person put a post back within the tombstone's life (rule 332): done once, as a delete is. */
  restore(socket: WebSocket, opId: string, post: string): Promise<void> {
    return this.#answer(socket, opId, "restore", async () => this.#toggle(post, (id) => this.#host.desk.restore(id)));
  }

  /** The person moved a post (rule 482): done when it is where it was sent, `not_found` for a post that is not kept or is deleted. */
  move(socket: WebSocket, opId: string, post: string, how: FeedMove): Promise<void> {
    return this.#answer(socket, opId, "move", async () => this.#toggle(post, (id) => this.#host.desk.move(id, how)));
  }

  /**
   * The person gave a post a thumbs up or down, or took it back (rule 964): done when the post holds that thumb after, `not_found` for a post
   * that is not kept or is deleted, `refused` for a thumbs up on a post that takes none (one not picked from the web). A thumbs down deletes the
   * post as a delete does (rule 332), so sent again it is `done`.
   */
  rate(socket: WebSocket, opId: string, post: string, rating: FeedRating): Promise<void> {
    return this.#answer(socket, opId, "rate", async () => this.#toggle(post, (id) => this.#host.desk.rate(id, rating)));
  }

  /**
   * A device asks for pictures its posts name (rule 484): each id is answered with its own `feed_media` on this connection alone, in the order
   * asked: the bytes, `gone` for one that is not kept (or whose post is deleted), `busy` while the keys are missing or the connection's minute
   * is used up. The bytes are opened only here, and only for a picture whose post is kept.
   */
  async media(socket: WebSocket, ids: readonly string[]): Promise<void> {
    const counts = { served: 0, gone: 0, busy: 0 };
    let rekey = false;
    for (const id of ids) {
      let answer: { frame: Extract<ServerFrame, { type: "feed_media" }>; kind: keyof typeof counts };
      try {
        answer = await this.#picture(socket, id);
      } catch (error) {
        rekey ||= wantsKey(error);
        if (!wantsKey(error)) {
          this.#host.failed(error);
        }
        answer = { frame: { type: "feed_media", id, busy: true }, kind: "busy" };
      }
      counts[answer.kind] += 1;
      this.#host.sendTo(socket, answer.frame);
    }
    this.#log("feed.media", counts);
    if (rekey || !this.#host.ready()) {
      this.#host.rekey();
    }
  }

  async #picture(socket: WebSocket, id: string): Promise<{ frame: Extract<ServerFrame, { type: "feed_media" }>; kind: "served" | "gone" | "busy" }> {
    if (!this.#host.ready() || !this.#mediaAllowance(socket).take(this.#host.now())) {
      return { frame: { type: "feed_media", id, busy: true }, kind: "busy" };
    }
    // The post is checked from the clear column before the picture is opened, so a picture of a deleted post is never decrypted.
    const owner = await this.#host.feed.mediaPost(id);
    const post = owner === undefined ? undefined : await this.#host.feed.get(owner);
    const media = post === undefined || post.deletedAt !== undefined ? undefined : await this.#host.feed.getMedia(id);
    if (media === undefined || media.post !== post?.id) {
      return { frame: { type: "feed_media", id, gone: true }, kind: "gone" };
    }
    return { frame: { type: "feed_media", id, mime: media.type, data: encodeBase64url(media.bytes) }, kind: "served" };
  }

  // The minute's pictures for one connection (rule 484): kept beside the socket, so it goes with it.
  #mediaAllowance(socket: WebSocket): Allowance {
    let allowance = this.#media.get(socket);
    if (allowance === undefined) {
      allowance = new Allowance(FEED_MEDIA_A_MINUTE);
      this.#media.set(socket, allowance);
    }
    return allowance;
  }

  // Delete and restore are done when the post is as asked after: one that was already so is `done`, one that is not kept (or past its
  // tombstone) is `not_found`. The desk decides inside the object's order, so no second read can disagree with it.
  async #toggle(post: string, change: (id: string) => Promise<FeedChange | "refused">): Promise<Partial<FeedResultFrame> | Code> {
    const changed = await change(post);
    if (changed === "missing") {
      return "not_found";
    }
    return changed === "refused" ? "refused" : {};
  }

  // Checks in rule 332's order and answers with the first code that holds, or `done`. Whatever goes wrong otherwise is reported and answered
  // `refused`: the op may have changed nothing a device needs to know of, and it may send it again.
  async #answer(socket: WebSocket, opId: string, op: Op, carryOut: () => Promise<Partial<FeedResultFrame> | Code>, extra: LogFields = {}): Promise<void> {
    let result: Partial<FeedResultFrame> | Code;
    if (!this.#host.ready()) {
      result = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      result = "busy";
    } else {
      try {
        result = await carryOut();
      } catch (error) {
        result = this.#codeOf(error);
      }
    }
    // The desk told its change as it made it: the answer follows that telling (rule 332).
    await this.#telling;
    const code = typeof result === "string" ? result : undefined;
    // An update ask says whether it started and, when it was held, why and when the same ask would be taken: counts and codes, so a held open can be told from a started one.
    const asked = typeof result === "string" || result.started === undefined ? {} : { started: result.started, ...heldFields(result) };
    this.#log("feed.op", { op, outcome: code === undefined ? "done" : "refused", ...extra, ...(code === undefined ? asked : { code }) });
    const frame: FeedResultFrame =
      typeof result === "string" ? { type: "feed_result", opId, outcome: "refused", code: result } : { type: "feed_result", opId, outcome: "done", ...result };
    this.#host.sendTo(socket, frame);
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  #codeOf(error: unknown): Code {
    if (wantsKey(error)) {
      return "no_keys";
    }
    this.#host.failed(error);
    return "refused";
  }

  // A telling that failed: the time that stands for the change moves, so a device lists for what it missed; a store that wants keys is told
  // once they come back (the sync carries the marker), anything else is reported.
  #tellFailed(error: unknown, ids: readonly string[]): void {
    this.#markChanged(ids);
    if (!wantsKey(error)) {
      this.#host.failed(error);
    }
  }

  // Posts were touched that no connection was told of: the time moves on its own (rule 327), so the next sync differs from what devices hold.
  #markChanged(ids: readonly string[]): void {
    if (ids.length > 0) {
      this.#host.storage.kv.put(CHANGED_KEY, Math.max(this.#host.now(), this.#changed() + 1));
    }
  }

  async #tell(ids: readonly string[]): Promise<void> {
    if (!this.#host.ready()) {
      // Nothing can be told now. A device that comes back must find its time moved, or it would never list for these posts.
      this.#markChanged(ids);
      return;
    }
    const frames: ServerFrame[] = [];
    let changed = false;
    const posts = await this.#host.serialize(async () => {
      const [held, state] = await Promise.all([Promise.all(ids.map((id) => this.#host.feed.get(id))), this.#host.feed.state()]);
      const liked = likedPosts(state?.taste ?? []);
      return held.flatMap((post) => (post === undefined ? [] : [rated(wirePost(post), liked)]));
    });
    for (const post of posts) {
      // A post the wire schema refuses is passed over, never a reason to tell nothing of the others; the change is still told.
      changed = true;
      if (feedWirePostSchema.safeParse(post).success || feedGoneSchema.safeParse(post).success) {
        frames.push({ type: "feed_post", post: post as FeedWirePost | FeedGone });
      }
    }
    const { marker, brief } = await this.#host.serialize(() => this.#read());
    // The brief is told when it differs from what every connection was told; it moves no marker, as a device takes it whole.
    const told = this.#knownMarker();
    if (briefPrint(brief) !== this.#brief) {
      this.#brief = briefPrint(brief);
      frames.push({ type: "feed_brief", brief });
    }
    // A post touched, or posts gone (a count that moved), is a change a device that missed it must list again for (rule 327).
    const markerText = JSON.stringify({ ...marker, changed: 0 });
    const countMoved = told !== undefined && (JSON.parse(told) as { count: number }).count !== marker.count;
    if (markerText === told && !changed) {
      this.#sendAll(frames);
      return;
    }
    this.#keepMarker(markerText);
    const after = this.#changed();
    const now = changed || countMoved ? Math.max(this.#host.now(), after + 1) : after;
    if (now !== after) {
      this.#host.storage.kv.put(CHANGED_KEY, now);
    }
    frames.push({ ...marker, changed: now, ...(now === after ? {} : { after }) });
    this.#sendAll(frames);
  }

  #sendAll(frames: readonly ServerFrame[]): void {
    for (const frame of frames) {
      this.#host.broadcast(frame);
    }
  }

  // The marker last told: nothing of a post or a word, only the store, counts and times, so it is kept as the pages' `changed` is.
  #knownMarker(): string | undefined {
    if (this.#marker === undefined) {
      const held: unknown = this.#host.storage.kv.get(TOLD_KEY);
      this.#marker = typeof held === "string" ? held : undefined;
    }
    return this.#marker;
  }

  #keepMarker(marker: string): void {
    this.#marker = marker;
    this.#host.storage.kv.put(TOLD_KEY, marker);
  }

  /** The time that stands for the latest change to the feed (rule 327): 0 while none is recorded. */
  #changed(): number {
    const held: unknown = this.#host.storage.kv.get(CHANGED_KEY);
    return typeof held === "number" ? held : 0;
  }

  async #read(): Promise<{ marker: Extract<ServerFrame, { type: "feed" }>; brief: FeedBriefWire }> {
    const [state, count] = await Promise.all([this.#host.feed.state(), this.#host.feed.count()]);
    const last = state?.lastStartedAt === undefined ? undefined : Date.parse(state.lastStartedAt);
    const generating = this.#host.desk.working;
    // How the update that began at `lastAt` ended (capability `feed_end`, lowered away for a connection that does not speak it): told once it is over, and
    // never for an earlier one, which a newer start has made no longer the last.
    const end = this.#host.desk.lastEnd;
    return {
      marker: {
        type: "feed",
        store: this.#host.marker(),
        count,
        changed: this.#changed(),
        generating,
        ...(last === undefined || Number.isNaN(last) ? {} : { lastAt: last }),
        ...(!generating && end !== undefined && end.at === last ? { ended: end.how } : {}),
      },
      brief: state === undefined ? { text: FEED_DEFAULT_BRIEF, edited: false, at: NEVER } : this.#told(state.brief),
    };
  }

  // The brief as a device is told it: the person's own words, else the starting words, told as theirs once a pick knew the person (`FEED_KNOWS_KEY`).
  #told(brief: { readonly text: string; readonly edited: boolean; readonly updatedAt: string }): FeedBriefWire {
    const edited = brief.edited || this.#host.storage.kv.get(FEED_KNOWS_KEY) === true;
    return { text: brief.text, edited, at: brief.updatedAt };
  }

  // The first posts of the order, or those after `before`, as many as fit a frame (rule 328): at most 50 and `FEED_PAGE_BYTES` of them.
  async #page(before: { readonly at: number; readonly post: string } | undefined, placed: boolean): Promise<{ posts: FeedWirePost[]; more: boolean }> {
    const liked = likedPosts((await this.#host.feed.state())?.taste ?? []);
    const stored = await this.#host.feed.list({
      limit: MAX_FEED_POSTS + 1,
      order: placed ? "place" : "time",
      ...(before === undefined ? {} : { before: { at: before.at, id: before.post } }),
    });
    const posts: FeedWirePost[] = [];
    let bytes = 0;
    const room = stored.slice(0, MAX_FEED_POSTS);
    for (const post of room) {
      // A connection before places is served the order it knows, so its posts carry none.
      const shown = rated(wirePost(post), liked) as FeedWirePost;
      const { place: _place, ...unplaced } = shown;
      const wire = placed ? shown : unplaced;
      // A stored post the wire refuses is passed over: one bad record never costs the page.
      if (!feedWirePostSchema.safeParse(wire).success) {
        continue;
      }
      bytes += utf8Length(JSON.stringify(wire));
      if (posts.length > 0 && bytes > FEED_PAGE_BYTES) {
        return { posts, more: true };
      }
      posts.push(wire as FeedWirePost);
    }
    return { posts, more: posts.length > 0 && stored.length > room.length };
  }
}

// A live post as it is told now: lit when it holds a thumbs up (rule 964). A tombstone is told as it is.
function rated(post: FeedWirePost | FeedGone, liked: ReadonlySet<string>): FeedWirePost | FeedGone {
  return "title" in post && liked.has(post.id) ? { ...post, rating: "up" } : post;
}

// What makes a brief the one every connection was told: its words and whether the person wrote them, not the time it was kept.
function briefPrint(brief: FeedBriefWire): string {
  return JSON.stringify([brief.text, brief.edited]);
}

// Why an update was held, as the log tells it: the reason, and the time (ms, the server's clock) the same ask would be taken.
function heldFields(result: Partial<FeedResultFrame>): { readonly why?: string; readonly next_at_ms?: number } {
  return { ...(result.why === undefined ? {} : { why: result.why }), ...(result.nextAt === undefined ? {} : { next_at_ms: result.nextAt }) };
}

// What an update came to, as an answer (rule 331): started, or why not and when it would be taken.
function answered(answer: FeedAnswer): Partial<FeedResultFrame> {
  return answer.started ? { started: true } : { started: false, why: answer.reason, ...(answer.nextAt === undefined ? {} : { nextAt: answer.nextAt }) };
}
