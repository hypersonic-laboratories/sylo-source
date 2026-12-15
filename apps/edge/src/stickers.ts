// Stickers: what the person and their Sylo have done together, collected in a book (the catalog: packages/protocol client/stickers.ts).
// Your Sylo awards them, never a device: every fact a sticker needs is committed here, and one place that awards makes "never twice" one
// check, the same on every device and after a reinstall. A device only shows the book, and claims the few stickers only it can witness.
//
// Each commit point that can earn a sticker tells the desk what it saw (`saw`), after the commit succeeded. The award runs in the object's
// one order of changes (`serialize`), after the change that caused it: it reads the book, adds the ids not in it, and writes it once. Only
// what happened counts (an approval carried out, an import that brought a note, an account that ended connected), and a sticker once earned
// stays, whatever comes after: disconnecting or forgetting takes nothing back. Count stickers read the stores' own counts after the change
// (live notes, subjects in use, connections), never a counter here, so a retry, a restart or a frame sent twice counts nothing twice.
//
// A sticker is a moment where something real happened for the person: no streak, no count that climbs, no time of day, nothing for using a
// feature. A fact a commit point tells the desk may earn nothing today (its sticker was retired): it is dropped before any book is read.
//
// An award is never part of the op that caused it: it is queued after it, and whatever goes wrong with it is reported for the error
// tracker and logged as a code, never thrown back. An id is content, so no log line, error or diagnostics entry holds one: what is logged
// is `stickers.awarded` with a count.
//
// The sweep looks over what is already true once for each catalog version, as the object wakes with keys: a person who did things before
// the book existed (or before a sticker was added) gets those stickers quietly, for one summary card instead of a celebration each. No book
// is made for nothing, so a person who has done nothing yet is looked over again at the next wake.
import { PROVIDERS } from "@sylo/connectors/providers";
import type { RunReport } from "@sylo/loop/runs";
import { isComputerPlatform } from "@sylo/protocol/client/frames";
import {
  isClaimable,
  isRetired,
  STICKERS,
  STICKERS_CATALOG_VERSION,
  type Sticker,
  type StickerActionKind,
  stickerActionKinds,
} from "@sylo/protocol/client/stickers";
import { type Deployment, offersHandsTo, type SigningEnv } from "./env.ts";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { type EarnedSticker, isStickerId, keptLook, MAX_EARNED, type StickerBook, type StickerLook, type StickerStore } from "./sticker-book.ts";

/**
 * What a commit point saw, after its commit succeeded, as the desk is told it. Each is what happened, never what was asked: a detector
 * tells `carried_out` only for an approval carried out `done`, `imported` only with the notes an import brought, `routine_ran` only for a
 * run that ended well, and nothing at all for a reaction. Commit points keep telling the desk everything they see; what earns a sticker
 * is the desk's to say, and several facts earn none now.
 */
