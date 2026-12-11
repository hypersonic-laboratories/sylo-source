// Why a provider's prompt cache missed, without saying what was in the request. A cache reads a request from its first byte and stops at the first byte that
// differs from one it holds, so each call is compared with the one before it in the same series (a conversation's turns, one task's steps): the report
// names the first part that changed (the tools, a paragraph of the system prompt, a message by its place and role) and how much of the request came before
// it. A hit well below that share is the provider's doing (another endpoint, a cache that expired); a hit at that share is ours. Content-free in what it
// reports: counts, shares and kinds. What it keeps between calls is a kind, a length and a hash for each part, never the request or a picture in it.
import type { ChatRequestBody } from "./request.ts";

/** One part of a request as a cache reads it: what it is, how long, and a hash of what it says. */
export interface CachePart {
  readonly kind: string;
  readonly length: number;
  readonly hash: number;
}

/** Why a call's messages are rebuilt on purpose, as its caller declares it: a run's older steps became a summary or older results were cut, or the turn's history no longer replays what it did. */
export type Rebase = "summary" | "cut" | "history";

/** One request cut into the parts a cache reads in order: the tools, then the system prompt by paragraph, then each message. */
export interface CacheShape {
  readonly parts: readonly CachePart[];
}

/** What a call's cache did, as the call's log line carries it. */
export interface CacheReport {
  /** The share of the prompt the provider read from its cache, in whole percent. */
  readonly hit: number;
  /** The share of the request that came before its first changed part, in whole percent: parts are compared whole, so this is a floor on what a cache could have read. Absent for a series' first call. */
  readonly stable?: number;
  /**
   * The first part that differs from the series' previous request: `none`, `first` (no earlier call), `tools`, `system:<paragraph>`, `message:<place>:<role>` or
   * `shorter`; or, when the caller declared that the request is rebuilt on purpose and the change is in the messages, `rebase:summary`, `rebase:cut` or `rebase:history`.
   */
  readonly changed: string;
  /** Whether the endpoint that served the previous call of the series served this one too. Absent for the first. */
  readonly sameEndpoint?: boolean;
  /** Seconds since the series' previous call was sent; absent for the first. A hit near zero after a gap of minutes is the provider's cache expiring, not a fault. */
  readonly gapSeconds?: number;
  /** Where the call's first endpoint came from: `own` (the series' last served call), `seed` (the person's tasks' last served call, for a task with none yet) or `none`. Set by the caller of the model, not by the watch. */
  readonly pinned?: "own" | "seed" | "none";
}

/**
 * A call whose prompt is under this many tokens is never judged: under every implicit cache's minimum a good endpoint reads nothing, so a miss says nothing
 * of it, and the table is shared by all the person's work, where small one-shot calls would otherwise mark good endpoints.
 */
export const JUDGE_MIN_PROMPT = 2048;
/** The most endpoints whose strikes and marks are kept at once. */
export const HEALTH_ENDPOINTS_KEPT = 16;
// A provider's slug as OpenRouter names it (the same rule as `request.ts`); a stored name that is not one is dropped when read.
const ENDPOINT_SLUG = /^[a-z0-9-]{1,64}$/u;
const POOR_WINDOW = 4;
const POOR_STRIKES = 2;
const POOR_HIT = 30;
const STABLE_FLOOR = 70;
/**
 * How long after the series' previous call a miss still counts against an endpoint. A provider's implicit cache lasts minutes (about 5 on most), and a
 * person's pace has gaps longer than that, so a call after a longer one reads nothing of its prompt on a perfectly good endpoint: it says nothing of it.
 */
export const JUDGE_WITHIN_MS = 90_000;
/** How long an endpoint stays marked poor, and how long a strike counts: a provider's cache is mended or broken for a while, not for the life of the object. */
export const POOR_FOR_MS = 30 * 60_000;

/** A fast, stable, non-cryptographic hash of a string (FNV-1a over its UTF-16 units). Equality check only: never a name or a key. */
export function textHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
  }
  return hash >>> 0;
}

