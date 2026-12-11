// Search by meaning as well as by words, over the person's notes and every message they and their Sylo have written. This module is the pure half:
// what is worth embedding, how a vector and a message's words are packed into one small payload, and how a scan of payloads becomes a ranked list.
// Where the payloads live (sealed rows in the object's storage), how vectors are made (the embedding model) and what a hit may show are the edge's.
//
// - A payload is one text's vector, 384 numbers of 8 bits (the unit vector scaled to 127), and the hashes of its words' stems. Both leave the object
//   only as part of a sealed row; nothing here is stored in the clear, and a scan holds a row's payload only while it ranks it.
// - A search is a scan: every payload is read once, the query's vector is compared to each (integer dot product), the stems of the query's words are
//   looked for in each, and the two lists are shown alternately, each with a share of the first results the other cannot take. A hit needs a cosine above `COSINE_FLOOR` or a rare enough word in common
//   (all of the query's words, a name, or two words that together weigh `WORD_FLOOR`), so a question nothing speaks to finds nothing. Every query is
//   embedded, a one-word query too (`queryPartOf`): only what is stored is held to a minimum of letters.
import { foldForSearch, STOPWORDS, UNSPACED, wordsOf } from "@sylo/cli/note-search";

/** The length of every vector: the embedding model is asked for this many numbers (a truncation it supports), so a row is 384 bytes of vector. */
export const INDEX_DIM = 384;
/** The most code points of a text that are embedded in one part; a longer message is cut into parts. */
export const PART_POINTS = 1500;
/** The most parts of one message that are embedded; the rest of a longer message is not searchable by meaning. */
export const MAX_PARTS = 3;
/** The fewest letters and digits a text needs to be worth a vector: "ok" and "thanks!" say nothing to find. */
export const MIN_ALNUM = 8;
/** The most word hashes kept for one text. */
export const MAX_TERMS = 64;
/** The cosine a match by meaning must reach to count, found by the recall set (docs/architecture/memory-search.md). */
export const COSINE_FLOOR = 0.3;
/**
 * The sum of word weights a match by words alone must reach: one rare word, or two or three that are not common. A row that holds all of the query's
 * words needs no more than the query itself weighs (`WORD_FLOOR` capped at it), so a query of a few common words can still find the row that has them.
 */
export const WORD_FLOOR = 2.5;
/** The least a row holding all of the query's words may weigh: a word that half the store holds (or more) says nothing alone, so "the" of a store finds no row. */
export const WORD_MIN = 0.7;
/** The fewest messages a word's rarity is measured against. */
const MIN_CROWD = 200;
/** The most candidates each list keeps before they are merged. */
export const POOL = 60;
/** The constant of reciprocal rank fusion: how fast the weight of a list's rank falls. */
export const RRF_K = 60;
/**
 * What a rank in the list of the matches by how lately they were said counts beside the same rank in the list of matches by meaning: a quarter, so
 * recency settles a close call and cannot lift a match nothing else points at. The list holds only matches the other lists already found, and only
 * those that stand near another of them in meaning (`RECENCY_NEAR`): it puts the newer version of a fact before the older, and leaves unrelated
 * matches in the order the other lists gave them. See `withRecency`.
 */
export const RECENCY_SHARE = 0.25;
/** The recency list looks only at the best this many of the matches already found: a recent message that ranks tenth for the question is not a close call. */
export const RECENCY_POOL = 10;
/**
 * The cosine at which two matches are taken for two versions of one thing. Two texts that say a fact again with another value stand at 0.78 to 0.96 on the
 * recall set (docs/architecture/memory-search.md) and a fact and the nearest other message at 0.6 or less (median 0.41); 0.7 sits between.
 */
export const RECENCY_NEAR = 0.7;

const SUFFIXES = ["ing", "ed", "es", "s"] as const;
const URL_RE = /https?:\/\/\S+/giu;
const ALNUM = /[\p{L}\p{N}]/gu;