export type StickerFact =
  /** Your Sylo was given a name. */
  | { readonly fact: "profile_named" }
  /** An account of `provider` ended connected; `live` is how many connections are kept now, this one included. */
  | { readonly fact: "connected"; readonly provider: string; readonly live: number }
  /** An import brought `count` notes. */
  | { readonly fact: "imported"; readonly count: number }
  /** An action of `kind` was carried out, done, by a command of `namespace`: one a device approved, or (an event only, as a delete earns nothing) one that reaches no one else and ran at once. */
  | { readonly fact: "carried_out"; readonly kind: StickerActionKind; readonly namespace: string }
  /** An approval whose signature checked. */
  | { readonly fact: "approved" }
  /** The person declined an approval card. */
  | { readonly fact: "declined" }
  /** A routine was signed and is active. */
  | { readonly fact: "routine_signed" }
  /** A routine's run ended well; `now` when it ran because the person asked, not on its schedule. */
  | { readonly fact: "routine_ran"; readonly now?: true }
  /** A command ran without an error, in a turn the person's message started. */
  | { readonly fact: "command_ran"; readonly namespace: string; readonly action: string }
  /** A note was kept, by `by`; `live` is how many notes are kept now. */
  | { readonly fact: "note_kept"; readonly by: NoteBy; readonly live: number }
  /** A forgotten note was put back. */
  | { readonly fact: "note_restored" }
  /** A Mepedia page was made with an article. */
  | { readonly fact: "page_made" }
  /** Mepedia's pages kept now, after a change of them. */
  | { readonly fact: "pages"; readonly count: number }
  /** The person wrote a page's article themselves, on a device. */
  | { readonly fact: "page_written" }
  /** Your Sylo wrote a page's article again, as the page's notes changed. */
  | { readonly fact: "article_updated" }
  /** The person corrected a note on a device. */
  | { readonly fact: "note_corrected" }
  /** The notes' subjects in use, after a change of the notes or a filing. */
  | { readonly fact: "subjects"; readonly inUse: number }
  /** The person set what their Sylo keeps. */
  | { readonly fact: "keeping_set" }
  /** The person chose how much their Sylo does on its own: `level`, the level they chose. */
  | { readonly fact: "autonomy_set"; readonly level?: string }
  /** The person said what they'd like to be called. */
  | { readonly fact: "person_named" }
  /** The person reacted to a message with an emoji: the one fact a reaction of theirs is, and it earns only the sticker for reacting. */
  | { readonly fact: "reacted" }
  /** Your Sylo reacted to one of the person's messages with an emoji. */
  | { readonly fact: "sylo_reacted" }
  /** The person pinned a side chat. */
  | { readonly fact: "thread_pinned" }
  /** A background run (a Thing) ended done. */
  | { readonly fact: "run_done" }
  /** The person stopped a running turn or run. */
  | { readonly fact: "stopped" }
  /** A payment card was added to the wallet. */
  | { readonly fact: "card_added" }
  /** A device host was linked, of `platform`. */
  | { readonly fact: "host_linked"; readonly platform: string }
  /** The person set what their feed is about (once the feed fires it). */
  | { readonly fact: "feed_brief_set" }
  /** A device claimed a sticker only it can witness: taken only for one on the claimable list. */
  | { readonly fact: "claimed"; readonly id: string };

/** Who wrote a note, as a fact names its author. */
export type NoteBy = "sylo" | "you" | "import";

/**
 * A count a commit point hands over in place of a fact, read in the award's own step from what the store holds (`StickersHost.counts`), so
 * the op never waits for it: the notes kept now, after a note of `by` was kept and its telling couldn't count them. The subjects in use
 * (which opens every note) earn nothing now, so a commit point that still tells it is not heard. Plain data, so it can wait in storage for
 * keys like any fact.
 */
export type StickerCount = { readonly count: "notes"; readonly by: NoteBy } | { readonly count: "subjects" };

/** What a commit point hands the desk: the fact it saw, or the count to read for it. */
export type StickerSighting = StickerFact | StickerCount;

/** What is already true, for the sweep: counts and flags only, read from what is kept, never a word of it. */
export interface AlreadyTrue {
  /** The connections kept now. */
  readonly connections: number;
  /** The notes kept now. */
  readonly notes: number;
  /** Of those, the ones an import brought. */
  readonly imported: number;
  /** Mepedia's pages kept now. */
  readonly pages: number;
  /** The person set what their Sylo keeps. */
  readonly keeping: boolean;
  /** The routines kept, signed. */
  readonly routines: number;
  /** The computers linked as device hosts: Macs and Windows PCs. */
  readonly computers: number;
}

/** What a server has, which says which stickers it offers (a sticker's `source`). */
export interface StickerSources {
  /** The connectors' providers, by id. */
  readonly providers: readonly string[];
  /** The kinds of approved action a command carries out. */
  readonly actions: readonly StickerActionKind[];
  /** The wallet keeps payment cards. */
  readonly wallet: boolean;
  /** Your Sylo links device hosts. */
  readonly hosts: boolean;
  /** The person can choose how much their Sylo does on its own. */
  readonly autonomy: boolean;
  /** Your Sylo keeps the person a feed. */
  readonly feed: boolean;
}

/**
 * The most facts seen without keys that wait for them: past it the oldest go (said as a count), and the sweep's counts bring back what they
 * can. The same fact is held once, and the person's messages one a quarter hour, so it takes a long time without keys to reach it.
 */
export const MAX_HELD_SIGHTINGS = 64;

/**
 * What this server has: the providers of the connectors' table; the one kind of approved action a command carries out (`send`, through
 * `sylo mail send`), with no purchase or calendar command yet; no wallet; device hosts where the deployment offers a Mac's hands; and the
 * person's choice of how much their Sylo does on its own, which the protocol carries from 1.17.
 */