/** A string over this long is taken to be a picture or a file's bytes, which a hash of the whole of is not worth reading it for. */
const BIG_STRING = 4096;
const SAMPLE = 512;

/** What a long string stands for in the shape: its length and its start, middle and end, so a different picture of the same size still reads as different. */
function sampleOf(value: string): string {
  const middle = Math.floor(value.length / 2);
  return `${value.length}:${value.slice(0, SAMPLE)}:${value.slice(middle, middle + SAMPLE)}:${value.slice(-SAMPLE)}`;
}

function partOf(kind: string, text: string): CachePart {
  return { kind, length: text.length, hash: textHash(text) };
}

/** A message as text, with every long data string (a picture's bytes) cut to its sample, so no copy of one is made to keep or hash. */
function messageText(message: unknown): { readonly length: number; readonly text: string } {
  let extra = 0;
  const text = JSON.stringify(message, (_key, value: unknown) => {
    if (typeof value === "string" && value.length > BIG_STRING) {
      extra += value.length - SAMPLE * 3 - 16;
      return sampleOf(value);
    }
    return value;
  });
  return { length: (text?.length ?? 0) + extra, text: text ?? "" };
}

/** The request as a cache reads it, in order. Separate paragraphs of the system prompt, so a change inside it is placed. */
export function shapeOf(body: ChatRequestBody): CacheShape {
  const parts: CachePart[] = [];
  if (body.tools !== undefined && body.tools.length > 0) {
    parts.push(partOf("tools", JSON.stringify(body.tools)));
  }
  for (const [place, message] of body.messages.entries()) {
    if (message.role === "system") {
      const paragraphs = (typeof message.content === "string" ? message.content : "").split("\n\n");
      for (const [at, paragraph] of paragraphs.entries()) {
        parts.push(partOf(`system:${at}`, paragraph));
      }
    } else {
      const { length, text } = messageText(message);
      parts.push({ kind: `message:${place}:${message.role}`, length, hash: textHash(text) });
    }
  }
  return { parts };
}

/** Where `next` first differs from `before`: the part's kind, and how many characters of the request came before that part. */
export function firstChange(before: CacheShape, next: CacheShape): { readonly changed: string; readonly chars: number; readonly total: number } {
  const total = next.parts.reduce((sum, part) => sum + part.length, 0);
  let chars = 0;
  for (const [at, part] of next.parts.entries()) {
    const was = before.parts[at];
    if (was === undefined) {
      return { changed: "none", chars, total };
    }
    if (was.kind !== part.kind || was.length !== part.length || was.hash !== part.hash) {
      return { changed: part.kind, chars, total };
    }
    chars += part.length;
  }
  // `next` is a prefix of `before`: nothing it holds changed, but it is shorter.
  return { changed: before.parts.length > next.parts.length ? "shorter" : "none", chars, total };
}

/**
 * Whether a first change is one a declared rebase accounts for: a message, or the request ending before the last one did. The tools and the system prompt are
 * never rebuilt by a rebase, so a change there is reported as what it is, whatever the caller declared.
 */
function declaredBy(changed: string): boolean {
  return changed.startsWith("message:") || changed === "shorter";
}

interface Last {
  readonly shape: CacheShape;
  readonly upstream: string | undefined;
  /** When the call was sent. */
  readonly at: number;
}

interface Strike {
  readonly at: number;
  readonly missed: boolean;
}

/** Where a watch keeps what it knows between the object's restarts: one value, written whole. Absent, the watch lives in memory only. */
export interface WatchStore {
  read(): unknown;
  write(value: unknown): void;
}

function isPart(value: unknown): value is CachePart {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof Reflect.get(value, "kind") === "string" &&
    typeof Reflect.get(value, "length") === "number" &&
    typeof Reflect.get(value, "hash") === "number"
  );
}

function isStrike(value: unknown): value is Strike {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "at") === "number" && typeof Reflect.get(value, "missed") === "boolean";
}

function lastOf(value: unknown): Last | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const parts: unknown = Reflect.get(value, "parts");
  const at: unknown = Reflect.get(value, "at");
  const upstream: unknown = Reflect.get(value, "upstream");
  return Array.isArray(parts) && parts.every(isPart) && typeof at === "number" && (upstream === undefined || typeof upstream === "string")
    ? { shape: { parts }, upstream, at }
    : undefined;
}

