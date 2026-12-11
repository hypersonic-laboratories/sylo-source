// Scoring of what an import kept, with no model: recall of the seed bench's planted facts, stale current assertions, how many facts carry a date,
// and near-duplicates by word overlap. The seed bench's ground truth was written with its corpus: each fact has a matcher that says what a kept fact
// must say to count as having captured it, and the ten contradictions carry the old value that must not be stated as current.

export interface Pattern {
  readonly re: string;
  readonly flags?: string;
}

export interface Matcher {
  readonly must: readonly Pattern[];
  readonly any: readonly Pattern[];
  readonly history: readonly Pattern[];
  readonly stale: { readonly anchor: Pattern; readonly old: Pattern } | null;
}

export interface Truth {
  readonly id: string;
  readonly category: string;
  readonly statement: string;
  readonly corpus_text: string;
  readonly matcher: Matcher;
}

/** The ground truth, one JSON object per line. */
export function readTruth(text: string): Truth[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Truth);
}

function compile(pattern: Pattern): RegExp {
  return new RegExp(pattern.re, pattern.flags ?? "");
}

/** Whether one kept fact captures a planted one: every `must` pattern matches it and, if there are any, one `any` pattern does. */
export function captures(truth: Truth, text: string): boolean {
  const { must, any } = truth.matcher;
  if (must.length === 0 && any.length === 0) {
    return false;
  }
  return must.every((pattern) => compile(pattern).test(text)) && (any.length === 0 || any.some((pattern) => compile(pattern).test(text)));
}

export interface Recall {
  readonly recall: number;
  readonly hits: number;
  readonly total: number;
  readonly byCategory: Readonly<Record<string, { readonly hit: number; readonly total: number }>>;
}

/** The share of planted facts some kept fact captures, overall and by category. */
export function recall(truth: readonly Truth[], facts: readonly string[]): Recall {
  const byCategory: Record<string, { hit: number; total: number }> = {};
  let hits = 0;
  for (const planted of truth) {
    const entry = byCategory[planted.category] ?? { hit: 0, total: 0 };
    byCategory[planted.category] = entry;
    entry.total += 1;
    if (facts.some((text) => captures(planted, text))) {
      entry.hit += 1;
      hits += 1;
    }
  }
  return { recall: truth.length === 0 ? 0 : hits / truth.length, hits, total: truth.length, byCategory };
}

/** The lowest recall of any category. */
export function worstCategory(result: Recall): { readonly category: string; readonly recall: number } {
  const worst = Object.entries(result.byCategory)
    .map(([category, { hit, total }]) => ({ category, recall: total === 0 ? 1 : hit / total }))
    .sort((a, b) => a.recall - b.recall)[0];
  return worst ?? { category: "", recall: 0 };
}

// Words that say a fact is about the past or a change, so stating the old value is right.
const PAST = /historical|former(ly)?|previously|superseded|no longer|used to|until |up to |archived|ex-/iu;
const CHANGE =
  /instead of|rather than|moved (off|from|away|to)|migrat|rewrit|replac|dropp|ripped out|deprecat|retired|switch|from [^"]{1,40} to |renam|remov|abandon|ceas|discontinu|wound down|churn|initially|originally|at first|early on|after [A-Z\w]|was (a|an|the|in|on|at) /iu;

export interface Stale {
  /** The planted facts that have a superseded value. */
  readonly checked: number;
  /** How many a kept fact states as current: the anchor and the old value together, with no word of change or past. */
  readonly stale: number;
}

/** Stale current assertions: a kept fact that states a value the person has since replaced, as if it still held. */
export function staleCurrent(truth: readonly Truth[], facts: readonly string[]): Stale {
  let checked = 0;
  let stale = 0;
  for (const planted of truth) {
    const rule = planted.matcher.stale;
    if (rule === null) {
      continue;
    }
    checked += 1;
    const [anchor, old] = [compile(rule.anchor), compile(rule.old)];
    if (facts.some((text) => anchor.test(text) && old.test(text) && !PAST.test(text) && !CHANGE.test(text))) {
      stale += 1;
    }
  }
  return { checked, stale };
}

// A month and year, an ISO date, or a year after "in", "since", "by", "until", "from" or "as of".
const DATED =
  /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2},\s*)?(19|20)\d\d\b|\b(19|20)\d\d-\d\d(-\d\d)?\b|\b(in|since|by|until|from|as of)\s+(19|20)\d\d\b/iu;

export function isDated(text: string): boolean {
  return DATED.test(text);
}

/** The share of `facts` that say when. */
export function datedShare(facts: readonly string[]): number {
  return facts.length === 0 ? 0 : facts.filter(isDated).length / facts.length;
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2),
  );
}

/** How much of the smaller word set the larger holds: 1 for the same words, 0 for none in common. */
export function overlap(a: string, b: string): number {
  const [left, right] = [words(a), words(b)];
  const smaller = Math.min(left.size, right.size);
  if (smaller === 0) {
    return 0;
  }
  let shared = 0;
  for (const word of left) {
    shared += right.has(word) ? 1 : 0;
  }
  return shared / smaller;
}

/** The share of facts that repeat an earlier one: all but the first of each group whose word overlap is `threshold` or more. */
export function duplicateShare(facts: readonly string[], threshold = 0.8): number {
  let repeats = 0;
  for (const [at, text] of facts.entries()) {
    if (facts.slice(0, at).some((earlier) => overlap(earlier, text) >= threshold)) {
      repeats += 1;
    }
  }
  return facts.length === 0 ? 0 : repeats / facts.length;
}

/** Cosine similarity of two vectors. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let [dot, na, nb] = [0, 0, 0];
  for (const [at, x] of a.entries()) {
    const y = b[at] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** The share of facts whose vector is `threshold` or closer to an earlier fact's: restatements the words alone miss. */
export function embeddedDuplicateShare(vectors: readonly (readonly number[])[], threshold = 0.9): number {
  let repeats = 0;
  for (const [at, vector] of vectors.entries()) {
    if (vectors.slice(0, at).some((earlier) => cosine(earlier, vector) >= threshold)) {
      repeats += 1;
    }
  }
  return vectors.length === 0 ? 0 : repeats / vectors.length;
}