export function stickerSources(deployment: Deployment | undefined, signing: SigningEnv = {}): StickerSources {
  return { providers: [...PROVIDERS.keys()], actions: ["send"], wallet: false, hosts: offersHandsTo(deployment, signing), autonomy: true, feed: false };
}

/** Whether a server with `sources` has what `sticker` needs to be earned. */
export function hasSource(sticker: Sticker, sources: StickerSources): boolean {
  const { source } = sticker;
  if (source === "always") {
    return true;
  }
  if (source === "wallet" || source === "hosts" || source === "autonomy" || source === "feed") {
    return sources[source];
  }
  const [kind, value = ""] = source.split(":");
  if (kind === "provider") {
    return sources.providers.includes(value);
  }
  if (kind === "providers") {
    return sources.providers.length >= Number(value);
  }
  return kind === "action" && (sources.actions as readonly string[]).includes(value);
}

/**
 * Whether a run's end earns the sticker for a task done: it ended done, it is no run the host moves itself (an import earns its own), and it gave
 * no reason for ending that was no work of its own (an opened browser nobody used and that closed: nothing was done for the person).
 */
export function earnsTaskDone(report: Pick<RunReport, "ended" | "external" | "reason">): boolean {
  return report.ended === "done" && report.external !== true && report.reason === undefined;
}

/**
 * The catalog's ids a server with `sources` offers, in the catalog's order: every sticker whose source it has. The rest are dormant: not
 * offered, so no locked silhouette promises a feature that isn't there. An earned sticker is shown whatever this says.
 */
export function offeredStickers(sources: StickerSources): string[] {
  return STICKERS.filter((sticker) => hasSource(sticker, sources)).map((sticker) => sticker.id);
}

/**
 * The stickers `fact` earns. Only catalog ids: a claim only of a sticker on the claimable list. Whether an id is already earned is the
 * award's to check. A fact whose sticker was retired earns nothing.
 */
export function earnedBy(fact: StickerFact): readonly string[] {
  return (Object.hasOwn(FIXED_EARNS, fact.fact) ? FIXED_EARNS[fact.fact as keyof typeof FIXED_EARNS] : undefined) ?? factIds(fact) ?? [];
}

/** The stickers of a fact that holds something (an account, an import, an action, a routine's run, a count, a host, a claim); undefined for any other. */
function factIds(fact: StickerFact): readonly string[] | undefined {
  switch (fact.fact) {
    case "connected":
      return fact.live >= 1 ? ["hello-connected"] : [];
    case "imported":
      return fact.count >= 1 ? ["hello-imported"] : [];
    case "carried_out":
      return carriedOut(fact.kind, fact.namespace);
    case "routine_ran":
      // Only a routine that ran on its own was while the person was away: one they asked to run now earns nothing.
      return fact.now === true ? [] : ["day-while-away"];
    case "note_kept":
      return fact.live >= 1 ? ["mem-noted"] : [];
    case "host_linked":
      // Any computer's desktop app earns the sticker for linking a computer, a Windows PC's as a Mac's; the person's Chrome and the box's code host don't.
      return isComputerPlatform(fact.platform) ? ["link-mac"] : [];
    case "claimed":
      return isClaimable(fact.id) ? [fact.id] : [];
    default:
      return undefined;
  }
}

/**
 * Whether a task that ended done did its job, as its record shows: a browser task whose page never reached a site did not (a No to opening it, a
 * timed-out ask), whatever it said last, so it earns no sticker for a task done. Any other task did.
 */
export function didItsJob(run: { readonly browsed?: true; readonly sites?: readonly string[] }): boolean {
  return run.browsed !== true || (run.sites ?? []).length > 0;
}

/** The facts that always earn the same stickers, whatever they hold and whatever the book holds. */
const FIXED_EARNS = Object.freeze({
  routine_signed: ["day-routine"],
  run_done: ["day-done"],
  page_made: ["mem-page-one"],
  article_updated: ["mem-kept-current"],
  keeping_set: ["mem-house-rules"],
  feed_brief_set: ["hello-feed"],
} as const);