function strikesOf(value: unknown): [string, Strike[]][] {
  const entries: [string, Strike[]][] = [];
  for (const entry of Array.isArray(value) ? (value as unknown[]) : []) {
    if (Array.isArray(entry) && typeof entry[0] === "string" && ENDPOINT_SLUG.test(entry[0]) && Array.isArray(entry[1]) && entry[1].every(isStrike)) {
      entries.push([entry[0], entry[1].slice(-POOR_WINDOW)]);
    }
  }
  return entries;
}

function untilsOf(value: unknown): [string, number][] {
  const entries: [string, number][] = [];
  for (const entry of Array.isArray(value) ? (value as unknown[]) : []) {
    if (Array.isArray(entry) && typeof entry[0] === "string" && ENDPOINT_SLUG.test(entry[0]) && typeof entry[1] === "number") {
      entries.push([entry[0], entry[1]]);
    }
  }
  return entries;
}

/**
 * What the person's calls have shown of each endpoint's cache: for each (by provider slug), whether each of its latest calls with a stable request, made
 * while its cache was warm, read almost none of it, and the endpoints marked poor, and until when. One per object, shared by the watch of the conversation
 * and of every task, so what one series learned of an endpoint steers the rest of that person's work. Slugs, times and booleans only; at most
 * `HEALTH_ENDPOINTS_KEPT` endpoints.
 */
export class CacheHealth {
  readonly #missed = new Map<string, Strike[]>();
  readonly #poor = new Map<string, number>();
  readonly #store: WatchStore | undefined;
  readonly #minPrompt: number;
  #loaded: boolean;

  /** `minPrompt`: a call whose prompt is under this many tokens is not judged (`JUDGE_MIN_PROMPT`). */
  constructor(store?: WatchStore, minPrompt: number = JUDGE_MIN_PROMPT) {
    this.#store = store;
    this.#minPrompt = minPrompt;
    this.#loaded = store === undefined;
  }