/** A word with an ending off ("renews", "renewing" and "renewed" are "renew"), when at least four letters are left. */
export function stem(word: string): string {
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) {
      return word.slice(0, -suffix.length);
    }
  }
  return word;
}

/**
 * The parts of a text that are embedded, in order: its words with links, control marks and runs of space taken out, cut into parts of at most
 * `PART_POINTS` points at a space where there is one. None when it holds fewer than `MIN_ALNUM` letters and digits.
 */
export function partsOf(text: string): string[] {
  const flat = flatten(text);
  if ((flat.match(ALNUM)?.length ?? 0) < MIN_ALNUM) {
    return [];
  }
  return cutParts(flat);
}

/**
 * The text a search query is embedded as: what `partsOf` would make of it, but for any query that holds a letter or a digit, however short ("hotel",
 * "Lisbon", "gym"). A query is what the person or the model asked for, so it is never judged too little to look for; `MIN_ALNUM` guards only what is stored.
 */
export function queryPartOf(query: string): string | undefined {
  const flat = flatten(query);
  return (flat.match(ALNUM)?.length ?? 0) === 0 ? undefined : cutParts(flat)[0];
}

function flatten(text: string): string {
  return text
    .replace(URL_RE, " ")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

function cutParts(flat: string): string[] {
  const chars = Array.from(flat);
  const parts: string[] = [];
  for (let at = 0; at < chars.length && parts.length < MAX_PARTS; ) {
    let end = Math.min(chars.length, at + PART_POINTS);
    if (end < chars.length) {
      const space = chars.lastIndexOf(" ", end);
      end = space > at + PART_POINTS / 2 ? space : end;
    }
    parts.push(chars.slice(at, end).join("").trim());
    at = end;
  }
  return parts.filter((part) => part !== "");
}

/** FNV-1a over a word's UTF-16 units: a stable 32-bit number. Not a secret, so it is only ever kept inside a sealed row. */
function hash(word: string): number {
  let value = 0x811c9dc5;
  for (let at = 0; at < word.length; at++) {
    value = Math.imul(value ^ word.charCodeAt(at), 0x01000193) >>> 0;
  }
  return value;
}

/** The terms of a text: the hashes of its folded words' stems, each once, without little words and numbers alone; a spaceless script by pairs of letters. */
export function termsOf(text: string): number[] {
  const seen = new Set<number>();
  for (const word of wordsOf(foldForSearch(text))) {
    if (STOPWORDS.has(word) || !/\p{L}/u.test(word)) {
      continue;
    }
    if (UNSPACED.test(word)) {
      const chars = Array.from(word);
      for (let at = 1; at < chars.length; at++) {
        seen.add(hash(`${chars[at - 1]}${chars[at]}`));
      }
      continue;
    }
    if (word.length >= 3) {
      seen.add(hash(stem(word)));
    }
    if (seen.size >= MAX_TERMS) {
      break;
    }
  }
  return [...seen].slice(0, MAX_TERMS);
}

/** A unit vector as bytes: each number scaled by 127. A vector that is all zero, or not `INDEX_DIM` long, is refused with undefined. */
export function quantize(vector: ArrayLike<number>): Int8Array | undefined {
  if (vector.length !== INDEX_DIM) {
    return undefined;
  }
  let norm = 0;
  for (let at = 0; at < INDEX_DIM; at++) {
    const value = vector[at] ?? 0;
    if (!Number.isFinite(value)) {
      return undefined;
    }
    norm += value * value;
  }
  if (norm === 0) {
    return undefined;
  }
  const scale = 127 / Math.sqrt(norm);
  const bytes = new Int8Array(INDEX_DIM);
  for (let at = 0; at < INDEX_DIM; at++) {
    bytes[at] = Math.max(-127, Math.min(127, Math.round((vector[at] ?? 0) * scale)));
  }
  return bytes;
}

/** The cosine of two quantized unit vectors, to within the rounding of 8 bits. */
export function cosine(a: Int8Array, b: Int8Array): number {
  let sum = 0;
  for (let at = 0; at < INDEX_DIM; at++) {
    sum += (a[at] ?? 0) * (b[at] ?? 0);
  }
  return sum / (127 * 127);
}

const FORMAT = 1;

/** What a row holds of one text: its vector and its terms. */
export interface Payload {
  readonly vector: Int8Array;
  /** The term hashes, unsigned 32 bit: a typed array when read from a row, so thousands held in memory stay small. */
  readonly terms: Uint32Array | readonly number[];
}

/** A payload as bytes: the format, the number of terms, the terms (4 bytes each), the vector. */
export function encodePayload(payload: Payload): Uint8Array {
  const terms = payload.terms.slice(0, MAX_TERMS);
  const out = new Uint8Array(2 + terms.length * 4 + INDEX_DIM);
  const view = new DataView(out.buffer);
  out[0] = FORMAT;
  out[1] = terms.length;
  for (const [at, term] of terms.entries()) {
    view.setUint32(2 + at * 4, term >>> 0);
  }
  out.set(new Uint8Array(payload.vector.buffer, payload.vector.byteOffset, INDEX_DIM), 2 + terms.length * 4);
  return out;
}

/** The payload bytes hold, or undefined for anything that is not one. */
export function decodePayload(bytes: Uint8Array): Payload | undefined {
  const count = bytes[1] ?? 0;
  if (bytes[0] !== FORMAT || count > MAX_TERMS || bytes.length !== 2 + count * 4 + INDEX_DIM) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const terms = new Uint32Array(count);
  for (let at = 0; at < count; at++) {
    terms[at] = view.getUint32(2 + at * 4);
  }
  const vector = new Int8Array(INDEX_DIM);
  vector.set(new Int8Array(bytes.buffer, bytes.byteOffset + 2 + count * 4, INDEX_DIM));
  return { vector, terms };
}

/** One ranked result: the key the caller gave the payload, the fused score, and what each list said. */
export interface Ranked<K> {
  readonly key: K;
  readonly score: number;
  /** The cosine to the query; undefined when the payload was not among the closest. */
  readonly cosine?: number;
  /** The weight of the query's words the payload holds. */
  readonly words: number;
  readonly byMeaning: boolean;
  readonly byWords: boolean;
}

interface Near<K> {
  readonly key: K;
  readonly cosine: number;
  readonly at: number;
}

/** True when `a` is worse than `b`: nearer in meaning wins, and of equal cosines the newer. */
const worse = (a: { readonly cosine: number; readonly at: number }, b: { readonly cosine: number; readonly at: number }): boolean =>
  a.cosine < b.cosine || (a.cosine === b.cosine && a.at < b.at);

interface Held<K> {
  readonly key: K;
  readonly mask: number;
  /** The row's cosine to the query, whether or not it reached the floor (0 when no query vector was made). */
  readonly cosine: number;
  /** When the row was said, as the caller gave it: only ever compared with another row's, newer larger. */
  readonly at: number;
}

function popcount(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) {
    count += 1;
  }
  return count;
}