/** The stickers what is already true earns: those whose fact a count shows, never one that needs a moment. */
export function alreadyEarned(truth: AlreadyTrue): string[] {
  return [
    ...(truth.connections >= 1 ? ["hello-connected"] : []),
    ...(truth.imported >= 1 ? ["hello-imported"] : []),
    ...(truth.notes >= 1 ? ["mem-noted"] : []),
    ...(truth.pages >= 1 ? ["mem-page-one"] : []),
    ...(truth.keeping ? ["mem-house-rules"] : []),
    ...(truth.routines >= 1 ? ["day-routine"] : []),
    ...(truth.computers >= 1 ? ["link-mac"] : []),
  ];
}

/**
 * The book with `ids` earned at `at`, in `look`, each not earned already (never twice) and none retired, and with `sweptAt` when it is
 * given; undefined when nothing changes. Every sticker already earned stays as it was. Says which ids it added, in their order.
 */
export function awardIn(
  book: StickerBook,
  ids: readonly string[],
  how: {
    readonly at: number;
    readonly look: StickerLook | undefined;
    readonly quiet: boolean;
    readonly sweptAt?: number;
  },
): { readonly book: StickerBook; readonly awarded: readonly string[] } | undefined {
  const earned = new Map(book.earned);
  const awarded: string[] = [];
  for (const id of ids) {
    // a retired sticker is never awarded again, whoever asks: the one gate every award passes
    if (!earned.has(id) && earned.size < MAX_EARNED && isStickerId(id) && !isRetired(id)) {
      earned.set(id, earnedNow(how));
      awarded.push(id);
    }
  }
  const sweptAt = how.sweptAt !== undefined && how.sweptAt !== book.sweptAt ? how.sweptAt : undefined;
  if (awarded.length === 0 && sweptAt === undefined) {
    return undefined;
  }
  return { book: { ...book, earned, ...(sweptAt === undefined ? {} : { sweptAt }) }, awarded };
}

/** A sticker earned now: unseen, quiet when the sweep found it, in the look your Sylo has now. */
function earnedNow(how: { readonly at: number; readonly look: StickerLook | undefined; readonly quiet: boolean }): EarnedSticker {
  const { at, look, quiet } = how;
  return {
    at,
    seen: false,
    ...(quiet ? { quiet: true } : {}),
    ...(look === undefined ? {} : { species: look.species, ...(look.bot === undefined ? {} : { bot: look.bot }) }),
  };
}

function carriedOut(kind: StickerActionKind, namespace: string): string[] {
  if (kind === "send") {
    return namespace === "mail" ? ["day-sent"] : [];
  }
  if (kind === "purchase") {
    return ["day-bagged"];
  }
  return kind === "event" ? ["day-penciled"] : [];
}

export interface StickersHost {
  /** The person's book. */
  readonly stickers: StickerStore;
  readonly now: () => number;
  /** Whether the book can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The object's one order of changes: an award runs after the change that caused it, and nothing changes the book beside it. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Your Sylo's look now, which a sticker earned now is drawn in for good; undefined while it has none. */
  readonly look: () => StickerLook | undefined;
  /** What is already true, for the sweep. */
  readonly alreadyTrue: () => Promise<AlreadyTrue>;
  /**
   * The book changed and is kept: what the outbox holds goes to the backend, and the person's connections may be told. `awarded` names
   * the stickers this change added, in order (none when only the days or the sweep's mark moved).
   */
  readonly changed: (book: StickerBook, awarded: readonly string[]) => void;
  /** Something failed that the person can't see, for the error tracker: never an id. */
  readonly failed: (error: unknown) => void;
  /** Keeps the object awake for work queued after the frame that caused it. */
  readonly keepAlive?: (work: Promise<unknown>) => void;
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  /**
   * The object's durable word that an award may be owed: set as a fact is seen, before its award is written, and dropped once every award
   * queued since was written. A life that ends, or an award that misses (no keys, a failure, a book that can't be read), leaves it set,
   * and the next life's sweep then looks over what is already true again whatever catalog the book was swept for. Absent, nothing owed
   * outlives the object's memory.
   */
  readonly owing?: { readonly get: () => boolean; readonly set: (owed: boolean) => void };
  /**
   * The object's durable copy of what was seen while no keys were held, so an eviction before the person's keys come back loses none of it
   * (a routine that ran while they were away, the day of a message sent while sealed). In the clear, beside the "owed" word: fact kinds,
   * times and counts only, never a sticker id or a provider (`heldInTheClear`). `set` with none drops it. Absent, it is held in memory alone.
   */
  readonly held?: { readonly get: () => unknown; readonly set: (held: readonly object[]) => void };
  /** What the store counts now, for a count a commit point handed over. Absent, such a count earns nothing. */
  readonly counts?: { readonly notes: () => Promise<number>; readonly subjects: () => Promise<number> };
}