  /** Reads what the store holds, once. A value it cannot read is none. */
  #load(): void {
    if (this.#loaded) {
      return;
    }
    this.#loaded = true;
    const held: unknown = this.#store?.read();
    if (typeof held !== "object" || held === null) {
      return;
    }
    for (const [slug, strikes] of strikesOf(Reflect.get(held, "missed")).slice(-HEALTH_ENDPOINTS_KEPT)) {
      this.#missed.set(slug, strikes);
    }
    for (const [slug, until] of untilsOf(Reflect.get(held, "poor")).slice(-HEALTH_ENDPOINTS_KEPT)) {
      this.#poor.set(slug, until);
    }
  }

  #save(): void {
    this.#store?.write({ missed: [...this.#missed], poor: [...this.#poor] });
  }

  /**
   * The endpoints whose cache did not hold a stable prompt: at least `POOR_STRIKES` of their last `POOR_WINDOW` judged calls read under `POOR_HIT` percent of a
   * request that was at least `STABLE_FLOOR` percent what the call before it sent, that call being under `JUDGE_WITHIN_MS` old. A provider whose cache does not
   * work is no place to stay for a cache's sake: requests leave it out (`ignore`), and OpenRouter takes them to another. The mark lasts `POOR_FOR_MS`.
   * The latest marked last.
   */
  poorEndpoints(now: number): readonly string[] {
    this.#load();
    for (const [slug, until] of this.#poor) {
      if (until <= now) {
        this.#poor.delete(slug);
      }
    }
    return [...this.#poor.keys()];
  }

  /** Counts one call against, or for, the endpoint that served it. `prompt` is every token the call read. */
  judge(slug: string | undefined, report: CacheReport, prompt: number, now: number): void {
    // Only a call made while the previous one's cache was warm says anything of the endpoint's: after a pause longer than a cache lasts, a miss is expected.
    if (slug === undefined || !ENDPOINT_SLUG.test(slug) || prompt < this.#minPrompt || report.sameEndpoint !== true) {
      return;
    }
    if (report.stable === undefined || report.stable < STABLE_FLOOR || report.gapSeconds === undefined || report.gapSeconds * 1000 > JUDGE_WITHIN_MS) {
      return;
    }
    this.#load();
    const recent = [...(this.#missed.get(slug) ?? []).filter((strike) => now - strike.at < POOR_FOR_MS), { at: now, missed: report.hit < POOR_HIT }].slice(
      -POOR_WINDOW,
    );
    // Set again last, so the oldest-judged endpoint is the first let go.
    this.#missed.delete(slug);
    this.#missed.set(slug, recent);
    if (recent.filter((strike) => strike.missed).length >= POOR_STRIKES) {
      this.#poor.delete(slug);
      this.#poor.set(slug, now + POOR_FOR_MS);
    }
    for (const kept of [this.#missed, this.#poor]) {
      while (kept.size > HEALTH_ENDPOINTS_KEPT) {
        const [oldest] = kept.keys();
        if (oldest === undefined) {
          break;
        }
        kept.delete(oldest);
      }
    }
    this.#save();
  }
}

/**
 * What the calls of one series (a conversation's turns, one task's steps) sent last, to compare the next with. Held by whoever holds the series' pin.
 * What the series learns of an endpoint's cache goes to `health`. A watch built without one keeps its own, which judges every call: the head pins of one-shot
 * calls (`HeadPins`) hold one health for one instruction each, where a prompt under a cache's minimum is that instruction's own and an endpoint that never
 * caches it is still one to move off.
 */
export class CacheWatch {
  #last: Last | undefined;
  readonly #store: WatchStore | undefined;
  readonly #health: CacheHealth;
  #loaded: boolean;

  constructor(store?: WatchStore, health: CacheHealth = new CacheHealth(undefined, 0)) {
    this.#store = store;
    this.#health = health;
    this.#loaded = store === undefined;
  }

  /** Reads what the store holds, once: an object that restarted between two turns still knows the request of the turn before. A value it cannot read is none. */
  #load(): void {
    if (this.#loaded) {
      return;
    }
    this.#loaded = true;
    const held: unknown = this.#store?.read();
    if (typeof held !== "object" || held === null) {
      return;
    }
    this.#last = lastOf(Reflect.get(held, "last"));
  }

  #save(): void {
    const last = this.#last;
    this.#store?.write({ last: last === undefined ? undefined : { parts: last.shape.parts, upstream: last.upstream, at: last.at } });
  }

  /** The endpoints this person's calls have shown to read none of a stable prompt (`CacheHealth.poorEndpoints`). */
  poorEndpoints(now: number): readonly string[] {
    return this.#health.poorEndpoints(now);
  }

  /**
   * Notes the call's request and returns what its cache did. `prompt` is every token the call read (new, cached and written); `cached` those from the cache.
   * `at` is when the call was sent, in ms. `rebase`: the caller rebuilt the messages on purpose, so a change in them is reported as that and not as churn.
   */
  note(
    body: ChatRequestBody,
    usage: { readonly prompt: number; readonly cached: number },
    upstream: string | undefined,
    at: number,
    slug?: string,
    rebase?: Rebase,
  ): CacheReport {
    this.#load();
    const shape = shapeOf(body);
    const before = this.#last;
    this.#last = { shape, upstream, at };
    const hit = usage.prompt <= 0 ? 0 : Math.round((100 * usage.cached) / usage.prompt);
    if (before === undefined) {
      this.#save();
      return { hit, changed: "first" };
    }
    const { changed, chars, total } = firstChange(before.shape, shape);
    const report: CacheReport = {
      hit,
      changed: rebase !== undefined && declaredBy(changed) ? `rebase:${rebase}` : changed,
      stable: total <= 0 ? 0 : Math.round((100 * chars) / total),
      gapSeconds: Math.max(0, Math.round((at - before.at) / 1000)),
      ...(before.upstream === undefined || upstream === undefined ? {} : { sameEndpoint: before.upstream === upstream }),
    };
    this.#health.judge(slug, report, usage.prompt, at);
    this.#save();
    return report;
  }
}