/** The terms of a query that read as a name or a number: a capitalised word that does not start the query, or a word with a digit in it. */
function namesIn(query: string): number[] {
  const found: number[] = [];
  query
    .normalize("NFC")
    .split(/[^\p{L}\p{M}\p{N}']+/u)
    .filter((word) => word !== "")
    .forEach((word, at) => {
      const name = (at > 0 && /^\p{Lu}/u.test(word)) || /\p{N}/u.test(word);
      if (name) {
        found.push(...termsOf(word));
      }
    });
  return found;
}

/** The most words of a query that are told apart; more are read but the rest count for nothing. */
const MAX_QUERY_TERMS = 24;

/** The keys of two lists shown alternately, the first list's first: a key both hold is placed once, where it comes first. */
function alternate<K>(first: readonly K[], second: readonly K[]): K[] {
  const placed = new Set<K>();
  for (let at = 0; at < Math.max(first.length, second.length); at++) {
    for (const list of [first, second]) {
      if (at < list.length) {
        placed.add(list[at] as K);
      }
    }
  }
  return [...placed];
}

/**
 * A scan of payloads against one query. `add` each payload once, then `rank`. Holds the closest `POOL` payloads by meaning and, for the words, one
 * small record per payload that holds any of the query's words; none of the payloads themselves.
 */
export class Scan<K> {
  readonly #vector: Int8Array | undefined;
  readonly #terms: readonly number[];
  readonly #near: Near<K>[] = [];
  readonly #held: Held<K>[] = [];
  readonly #frequency: number[];
  /** The bits of the terms that read as a name or a number in the query: one of them alone is enough for a match by words. */
  readonly #named: number;
  #seen = 0;

  /** `vector` is the query's; without it (no embedding was made) only words are compared. */
  constructor(vector: Int8Array | undefined, query: string) {
    this.#vector = vector;
    this.#terms = termsOf(query).slice(0, MAX_QUERY_TERMS);
    this.#frequency = this.#terms.map(() => 0);
    const names = new Set(namesIn(query));
    this.#named = this.#terms.reduce((mask, term, at) => (names.has(term) ? mask | (1 << at) : mask), 0);
  }

  get seen(): number {
    return this.#seen;
  }

  /**
   * `when` is when the row was said (anything that grows with time: a seq, a timestamp). It only settles ties, so rows that the words rank alike come back
   * nearest in meaning first and then newest first, whatever order the payloads are scanned in.
   */
  add(key: K, payload: Payload, when = 0): void {
    this.#seen += 1;
    let near = 0;
    if (this.#vector !== undefined) {
      near = cosine(this.#vector, payload.vector);
      if (near >= COSINE_FLOOR) {
        this.#keepNear({ key, cosine: near, at: when });
      }
    }
    if (this.#terms.length > 0) {
      let mask = 0;
      for (const [at, term] of this.#terms.entries()) {
        if (payload.terms.includes(term)) {
          mask |= 1 << at;
          this.#frequency[at] = (this.#frequency[at] ?? 0) + 1;
        }
      }
      if (mask !== 0) {
        this.#held.push({ key, mask, cosine: near, at: when });
      }
    }
  }

  #keepNear(entry: Near<K>): void {
    const near = this.#near;
    if (near.length < POOL) {
      near.push(entry);
      return;
    }
    let lowest = 0;
    for (let at = 1; at < near.length; at++) {
      if (worse(near[at] as Near<K>, near[lowest] as Near<K>)) {
        lowest = at;
      }
    }
    if (worse(near[lowest] as Near<K>, entry)) {
      near[lowest] = entry;
    }
  }

  /** The word weights: a word every payload holds counts nothing, one that few hold counts about its rarity. */
  #weights(): number[] {
    // A store of a few messages counts as one of a few hundred, so a word is not made common by there being little else.
    const of = Math.max(MIN_CROWD, this.#seen);
    return this.#frequency.map((held) => (held === 0 ? 0 : Math.log(1 + (of - held + 0.5) / (held + 0.5))));
  }

  /**
   * The keys of every payload that holds all of the query's words and weighs enough for it (`WORD_MIN`, or the query's own weight when that is less), however
   * many: `rank` keeps `POOL` of them at most and shows fewer, so this is how many it could not, for a caller to say that the words are in a crowd of rows.
   * Empty for a query without words.
   */
  holdingAll(): K[] {
    if (this.#terms.length === 0) {
      return [];
    }
    const weights = this.#weights();
    const whole = (1 << this.#terms.length) - 1;
    const worth = (mask: number): number => weights.reduce((sum, weight, at) => ((mask & (1 << at)) === 0 ? sum : sum + weight), 0);
    // A row holding all of the words weighs the query's whole weight, so one floor serves every row: the query's own weight, capped at `WORD_FLOOR` (which it
    // always reaches) and at least `WORD_MIN`. Only a query lighter than `WORD_MIN` (every word common) has no row that qualifies.
    return worth(whole) >= WORD_MIN ? this.#held.filter((held) => held.mask === whole).map((held) => held.key) : [];
  }

  /**
   * The best `limit` payloads, best first, each with a cosine at the floor or a weight of words at the floor. By words a payload qualifies when it
   * holds all of the query's words, a name or a number of it, or two of its words; and it must weigh `WORD_FLOOR`, except that a payload holding all of the
   * query's words needs only the query's own weight (and at least `WORD_MIN`). The two lists, by meaning and by words, are shown alternately.
   *
   * `alsoByWords` is a caller's own match by words, best first, that the scan's word rules do not make (for notes, `sylo note search`'s: the start of a word, a
   * subject's name; it may name keys that were never `add`ed). It belongs to the words side, which shows the scan's words and these alternately, so that a
   * crowd of such matches takes the words side's places and never the meaning side's.
   */
  rank(limit: number, alsoByWords: readonly K[] = []): Ranked<K>[] {
    const weights = this.#weights();
    const worth = (mask: number): number => weights.reduce((sum, weight, at) => ((mask & (1 << at)) === 0 ? sum : sum + weight), 0);
    const whole = this.#terms.length === 0 ? 0 : (1 << this.#terms.length) - 1;
    const asked = worth(whole);
    const byMeaning = [...this.#near].sort((a, b) => b.cosine - a.cosine || b.at - a.at);
    const byWords = this.#held
      .map((held) => ({ ...held, words: worth(held.mask), all: held.mask === whole }))
      .filter((held) =>
        held.all
          ? held.words >= Math.max(WORD_MIN, Math.min(WORD_FLOOR, asked))
          : held.words >= WORD_FLOOR && ((held.mask & this.#named) !== 0 || popcount(held.mask) >= 2),
      )
      .sort((a, b) => Number(b.all) - Number(a.all) || b.words - a.words || b.cosine - a.cosine || b.at - a.at)
      .slice(0, POOL);
    // Each side has a share of what is shown that the other cannot take: the best by meaning and the best by words alternate, so the first six are three of each.
    // Which of them is right depends on what the query was (a bare word, or a question that the words only partly say), and nothing here can tell.
    // The words side is the scan's words and the caller's own (`alsoByWords`), alternately.
    const nearOf = new Map(byMeaning.map((entry) => [entry.key, entry.cosine]));
    const weightOf = new Map(byWords.map((entry) => [entry.key, entry.words]));
    const wordSide = alternate(
      byWords.map((entry) => entry.key),
      alsoByWords,
    );
    const sided = new Set(wordSide);
    const ranked = alternate(
      byMeaning.map((entry) => entry.key),
      wordSide,
    ).map((key, place): Ranked<K> => {
      const nearness = nearOf.get(key);
      return {
        key,
        score: 1 / (RRF_K + place + 1),
        ...(nearness === undefined ? {} : { cosine: nearness }),
        words: weightOf.get(key) ?? 0,
        byMeaning: nearness !== undefined,
        byWords: sided.has(key),
      };
    });
    return ranked.slice(0, Math.max(0, limit));
  }
}

/**
 * The third list of the merge. Of `hits`, the best `size` by score are the pool; matches in the pool that stand within `near` of one another in meaning
 * (`similar` gives the cosine of two keys) are versions of one thing, and in each such group the newest by `at` is the first of the list and the oldest
 * the last, the rank of each worth `share` over `RRF_K` plus one, falling to nothing at the oldest. Only the order inside a group changes: its members keep the
 * places the group held in the list, and a newer one takes a better place than an older when the older leads it by less than `share` of a top rank (a
 * quarter). So the newer version of a fact goes before the older that reads alike, and no match outside a group moves for another's date. A hit below the pool
 * keeps its place.
 *
 * What a lead is depends on the scores. The scan's score of a place is `1 / (RRF_K + place + 1)` (`Scan.rank`, which shows its two lists alternately and so has no
 * "found by both" lead to give), and the ten places of the pool span only 0.0021 of the 0.0041 that a quarter of a top rank is: so over a scan's order every
 * group of versions in the pool goes newest first outright, whatever places its members held, and the older never stays ahead for its place. Notes (`mergeNoteHits`)
 * and chats are alike in that. A caller whose scores spread wider than that keeps an older match ahead whose lead is greater than `share`.
 */
export function withRecency<H extends { readonly key: number; readonly score: number }>(
  hits: readonly H[],
  at: (key: number) => number | undefined,
  similar: (a: number, b: number) => number | undefined,
  share = RECENCY_SHARE,
  size = RECENCY_POOL,
  near = RECENCY_NEAR,
): H[] {
  const best = hits.map((hit, order) => ({ hit, order })).sort((a, b) => b.hit.score - a.hit.score || a.order - b.order);
  const pool = best.slice(0, size);
  const keys = pool.map(({ hit }) => hit.key);
  // Only the order inside a group changes: its members keep the places in the list that the group held, and the newer take the better of them where the
  // lead of the older over the newer is under `share` of a top rank. Nothing outside a group moves for another's date.
  const placed = pool.map(({ hit }) => hit.score);
  for (const versions of versionGroups(keys, similar, near)) {
    const newest = versions
      .map((member) => ({ member, time: at(keys[member] as number) ?? Number.NEGATIVE_INFINITY }))
      .sort((x, y) => y.time - x.time || x.member - y.member);
    const bonus = new Map(newest.map(({ member }, rank) => [member, (share / (RRF_K + 1)) * (1 - rank / (newest.length - 1))]));
    const standing = (member: number): number => placed[member] as number;
    const places = versions.map(standing).sort((x, y) => y - x);
    const order = [...versions].sort((x, y) => standing(y) + (bonus.get(y) ?? 0) - (standing(x) + (bonus.get(x) ?? 0)) || x - y);
    for (const [rank, member] of order.entries()) {
      placed[member] = places[rank] as number;
    }
  }
  const lifted = pool
    .map(({ hit, order }, member) => ({ hit, order, score: placed[member] as number }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ hit }) => hit);
  return [...lifted, ...best.slice(size).map(({ hit }) => hit)];
}

/** The groups of two or more of `keys` (by their places in it) that stand within `near` of one another in meaning, joined through a chain of such pairs. */
function versionGroups<K>(keys: readonly K[], similar: (a: K, b: K) => number | undefined, near: number): number[][] {
  const parent = keys.map((_, place) => place);
  const root = (member: number): number => {
    let found = member;
    while (parent[found] !== found) {
      found = parent[found] as number;
    }
    return found;
  };
  for (let first = 0; first < keys.length; first++) {
    for (let second = first + 1; second < keys.length; second++) {
      if ((similar(keys[first] as K, keys[second] as K) ?? 0) >= near) {
        parent[root(second)] = root(first);
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let member = 0; member < keys.length; member++) {
    groups.set(root(member), [...(groups.get(root(member)) ?? []), member]);
  }
  return [...groups.values()].filter((versions) => versions.length > 1);
}

/**
 * The notes a search finds, best first: the scan's ranked notes (`Scan.rank`, which has the search's own match by words, the start of a word or a subject's name,
 * on its words side), and the recency list (`withRecency`) over what the scan found, which puts the newer version of a fact first and brings in no note the scan
 * did not find. `at` is when a note was last said.
 */
export function mergeNoteHits(
  scanned: readonly { readonly key: number }[],
  at: (id: number) => number | undefined,
  similar: (a: number, b: number) => number | undefined,
  limit: number,
  share = RECENCY_SHARE,
  size = RECENCY_POOL,
): number[] {
  return withRecency(
    scanned.map((hit, rank) => ({ key: hit.key, score: 1 / (RRF_K + rank + 1) })),
    at,
    similar,
    share,
    size,
  )
    .slice(0, Math.max(0, limit))
    .map((hit) => hit.key);
}