/** The desk that awards: told what each commit point saw, and once per catalog version what is already true. */
export class Stickers {
  readonly #host: StickersHost;
  readonly #log: Log;
  #pending: Promise<void> = Promise.resolve();
  /** A life before this one left an award owed: the sweep looks over what is already true again, once, whatever the book was swept for. */
  #sweepOwed: boolean;
  /** The durable word is set, as far as this life knows. */
  #marked: boolean;
  /** An award of this life missed: the word stays set for the next life's sweep. */
  #missed = false;
  /** Awards queued and not yet ended. */
  #running = 0;
  /**
   * What was seen while no keys were held, oldest first, in memory alone: awarded as it happened once keys come back (before the sweep), so a
   * routine that ran while the person was away is celebrated when they return. A life that ends first leaves the word that an award is owed.
   */
  #held: StickerSighting[];

  constructor(host: StickersHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sweepOwed = host.owing?.get() === true;
    this.#marked = this.#sweepOwed;
    this.#held = this.#keptHeld();
  }

  /**
   * A commit point saw a fact (`seen`), after its commit succeeded. The award is queued in the object's order, after whatever is running now, and
   * nothing is returned: the caller never waits for it (from inside the order it would wait on itself) and never learns that it failed.
   * The word that an award is owed is kept first, in the caller's step, so a life that ends before the award is written leaves it.
   */
  saw(seen: StickerSighting): void {
    // Most of what commit points see earns nothing now: no book is read, and no award is owed, for it.
    if (!canEarn(seen)) {
      return;
    }
    try {
      this.#owe();
      this.#queue(() => this.#award([seen], true));
    } catch (error) {
      // Never into the op that saw it: a storage that refused the word, say. Reported, and the op goes on.
      this.#failed(error);
    }
  }

  /**
   * Looks over what is already true, once for each catalog version, and awards it quietly (`quiet`, unseen): for one summary card, never a
   * celebration each. Queued as an award is; a book swept for this catalog is left as it is, and nothing is read for it. What was seen
   * while no keys were held goes first, as if just seen, so the sweep doesn't make quiet what the person is still to be shown.
   */
  sweep(): void {
    this.#queue(() => this.#awardHeld());
    this.#queue(() => this.#sweep());
  }

  /** Resolves once everything queued so far has ended, however it ended. */
  settled(): Promise<void> {
    return this.#pending;
  }

  #earned(fact: StickerFact): [readonly string[], Parameters<typeof awardIn>[2]] {
    return [earnedBy(fact), { at: this.#host.now(), look: keptLook(this.#host.look()), quiet: false }];
  }

  /**
   * Awards what `seen` earns, in one write: each count read (in this step), then folded into the book in the order seen. Without keys it is held for them, said once (`tell`) as a code; never an id. Keys that go as a
   * count is read or the book is written leave what is left held, too.
   */
  async #award(seen: readonly StickerSighting[], tell: boolean): Promise<boolean> {
    if (seen.length === 0) {
      return true;
    }
    if (!this.#host.ready()) {
      this.#hold(seen);
      if (tell) {
        this.#log("stickers.unawarded", { code: "no_keys", quiet: false });
      }
      return false;
    }
    const facts = await this.#readAll(seen);
    if (facts === undefined) {
      return false;
    }
    if (facts.length === 0) {
      return true;
    }
    let wrote: boolean;
    try {
      wrote = await this.#write((book) => this.#awardAll(facts, book), false);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      // The keys went between the check and the write: nothing was written.
      this.#log("stickers.unawarded", { code: "no_keys", quiet: false });
      wrote = false;
    }
    if (!wrote) {
      // No keys, or a book that can't be read now: all of it waits for the next keys.
      this.#hold(facts);
    }
    return wrote;
  }

  /**
   * Awards what was held, as if just seen. The durable copy is let go only once the book holds it: a life that ends first, or an award that
   * can't be written, leaves it held.
   */
  async #awardHeld(): Promise<boolean> {
    const taken = this.#held;
    if (taken.length === 0) {
      return true;
    }
    this.#held = [];
    let wrote = false;
    try {
      wrote = await this.#award(taken, false);
      return wrote;
    } catch (error) {
      // Held again, before anything held since.
      this.#held = [...taken, ...this.#held].slice(-MAX_HELD_SIGHTINGS);
      throw error;
    } finally {
      if (wrote) {
        this.#keepHeld();
      }
    }
  }

  /** The facts `seen` stands for, each count read now; undefined when the keys went as one was read, and what is left is held for them. */
  async #readAll(seen: readonly StickerSighting[]): Promise<StickerFact[] | undefined> {
    const facts: StickerFact[] = [];
    for (const [at, each] of seen.entries()) {
      try {
        const fact = await this.#read(each);
        if (fact !== undefined) {
          facts.push(fact);
        }
      } catch (error) {
        if (!(error instanceof SealedStoreLocked)) {
          throw error;
        }
        this.#hold([...facts, ...seen.slice(at)]);
        this.#log("stickers.unawarded", { code: "no_keys", quiet: false });
        return undefined;
      }
    }
    return facts;
  }

  /** The fact `seen` stands for: itself, or the count it names read now; undefined when nothing can count it. */
  async #read(seen: StickerSighting): Promise<StickerFact | undefined> {
    if ("fact" in seen) {
      return seen;
    }
    const counts = this.#host.counts;
    // The subjects in use earn nothing now, and opening every note to count them is not worth it.
    if (counts === undefined || seen.count !== "notes") {
      return undefined;
    }
    return { fact: "note_kept", by: seen.by, live: await counts.notes() };
  }

  /** The book with what each of `facts` earns, in order; undefined when none changes it. */
  #awardAll(facts: readonly StickerFact[], book: StickerBook): ReturnType<typeof awardIn> {
    let current = book;
    let changed = false;
    const awarded: string[] = [];
    for (const fact of facts) {
      const next = awardIn(current, ...this.#earned(fact));
      if (next !== undefined) {
        current = next.book;
        changed = true;
        awarded.push(...next.awarded);
      }
    }
    return changed ? { book: current, awarded } : undefined;
  }

  /**
   * Holds what was seen without keys, in memory and in the object's storage: what can earn nothing is let go, the same fact is held once
   * (the newest), and past `MAX_HELD_SIGHTINGS` the oldest go, said as a count.
   */
  #hold(seen: readonly StickerSighting[]): void {
    let held = this.#held;
    for (const each of seen) {
      if (!canEarn(each)) {
        continue;
      }
      const key = heldKey(each);
      held = [...held.filter((kept) => heldKey(kept) !== key), each];
    }
    const dropped = held.length - MAX_HELD_SIGHTINGS;
    if (dropped > 0) {
      held = held.slice(dropped);
      this.#log("stickers.dropped", { count: dropped });
    }
    this.#held = held;
    this.#keepHeld();
  }

  /** Writes the durable copy of what is held, in the clear; a storage that refuses it is reported, and memory still holds it. */
  #keepHeld(): void {
    try {
      this.#host.held?.set(this.#held.flatMap((each) => heldInTheClear(each) ?? []));
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /** What a life before this one held and kept: only what reads as a fact it knows, the newest `MAX_HELD_SIGHTINGS`. */
  #keptHeld(): StickerSighting[] {
    try {
      const kept = this.#host.held?.get();
      if (!Array.isArray(kept)) {
        return [];
      }
      const read = kept.flatMap((each: unknown) => heldFrom(each) ?? []).slice(-MAX_HELD_SIGHTINGS);
      // What an older life kept that this one can't read (a retired sticker's facts) is let go from storage, never kept for good.
      if (read.length < kept.length) {
        this.#host.held?.set(read.flatMap((each) => heldInTheClear(each) ?? []));
      }
      return read;
    } catch (error) {
      this.#host.failed(error);
      return [];
    }
  }

  /**
   * Says whether it wrote what it found, or found the book swept: false when it couldn't look (no keys, a book that can't be read), so
   * an award a life before this one owed stays owed.
   */
  async #sweep(): Promise<boolean> {
    if (!this.#host.ready()) {
      return false;
    }
    const read = await this.#host.stickers.get();
    if (read.state === "unavailable") {
      this.#log("stickers.unawarded", { code: "unavailable", quiet: true });
      return false;
    }
    // An award owed from a life before is looked for again, however recently the book was swept.
    const owed = this.#sweepOwed;
    const swept = (book: StickerBook) => !owed && (book.sweptAt ?? 0) >= STICKERS_CATALOG_VERSION;
    if (read.state === "set" && swept(read.book)) {
      return true;
    }
    const ids = alreadyEarned(await this.#host.alreadyTrue());
    const how = { at: this.#host.now(), look: keptLook(this.#host.look()), quiet: true, sweptAt: STICKERS_CATALOG_VERSION };
    // Read again in the step that writes: a book swept meanwhile is left as it is. No book is made for nothing: a person who has done
    // nothing yet gets no record, and is looked over again at the next wake, when there is still next to nothing to count.
    const wrote = await this.#write((book) => {
      const made = swept(book) ? undefined : awardIn(book, ids, how);
      return book.version === 0 && made?.awarded.length === 0 ? undefined : made;
    }, true);
    if (wrote) {
      this.#sweepOwed = false;
    }
    return wrote;
  }

  /**
   * Writes what `make` makes of the book, once, and tells the host what changed. Never throws: a failure is reported and logged as a code.
   * Says whether the book now holds what was made (false when nothing could be written: no keys, a book that can't be read).
   */
  async #write(make: (book: StickerBook) => ReturnType<typeof awardIn>, quiet: boolean): Promise<boolean> {
    if (!this.#host.ready()) {
      this.#log("stickers.unawarded", { code: "no_keys", quiet });
      return false;
    }
    let awarded: readonly string[] = [];
    const update = await this.#host.stickers.update((book) => {
      const made = make(book);
      awarded = made?.awarded ?? [];
      return made?.book;
    });
    if (update.outcome === "unavailable") {
      // A book that can't be read is never written over: nothing is awarded until it can be read again.
      this.#log("stickers.unawarded", { code: "unavailable", quiet });
      return false;
    }
    if (!update.changed) {
      return true;
    }
    if (awarded.length > 0) {
      this.#log("stickers.awarded", { count: awarded.length, quiet });
    }
    try {
      this.#host.changed(update.book, awarded);
    } catch (error) {
      this.#host.failed(error);
    }
    return true;
  }

  /**
   * Queues `task` in the object's order. Whatever it throws is reported and ends there: an award never fails anything else. Once every
   * task queued has ended, none missed in this life and no sweep is still owed, the word that an award is owed is dropped.
   */
  #queue(task: () => Promise<boolean>): void {
    let work: Promise<void>;
    this.#running += 1;
    // `keepAlive` below may throw too: whatever the host does, this never throws into the op that saw a fact.
    const ended = (wrote: boolean) => {
      this.#running -= 1;
      this.#missed ||= !wrote;
      if (this.#running === 0 && !this.#missed && !this.#sweepOwed) {
        this.#settle();
      }
    };
    try {
      work = this.#host.serialize(task).then(ended, (error: unknown) => {
        ended(false);
        this.#failed(error);
      });
    } catch (error) {
      ended(false);
      this.#failed(error);
      return;
    }
    this.#pending = this.#pending.then(() => work);
    try {
      this.#host.keepAlive?.(work);
    } catch (error) {
      this.#failed(error);
    }
  }

  /** Keeps the durable word that an award is owed, once a life. */
  #owe(): void {
    if (!this.#marked) {
      this.#marked = true;
      this.#host.owing?.set(true);
    }
  }

  /** Drops the durable word: nothing is owed. */
  #settle(): void {
    if (this.#marked) {
      this.#marked = false;
      this.#host.owing?.set(false);
    }
  }

  #failed(error: unknown): void {
    if (error instanceof SealedStoreLocked) {
      // The keys went between the check and the write: nothing was written, and nothing is wrong.
      this.#log("stickers.unawarded", { code: "no_keys" });
      return;
    }
    this.#log("stickers.unawarded", { code: "failed" });
    this.#host.failed(error);
  }
}

/** Facts with nothing but their kind, as they are kept in the clear. */
const BARE_FACTS: readonly string[] = Object.freeze(["routine_signed", "page_made", "article_updated", "keeping_set", "run_done"]);
const NOTE_AUTHORS: readonly NoteBy[] = Object.freeze(["sylo", "you", "import"] as const);

/** Whether `seen` could earn anything: a count of notes may, a fact only when it names a sticker still awarded. */
function canEarn(seen: StickerSighting): boolean {
  return "fact" in seen ? awardable(earnedBy(seen)) : seen.count === "notes";
}

/** Whether any of `ids` is a sticker still awarded (a claim of one that isn't, or a retired one's fact, earns nothing). */
function awardable(ids: readonly string[]): boolean {
  return ids.some((id) => !isRetired(id));
}

/** What makes two held sightings the same: the same fact with the same members. */
function heldKey(seen: StickerSighting): string {
  return JSON.stringify(seen);
}

/**
 * `seen` as it may be kept in the clear: its kind, times, counts and the plain words of what was done (a command's namespace and action,
 * an action's kind, a host's platform), which this object already keeps in the clear. Never a sticker id (no claim is kept) and never a
 * provider, which only a sealed connection names: an account connected is kept as one more account.
 */
function heldInTheClear(seen: StickerSighting): object | undefined {
  if (!("fact" in seen)) {
    return seen;
  }
  switch (seen.fact) {
    case "claimed":
      return undefined;
    case "connected":
      return { fact: "connected", live: seen.live };
    default:
      return seen;
  }
}

/** One member of something kept in the clear, read as what a held fact may hold. */
interface KeptMembers {
  /** A count or a time: a safe whole number, never below zero. */
  readonly number: (key: string) => number | undefined;
  /** A short plain word: a namespace, an action, a platform. */
  readonly word: (key: string) => string | undefined;
  /** A note's author. */
  readonly by: NoteBy | undefined;
  readonly value: Readonly<Record<string, unknown>>;
}

/** How each fact with members of its own is read back from the clear: undefined when a member isn't what it must be. */
const HELD_READERS: Readonly<Record<string, (kept: KeptMembers) => StickerFact | undefined>> = Object.freeze({
  connected: ({ number }) => ifAll({ live: number("live") }, ({ live }) => ({ fact: "connected", provider: "", live })),
  imported: ({ number }) => ifAll({ count: number("count") }, ({ count }) => ({ fact: "imported", count })),
  carried_out: ({ word, value }) =>
    ifAll({ kind: stickerActionKinds.find((each) => each === value.kind), namespace: word("namespace") }, ({ kind, namespace }) => ({
      fact: "carried_out",
      kind,
      namespace,
    })),
  note_kept: ({ number, by }) => ifAll({ by, live: number("live") }, (members) => ({ fact: "note_kept", ...members })),
  // `now` is optional: a fact kept without it is read as one that ran on its own.
  routine_ran: ({ value }) => ({ fact: "routine_ran", ...(value.now === true ? { now: true } : {}) }),
  host_linked: ({ word }) => ifAll({ platform: word("platform") }, ({ platform }) => ({ fact: "host_linked", platform })),
});

/** `make` of `members` when every one of them is there; undefined otherwise. */
function ifAll<T extends Record<string, unknown>>(
  members: T,
  make: (all: { readonly [K in keyof T]: Exclude<T[K], undefined> }) => StickerFact,
): StickerFact | undefined {
  return Object.values(members).some((member) => member === undefined) ? undefined : make(members as { [K in keyof T]: Exclude<T[K], undefined> });
}

/** A sighting a life before this one kept in the clear (`heldInTheClear`), or undefined when it reads as none it knows. */
function heldFrom(kept: unknown): StickerSighting | undefined {
  if (typeof kept !== "object" || kept === null) {
    return undefined;
  }
  const value = kept as Readonly<Record<string, unknown>>;
  const by = NOTE_AUTHORS.find((author) => author === value.by);
  const { fact } = value;
  if (fact === undefined) {
    return heldCountFrom(value.count, by);
  }
  if (typeof fact !== "string") {
    return undefined;
  }
  if (BARE_FACTS.includes(fact)) {
    return { fact } as StickerFact;
  }
  const number = (key: string): number | undefined => {
    const n = value[key];
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  };
  const word = (key: string): string | undefined => {
    const w = value[key];
    return typeof w === "string" && w.length <= 64 ? w : undefined;
  };
  return Object.hasOwn(HELD_READERS, fact) ? HELD_READERS[fact]?.({ number, word, by, value }) : undefined;
}

/** A count to read, kept in the clear: of the notes (by whom the note was). The subjects in use earn nothing now, so none is kept. */
function heldCountFrom(count: unknown, by: NoteBy | undefined): StickerCount | undefined {
  return count === "notes" && by !== undefined ? { count, by } : undefined;
}
