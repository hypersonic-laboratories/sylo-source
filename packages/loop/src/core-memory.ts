// Core memory: the two short lists your Sylo keeps in view in every conversation. `user` is who the person is; `memory` is your Sylo's own working
// notes (how things are set up for this person, standing conventions, lessons). Each list is a handful of entries under a hard budget of code points,
// so it can ride in the prompt whole and nothing has to be found first. The lists are written by the model through one command and by the review that
// runs after a stretch of turns; the notes (Mepedia's facts) are a separate, unbounded store that is searched, not carried.
//
// This file is the store's rules alone, pure: entries in, entries or a refusal out. The design follows Hermes Agent's built-in memory
// (NousResearch/hermes-agent, MIT: `tools/memory_tool_store.py`): one entry is one string, entries are joined by `ENTRY_DELIMITER`, the budget is
// checked on the joined text, an edit names its entry by a piece of the entry's own words, and a batch is all or nothing against the budget of its
// final state, so one call can drop stale entries and add a new one where the add alone would not fit. Nothing here compacts on its own: a write
// that does not fit is refused with what to do, and the writer makes the room.
// Portions are translated from Hermes Agent's Python and changed; its copyright and MIT licence are in packages/loop/NOTICE.
import { estimateTokens } from "@sylo/protocol/tokens";
import { coreMemoryThreats, scanCoreMemory } from "./core-memory-scan.ts";
import { oneLine } from "./extract.ts";

export type CoreTarget = "memory" | "user";
export const CORE_TARGETS: readonly CoreTarget[] = ["memory", "user"];

/** The most code points each list holds, delimiters counted (Hermes's 2,200 and 1,375: about 800 and 500 tokens). */
export const CORE_MEMORY_LIMITS: Readonly<Record<CoreTarget, number>> = { memory: 2200, user: 1375 };
/**
 * The most each list takes in the prompt, in estimated tokens: a little over what its code points come to in Latin prose, so prose reaches the code points
 * first. A script that takes more room for each character (Chinese, Cyrillic, Arabic, a list of digits) reaches this first, so a list a write let in always
 * fits the prompt whole and is never cut there.
 */
export const CORE_MEMORY_TOKENS: Readonly<Record<CoreTarget, number>> = { memory: 880, user: 550 };
/** What stands between two entries in the stored text and in the prompt. */
export const ENTRY_DELIMITER = "\n§\n";
/**
 * Failed attempts to make room (over budget, no entry matched) a turn may make before the answer turns terminal, so a write that will not land
 * cannot spend the turn the person is waiting on. A write that lands sets the count back.
 */
export const CORE_FAILURES_PER_TURN = 3;

export type CoreAction = "add" | "patch" | "remove";

/** One change. `add` takes `content`; `patch` replaces the one span `oldText` inside its entry with `content`; `remove` drops the entry `oldText` selects. */
export interface CoreOp {
  readonly action: CoreAction;
  readonly content?: string;
  readonly oldText?: string;
}

export type CoreFailure =
  | "missing_content"
  | "missing_old_text"
  | "invalid_args"
  | "scan_blocked"
  | "ambiguous"
  | "no_match"
  | "over_budget"
  | "would_empty"
  | "retry_cap";

export interface CoreRefusal {
  readonly ok: false;
  readonly code: CoreFailure;
  readonly error: string;
  /** The live entries, given when the writer has to choose what to drop or shorten and may be reading an older view. */
  readonly currentEntries?: readonly string[];
  /** The entries nearest a piece of words that matched none. */
  readonly closestEntries?: readonly string[];
  /** Entries a piece of words matched more than one of, each cut short. */
  readonly matches?: readonly string[];
  readonly usage?: string;
  /** The operation that failed, counted from 1, where one did. */
  readonly operation?: number;
  /** How many code points over the budget the result would be, where that is why. */
  readonly over?: number;
  /** The id of the pattern a blocked entry matched: a fixed name, never the entry's words. */
  readonly pattern?: string;
}

export interface CoreChange {
  readonly ok: true;
  readonly entries: readonly string[];
  readonly message: string;
  /** Whether anything was written: a lone add of an entry already held changes nothing. */
  readonly changed: boolean;
  /** By the number of its operation, counted from 1: the whole entry a remove took out. */
  readonly removed: Readonly<Record<number, string>>;
  /** By the number of its operation: the entry a patch read, and the entry it left. */
  readonly patchedBefore: Readonly<Record<number, string>>;
  readonly patchedAfter: Readonly<Record<number, string>>;
}

export type CoreOutcome = CoreChange | CoreRefusal;

/** How many code points a text holds: the unit of every budget here, the same for every model and script. */
export function points(text: string): number {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

/** The code points the entries take once joined: what the budget is checked against. */
export function coreSize(entries: readonly string[]): number {
  return points(entries.join(ENTRY_DELIMITER));
}

const grouped = (value: number): string => value.toLocaleString("en-US");

/** "1,204/2,200" */
export function coreUsage(target: CoreTarget, entries: readonly string[], limits: Readonly<Record<CoreTarget, number>> = CORE_MEMORY_LIMITS): string {
  return `${grouped(coreSize(entries))}/${grouped(limits[target])}`;
}

/** "54% — 1,204/2,200 chars" */
export function coreUsagePercent(size: number, limit: number): string {
  const share = limit > 0 ? Math.min(100, Math.floor((size / limit) * 100)) : 0;
  return `${share}% — ${grouped(size)}/${grouped(limit)} chars`;
}

/** The entries of a stored text: split on the whole delimiter (a bare "§" inside an entry survives), trimmed, empties dropped, a repeat kept once. */
export function parseCoreEntries(raw: string): string[] {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const piece of raw.split(ENTRY_DELIMITER)) {
    const entry = piece.trim();
    if (entry !== "" && !seen.has(entry)) {
      seen.add(entry);
      entries.push(entry);
    }
  }
  return entries;
}

// Typography a model types differently from the stored entry: every quote and backtick reads as "'", every dash and minus as "-", and a run of
// white space (a line wrapped again, a no-break space, a newline written out as backslash-n) as one space.
const QUOTES = /["`‘’‚‛“”„‟]/gu;
const DASHES = /[‐‑‒–—―−]/gu;

export function foldForMatch(text: string): string {
  return text.replaceAll("\\n", " ").replace(QUOTES, "'").replace(DASHES, "-").split(/\s+/u).filter(Boolean).join(" ");
}

const HAS_WORD = /[\p{L}\p{N}]/u;

/** The entries that hold `oldText`: exactly as written first, else with typography folded. Punctuation or space alone selects nothing. */
function holding(entries: readonly string[], oldText: string): number[] {
  if (!HAS_WORD.test(oldText)) {
    return [];
  }
  const exact = entries.flatMap((entry, index) => (entry.includes(oldText) ? [index] : []));
  if (exact.length > 0) {
    return exact;
  }
  const needle = foldForMatch(oldText);
  return entries.flatMap((entry, index) => (foldForMatch(entry).includes(needle) ? [index] : []));
}

/**
 * The one entry `oldText` selects. An entry that IS `oldText` wins over entries that merely hold it, so a short entry stays reachable when a
 * longer one contains its words. Matches that are the same entry twice are one match; distinct matches are ambiguous.
 */
function selected(entries: readonly string[], oldText: string): { index?: number; ambiguous: boolean; held: readonly number[] } {
  const whole = entries.flatMap((entry, index) => (entry === oldText ? [index] : []));
  const held = whole.length > 0 ? whole : holding(entries, oldText);
  if (new Set(held.map((index) => entries[index])).size > 1) {
    return { ambiguous: true, held };
  }
  return held[0] === undefined ? { ambiguous: false, held } : { index: held[0], ambiguous: false, held };
}

const WORDS = /[\p{L}\p{N}_]+/gu;
const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(WORDS) ?? []);

/** Up to three entries that share the most words with a piece of words that matched none: a paraphrase usually still shares most of them. */
function closest(entries: readonly string[], oldText: string): string[] {
  const words = wordsOf(oldText);
  if (words.size === 0) {
    return [];
  }
  return entries
    .map((entry, index) => {
      const theirs = wordsOf(entry);
      let shared = 0;
      for (const word of words) {
        if (theirs.has(word)) {
          shared += 1;
        }
      }
      return { entry, index, score: shared / words.size };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 3)
    .filter((scored) => scored.score >= 0.3)
    .map((scored) => scored.entry);
}

const cut = (entry: string): string => (points(entry) > 80 ? `${[...entry].slice(0, 80).join("")}...` : entry);

/** How often a span occurs in a text, overlapping occurrences counted: "00" occurs twice in "1000". */
function occurrences(text: string, span: string): number {
  let count = 0;
  for (let at = text.indexOf(span); at !== -1; at = text.indexOf(span, at + 1)) {
    count += 1;
  }
  return count;
}

const DROP_HINT = "To drop text inside an entry, patch a longer span that contains it; 'remove' deletes the whole entry.";

interface Failed {
  readonly code: CoreFailure;
  readonly error: string;
  readonly pattern?: string;
  readonly closestEntries?: readonly string[];
  readonly matches?: readonly string[];
}

type Applied = Failed | { before?: string; after?: string };

/** What an entry may not hold whatever it says: a line break, a control character or a code point no screen draws. An entry is one line. */
const UNSEEN: Failed = { code: "scan_blocked", error: "Blocked: content holds a control or unseen character.", pattern: "unseen_character" };

function addOne(working: string[], op: CoreOp, at: string): Applied {
  if ((op.content ?? "").trim() === "") {
    return { code: "missing_content", error: `${at}: content is required.` };
  }
  const content = oneLine(op.content ?? "");
  if (content === undefined) {
    return { ...UNSEEN, error: `${at}: ${UNSEEN.error}` };
  }
  if (!working.includes(content)) {
    working.push(content);
  }
  return {};
}

/** Where the entry an edit's words select stands, or why none does. */
function locate(working: readonly string[], oldText: string, action: CoreAction, at: string): Failed | number {
  const found = selected(working, oldText);
  if (found.ambiguous) {
    return {
      code: "ambiguous",
      error: `${at}: '${oldText}' matched more than one entry. Be more specific.`,
      matches: found.held.map((index) => cut(working[index] ?? "")),
    };
  }
  if (found.index !== undefined) {
    return found.index;
  }
  const near = closest(working, oldText);
  const across = oldText.includes("§") ? " old_text must come from ONE entry ('§' separates entries); use one operation per entry." : "";
  const where = near.length > 0 ? " (closest_entries below)." : ".";
  return {
    code: "no_match",
    error: `${at}: No entry matched '${oldText}'.${across} Retry the ${action} with old_text copied word for word from the entry you mean${where}`,
    ...(near.length > 0 ? { closestEntries: near } : {}),
  };
}

/** One span of one entry replaced, the rest of the entry kept. The span is looked for as written: an entry found by folded words still needs it copied exactly. */
function patchOne(working: string[], index: number, oldText: string, content: string, at: string): Applied {
  const before = working[index] ?? "";
  const count = occurrences(before, oldText);
  if (count > 1) {
    return {
      code: "ambiguous",
      error: `${at}: '${oldText}' appears ${count} times in the matched entry, and patch edits one span. Include more surrounding text so old_text occurs once.`,
    };
  }
  if (count === 0) {
    return {
      code: "no_match",
      error: `${at}: '${oldText}' selects an entry but is not in it as written. Copy old_text word for word from the entry.`,
      closestEntries: [before],
    };
  }
  const after = oneLine(before.replace(oldText, () => content));
  if (after === undefined) {
    return { ...UNSEEN, error: `${at}: ${UNSEEN.error}` };
  }
  if (after === before) {
    return { code: "invalid_args", error: `${at}: patch changes nothing: '${oldText}' to '${content}' leaves the entry as it is.` };
  }
  const blocked = scanCoreMemory(after);
  if (blocked !== undefined) {
    return { code: "scan_blocked", error: `${at}: ${blocked}`, pattern: coreMemoryThreats(after)[0] ?? "threat" };
  }
  working[index] = after;
  return { before, after };
}

/** One operation on the working list, in place. Returns the refusal, or what the operation read and left. */
function applyOne(working: string[], op: CoreOp, at: string): Applied {
  const action: string = op.action;
  if (action === "add") {
    return addOne(working, op, at);
  }
  if (action !== "patch" && action !== "remove") {
    return { code: "invalid_args", error: `${at}: unknown action. Use add, patch, or remove.` };
  }
  // A patch's span keeps its white space: it is part of the text being replaced ("tea " to "coffee ").
  const oldText = action === "patch" ? (op.oldText ?? "") : (op.oldText ?? "").trim();
  if (oldText.trim() === "") {
    return { code: "missing_old_text", error: `${at}: old_text is required: a short piece of the entry's own words.` };
  }
  const content = op.content ?? "";
  if (action === "patch" && content.trim() === "") {
    return { code: "missing_content", error: `${at}: content is required: the new text for the old_text span. ${DROP_HINT}` };
  }
  const index = locate(working, oldText, action, at);
  if (typeof index !== "number") {
    return index;
  }
  if (action === "patch") {
    return patchOne(working, index, oldText, content, at);
  }
  const [before] = working.splice(index, 1);
  return before === undefined ? {} : { before };
}

export interface CoreBatchInput {
  readonly target: CoreTarget;
  /** The entries as they stand, read in the same step that will write the outcome. */
  readonly entries: readonly string[];
  readonly operations: readonly CoreOp[];
  readonly limits?: Readonly<Record<CoreTarget, number>>;
}

const NONE_APPLIED = " No operations were applied (a batch is all or nothing).";

/** Why a batch is refused before any of it is tried: none or too many operations, or new words that read as an attack. One poisoned operation refuses the batch. */
function refusedUnread(operations: readonly CoreOp[], usage: string): CoreRefusal | undefined {
  if (operations.length === 0) {
    return { ok: false, code: "invalid_args", error: "operations is empty: give at least one of add, patch or remove.", usage };
  }
  for (const [index, op] of operations.entries()) {
    const given = op.action === "add" ? (op.content ?? "") : "";
    // Read as given and as it would be kept: joined onto one line, two harmless lines can make one that is not.
    const words = scanCoreMemory(given) === undefined ? (oneLine(given) ?? "") : given;
    const blocked = scanCoreMemory(words);
    if (blocked !== undefined) {
      const pattern = coreMemoryThreats(words)[0] ?? "threat";
      return { ok: false, code: "scan_blocked", error: `Operation ${index + 1}: ${blocked}${NONE_APPLIED}`, usage, operation: index + 1, pattern };
    }
  }
  return undefined;
}

interface Walked {
  readonly working: string[];
  readonly removed: Record<number, string>;
  readonly patchedBefore: Record<number, string>;
  readonly patchedAfter: Record<number, string>;
}

/** Every operation applied in order to a copy of the list: the copy and what each edit read and left, or the first refusal. */
function walked(entries: readonly string[], operations: readonly CoreOp[], usage: string): CoreRefusal | Walked {
  const made: Walked = { working: [...entries], removed: {}, patchedBefore: {}, patchedAfter: {} };
  for (const [index, op] of operations.entries()) {
    const number = index + 1;
    const done = applyOne(made.working, op, `Operation ${number} (${op.action})`);
    if ("code" in done) {
      const { error, ...why } = done;
      return { ok: false, ...why, error: error + NONE_APPLIED, usage, operation: number };
    }
    if (done.after !== undefined && done.before !== undefined) {
      made.patchedBefore[number] = done.before;
      made.patchedAfter[number] = done.after;
    } else if (done.before !== undefined) {
      made.removed[number] = done.before;
    }
  }
  return made;
}

/** Why a result that was reached is not written: it would empty the list, or it grows the list past a budget. */
function refusedResult(input: CoreBatchInput, working: readonly string[], same: boolean, usage: string): CoreRefusal | undefined {
  const { target, entries, operations } = input;
  const limit = (input.limits ?? CORE_MEMORY_LIMITS)[target];
  const lone = operations.length === 1 ? operations[0] : undefined;
  if (entries.length > 0 && working.length === 0 && lone?.action !== "remove") {
    return {
      ok: false,
      code: "would_empty",
      error: `Refusing to empty ${target}: this batch would remove every entry. Keep at least one: merge overlapping entries into a shorter one instead of removing the last. To delete the final entry on purpose, remove it alone in a one-operation call.${NONE_APPLIED}`,
      usage,
    };
  }
  // A batch of removes alone, or a lone add of an entry already held, never grows the list, so neither is refused for an excess it did not make.
  if (operations.every((op) => op.action === "remove") || (operations.length === 1 && same)) {
    return undefined;
  }
  const size = coreSize(working);
  const loneAdd = lone?.action === "add" ? (lone.content ?? "").trim() : undefined;
  if (size > limit) {
    const over = size - limit;
    if (loneAdd === undefined) {
      return {
        ok: false,
        code: "over_budget",
        over,
        error: `Applying all ${operations.length} operations would put memory at ${grouped(size)}/${grouped(limit)} chars: free at least ${grouped(over)} chars more. Add removes or shortening patches of other stale entries to the same call, then retry.${NONE_APPLIED}`,
        usage,
      };
    }
    // A lone add that does not fit: the writer has not chosen what to drop yet, and may be reading an older view, so the live entries go back.
    return {
      ok: false,
      code: "over_budget",
      error: `Memory at ${usage} chars; adding this entry (${points(loneAdd)} chars) would exceed the limit by ${grouped(over)} chars. Retry as ONE call whose operations remove or shorten (patch) stale entries from current_entries below to free at least ${grouped(over)} chars AND add this entry: the limit is checked only on the result of the whole call.`,
      currentEntries: entries,
      usage,
      over,
    };
  }
  const tokens = estimateTokens(working.join(ENTRY_DELIMITER));
  if (tokens <= CORE_MEMORY_TOKENS[target]) {
    return undefined;
  }
  // Within the code points and still too much for the prompt: only a script that takes more room for each character gets here.
  return {
    ok: false,
    code: "over_budget",
    error: `Memory would take ${grouped(tokens)} of the ${grouped(CORE_MEMORY_TOKENS[target])} tokens ${target} has in the prompt (this script takes more room for each character). Retry as ONE call that also removes or shortens (patch) stale entries.${loneAdd === undefined ? NONE_APPLIED : ""}`,
    ...(loneAdd === undefined ? {} : { currentEntries: entries }),
    usage,
  };
}

/**
 * Applies a batch, all or nothing, against the budget of its FINAL state. Any operation that is malformed, matches no entry or matches several, or a
 * result over the budget, writes nothing and returns the first refusal. Only the refusal of a lone add that does not fit carries the live entries:
 * the writer has not chosen what to drop yet. Every other refusal leaves them out, since nothing changed and the writer already holds them.
 */
export function applyCoreBatch(input: CoreBatchInput): CoreOutcome {
  const { target, entries, operations } = input;
  const usage = coreUsage(target, entries, input.limits);
  const unread = refusedUnread(operations, usage);
  if (unread !== undefined) {
    return unread;
  }
  const made = walked(entries, operations, usage);
  if ("ok" in made) {
    return made;
  }
  const { working } = made;
  const same = working.length === entries.length && working.every((entry, index) => entry === entries[index]);
  const refused = refusedResult(input, working, same, usage);
  if (refused !== undefined) {
    return refused;
  }
  return {
    ok: true,
    entries: working,
    changed: !same,
    message: same ? "Entry already held (nothing added twice)." : `Applied ${operations.length} operation${operations.length === 1 ? "" : "s"}.`,
    removed: made.removed,
    patchedBefore: made.patchedBefore,
    patchedAfter: made.patchedAfter,
  };
}

/**
 * What a turn's count of failed attempts makes of a refusal. Under the cap the refusal stands, with how to retry; past it the answer is terminal, so
 * the model stops calling and answers the person. A failed side effect never costs the reply.
 */
export function cappedRefusal(refusal: CoreRefusal, failuresThisTurn: number): CoreRefusal {
  if ((refusal.code !== "over_budget" && refusal.code !== "no_match") || failuresThisTurn <= CORE_FAILURES_PER_TURN) {
    return refusal;
  }
  return {
    ok: false,
    code: "retry_cap",
    error: `Memory writes failed ${failuresThisTurn} times this turn. Stop retrying: leave memory as it is and go on with your reply. The fact can be saved in a later turn.`,
  };
}

/** The heading of each list in the prompt. */
export const CORE_BLOCK_HEADERS: Readonly<Record<CoreTarget, string>> = {
  memory: "MEMORY (your personal notes)",
  user: "USER PROFILE (who the user is)",
};

/**
 * One list as the prompt carries it: a heading with how full the list is, then the entries. Empty when the list is. An entry that reads as an
 * attack is shown as a fixed line saying so, and stays in the store for the person to see and remove: dropping it unseen would hide the attempt.
 */
export function renderCoreBlock(target: CoreTarget, entries: readonly string[], limits: Readonly<Record<CoreTarget, number>> = CORE_MEMORY_LIMITS): string {
  if (entries.length === 0) {
    return "";
  }
  const shown = entries.map((entry) => {
    const blocked = scanCoreMemory(entry);
    return blocked === undefined ? entry : `[BLOCKED: an entry here read as an injection and is left out. Remove it with a ${target} remove.]`;
  });
  return `${CORE_BLOCK_HEADERS[target]} [${coreUsagePercent(coreSize(entries), limits[target])}]\n${shown.join(ENTRY_DELIMITER)}`;
}

/** Both lists as one block, the notes first; empty when both are. */
export function renderCoreMemory(lists: Readonly<Record<CoreTarget, readonly string[]>>, limits?: Readonly<Record<CoreTarget, number>>): string {
  return CORE_TARGETS.map((target) => renderCoreBlock(target, lists[target], limits))
    .filter((block) => block !== "")
    .join("\n\n");
}

/** An entry the review took out or changed, kept a while so a wrong tidy can be put back: the words as they were, where, when and by whom. */
export interface CoreRemoved {
  readonly target: CoreTarget;
  readonly text: string;
  readonly at: number;
  readonly by: CoreWriter;
}

/** Who wrote: the model in a turn or a task (`sylo`), the review after a stretch of turns (`review`), or the person through a device (`you`). */
export type CoreWriter = "sylo" | "review" | "you";

/** The most entries the trail of the review's removals keeps, the newest, and how long it keeps one. */
export const CORE_REMOVED_MOST = 20;
export const CORE_REMOVED_MS = 30 * 86_400_000;

/** The whole of core memory as it is sealed: the two lists and the trail of what was last taken out. Content: all of it but `v`. */
/**
 * Where an entry's words came from: the notes it was written from (a first fill, a note the person corrected) and the messages of the person's it rests on,
 * by their seq (a turn's write, the review's). It is what lets a note the person forgets take the entry with it without guessing from words alone.
 */
export interface CoreRests {
  readonly notes?: readonly number[];
  readonly seqs?: readonly number[];
}

/** The most notes or messages one entry is kept as resting on. */
export const CORE_RESTS_MOST = 8;

export interface CoreMemoryRecord {
  readonly v: 1;
  readonly memory: readonly string[];
  readonly user: readonly string[];
  readonly removed: readonly CoreRemoved[];
  /** By the entry's own words; absent for an entry written before this was kept, and for one nothing is known of. */
  readonly rests?: Readonly<Record<string, CoreRests>>;
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((each): each is number => typeof each === "number" && Number.isSafeInteger(each)).slice(0, CORE_RESTS_MOST) : [];
}

/** Two entries' sources as one, each kind without repeats and at most `CORE_RESTS_MOST`; undefined when neither has any. */
export function mergeRests(a: CoreRests | undefined, b: CoreRests | undefined): CoreRests | undefined {
  const notes = [...new Set([...(a?.notes ?? []), ...(b?.notes ?? [])])].slice(0, CORE_RESTS_MOST);
  const seqs = [...new Set([...(a?.seqs ?? []), ...(b?.seqs ?? [])])].slice(0, CORE_RESTS_MOST);
  if (notes.length + seqs.length === 0) {
    return undefined;
  }
  return { ...(notes.length > 0 ? { notes } : {}), ...(seqs.length > 0 ? { seqs } : {}) };
}

/** The sources of the entries that stand, and of no other: an entry that left takes its own with it. */
function restsOf(held: ReadonlyMap<string, CoreRests>, memory: readonly string[], user: readonly string[]): { readonly rests?: Record<string, CoreRests> } {
  const standing = [...new Set([...memory, ...user])].flatMap((entry): [string, CoreRests][] => {
    const rests = held.get(entry);
    return rests === undefined ? [] : [[entry, rests]];
  });
  return standing.length === 0 ? {} : { rests: Object.fromEntries(standing) };
}

export function newCoreMemory(): CoreMemoryRecord {
  return { v: 1, memory: [], user: [], removed: [] };
}

const isText = (value: unknown): value is string => typeof value === "string";

/** A sealed record read back, or undefined for bytes that are not one: never a guess at what they held. */
export function readCoreMemory(value: unknown): CoreMemoryRecord | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { v, memory, user, removed, rests } = value as { v?: unknown; memory?: unknown; user?: unknown; removed?: unknown; rests?: unknown };
  if (v !== 1 || !Array.isArray(memory) || !Array.isArray(user) || !memory.every(isText) || !user.every(isText) || !Array.isArray(removed)) {
    return undefined;
  }
  const trail = removed.flatMap((each: unknown): CoreRemoved[] => {
    const { target, text, at, by } = (typeof each === "object" && each !== null ? each : {}) as Record<string, unknown>;
    const known = (target === "memory" || target === "user") && isText(text) && typeof at === "number" && (by === "sylo" || by === "review" || by === "you");
    return known ? [{ target, text, at, by }] : [];
  });
  const held = new Map<string, CoreRests>();
  for (const [entry, each] of Object.entries(typeof rests === "object" && rests !== null ? rests : {})) {
    const { notes, seqs } = (typeof each === "object" && each !== null ? each : {}) as { notes?: unknown; seqs?: unknown };
    const read = mergeRests({ notes: numbers(notes), seqs: numbers(seqs) }, undefined);
    if (read !== undefined) {
      held.set(entry, read);
    }
  }
  return { v: 1, memory, user, removed: trail.slice(-CORE_REMOVED_MOST), ...restsOf(held, memory, user) };
}

/**
 * The record after a change to one list: the list as the change left it. Only what the review took out or rewrote is added to the trail, for `CORE_REMOVED_MS`:
 * nobody asked for that change, so it can be put back. What a turn took out is gone at once, and takes any copy of the same words in the trail with it: a
 * turn's removal may be the person's "forget that".
 */
export function withCoreChange(
  record: CoreMemoryRecord,
  target: CoreTarget,
  change: CoreChange,
  by: CoreWriter,
  at: number,
  rests?: CoreRests | ReadonlyMap<string, CoreRests>,
): CoreMemoryRecord {
  const taken = [...Object.values(change.removed), ...Object.values(change.patchedBefore)];
  const kept = record.removed.filter((before) => at - before.at <= CORE_REMOVED_MS && (by === "review" || !taken.includes(before.text)));
  const gone = by === "review" ? taken.map((text) => ({ target, text, at, by })) : [];
  // What each entry rests on: a rewritten entry keeps what the entry it was rested on, and a new one takes what this write says of it.
  const held = new Map(Object.entries(record.rests ?? {}));
  const given = (entry: string): CoreRests | undefined => (rests instanceof Map ? rests.get(entry) : (rests as CoreRests | undefined));
  for (const [op, before] of Object.entries(change.patchedBefore)) {
    const after = change.patchedAfter[Number(op)];
    const merged = after === undefined ? undefined : mergeRests(held.get(before), given(after));
    if (after !== undefined && merged !== undefined) {
      held.set(after, merged);
    }
  }
  for (const entry of change.entries) {
    const merged = record[target].includes(entry) ? undefined : mergeRests(held.get(entry), given(entry));
    if (merged !== undefined) {
      held.set(entry, merged);
    }
  }
  const lists = { memory: record.memory, user: record.user, [target]: [...change.entries] };
  const { rests: _before, ...rest } = record;
  return { ...rest, ...lists, removed: [...kept, ...gone].slice(-CORE_REMOVED_MOST), ...restsOf(held, lists.memory, lists.user) };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Following Mepedia: a fact the person forgets or corrects there goes from core memory too
//
// Words alone do not say which entry holds a fact ("Lives in Lisbon" and "Flying in to Lisbon on Friday" share most of theirs), so an entry goes only
// where it is known to rest on the note that went or on the message that note was kept from (`CoreRests`), or where it says the very same words.

/** Words that say nothing of which fact is meant. A negation is never one: "not allergic" is another fact than "allergic". */
const PLAIN: ReadonlySet<string> = new Set(
  (
    "a an the and or of to in on at by for with from into onto over under about as than then so that this these those there here " +
    "is are was were be been being am do does did has have had will would can could shall should may might must " +
    "i me my mine we us our ours you your yours he him his she her hers it its they them their theirs who whom whose which what " +
    "user person also just very really too"
  ).split(" "),
);
const FACT_WORDS = /[\p{L}\p{N}]+/gu;
/** Marks that draw nothing and may sit inside a word (the joiners Persian and Indic words are written with). */
const JOINERS = /[\u200c\u200d]/gu;

function folded(word: string): string {
  const lower = word.normalize("NFKC").toLowerCase();
  // One plural's or verb's ending, so "peanut" and "peanuts", "fly" and "flies" are one word; never a short word's own last letter.
  if (lower.length > 4 && lower.endsWith("ies")) {
    return `${lower.slice(0, -3)}y`;
  }
  return lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss") ? lower.slice(0, -1) : lower;
}

/** The words of a text that carry its fact, in the order written: folded, a possessive's ending left off, the plain ones left out. */
export function factWords(text: string): string[] {
  const words = text
    .replace(JOINERS, "")
    .replace(/[\u2019']s\b/gu, "")
    .match(FACT_WORDS);
  return (words ?? []).map(folded).filter((word) => !PLAIN.has(word));
}

/** The words of a text that tell one fact from another like it: every number, and every word written with a capital (a name, wherever it stands). */
function tellingWords(text: string): string[] {
  const words =
    text
      .replace(JOINERS, "")
      .replace(/[\u2019']s\b/gu, "")
      .match(FACT_WORDS) ?? [];
  return words
    .filter((word) => /^\p{N}/u.test(word) || /^\p{Lu}/u.test(word))
    .map(folded)
    .filter((word) => !PLAIN.has(word));
}

/** Whether two texts say the very same fact: the same words that carry it, in the same order. Safe to act on for any entry, wherever it came from. */
export function sameFactWords(a: string, b: string): boolean {
  const left = factWords(a);
  const right = factWords(b);
  return left.length > 0 && left.length === right.length && left.every((word, k) => word === right[k]);
}

/** Of a gone fact's own words, how many the words of an entry must hold for the entry to say that fact too. */
export const FACT_HELD = 0.8;

/**
 * Whether these words say the gone fact, for an entry already known to rest on the same note or message: the very same words, or nearly all of the fact's
 * words with every name and number of it (an entry may say more than the fact did). A fact of one word is the same only where the words are.
 */
export function saysFact(words: string, fact: string): boolean {
  if (sameFactWords(words, fact)) {
    return true;
  }
  const said = new Set(factWords(words));
  const gone = [...new Set(factWords(fact))];
  if (gone.length < 2) {
    return false;
  }
  const held = gone.filter((word) => said.has(word)).length;
  return held / gone.length >= FACT_HELD && tellingWords(fact).every((word) => said.has(word));
}

/**
 * Whether an entry says only what the person's own message of this turn said: every word that carries its fact is in that message (the plain words
 * between them are free, and a plural's ending). One word the message does not hold is enough to refuse: "prefers window seats" is another fact than
 * "prefers aisle seats". It is what lets a turn that read a page or a mail still keep what the person themselves asked it to keep ("look this up, and
 * remember I prefer the aisle"), and nothing the page or the mail said.
 */
export function saidInMessage(entry: string, message: string): boolean {
  const said = new Set(factWords(message));
  const words = factWords(entry);
  return words.length > 0 && words.every((word) => said.has(word));
}

/** A fact that went from the notes: its words, and what says where an entry of the same would have come from. */
export interface GoneFact {
  /** The note's number. */
  readonly id?: number;
  readonly text: string;
  /** The seq of the person's message the note was kept from. */
  readonly seq?: number;
}

/** An entry as a gone fact left it. */
export interface TakenEntry {
  readonly target: CoreTarget;
  readonly before: string;
  /** What is left of it; undefined when it went whole. */
  readonly after?: string;
  readonly rests?: CoreRests;
}

/** An entry without one gone fact: itself when it does not say the fact, what is left of it, or undefined when nothing is. */
function entryWithout(entry: string, rests: CoreRests | undefined, fact: GoneFact): string | undefined {
  if (sameFactWords(entry, fact.text)) {
    return undefined;
  }
  const fromNote = fact.id !== undefined && rests?.notes?.includes(fact.id) === true;
  const fromMessage = fact.seq !== undefined && rests?.seqs?.includes(fact.seq) === true;
  // Written from this note alone: the entry is the note's fact, however it was worded.
  if (fromNote && rests?.notes?.length === 1) {
    return undefined;
  }
  const linked = fromNote || fromMessage;
  if (linked && saysFact(entry, fact.text) && !entry.includes(";")) {
    return undefined;
  }
  // An entry may hold several facts, parted by semicolons: each part is judged on its own.
  const parts = entry.split(/\s*;\s*/u).filter((part) => part !== "");
  const left = parts.filter((part) => !(linked ? saysFact(part, fact.text) : sameFactWords(part, fact.text)));
  if (left.length === parts.length) {
    // Written from this note among others, and no part can be told as its fact: forgetting wins, and the notes still hold the rest.
    return fromNote ? undefined : entry;
  }
  return left.length === 0 ? undefined : left.join("; ");
}

/** What is left of an entry's sources once these notes went. */
function restsLeft(rests: CoreRests | undefined, ids: ReadonlySet<number>): CoreRests | undefined {
  const notes = (rests?.notes ?? []).filter((id) => !ids.has(id));
  return mergeRests({ notes, ...(rests?.seqs === undefined ? {} : { seqs: rests.seqs }) }, undefined);
}

/** One list without the gone facts; every entry that changed is put on `taken`, and `held` follows what is left of each. */
function listWithout(
  target: CoreTarget,
  entries: readonly string[],
  facts: readonly GoneFact[],
  held: Map<string, CoreRests>,
  ids: ReadonlySet<number>,
  taken: TakenEntry[],
): string[] {
  const kept: string[] = [];
  for (const before of entries) {
    const rests = held.get(before);
    const after = facts.reduce<string | undefined>((still, fact) => (still === undefined ? undefined : entryWithout(still, rests, fact)), before);
    if (after === before) {
      kept.push(before);
      continue;
    }
    taken.push({ target, before, ...(after === undefined ? {} : { after }), ...(rests === undefined ? {} : { rests }) });
    held.delete(before);
    const left = restsLeft(rests, ids);
    if (after !== undefined) {
      kept.push(after);
    }
    if (after !== undefined && left !== undefined) {
      held.set(after, left);
    }
  }
  return kept;
}

/**
 * The record without what these gone facts said: each entry that rests on a gone note or on the message it was kept from, or says its very words, loses
 * the part that says the fact or goes whole; the trail of what the review took out loses the same. `taken` is every entry that changed, as it was.
 */
export function withoutFacts(
  record: CoreMemoryRecord,
  gone: readonly GoneFact[],
): { readonly record: CoreMemoryRecord; readonly taken: readonly TakenEntry[] } {
  const facts = gone.filter((fact) => factWords(fact.text).length > 0);
  const taken: TakenEntry[] = [];
  const held = new Map(Object.entries(record.rests ?? {}));
  const ids = new Set(facts.flatMap((fact) => (fact.id === undefined ? [] : [fact.id])));
  const memory = listWithout("memory", record.memory, facts, held, ids, taken);
  const user = listWithout("user", record.user, facts, held, ids, taken);
  const removed = record.removed.filter((before) => !facts.some((fact) => saysFact(before.text, fact.text)));
  if (taken.length === 0 && removed.length === record.removed.length) {
    return { record, taken };
  }
  const { rests: _before, ...rest } = record;
  return { record: { ...rest, memory, user, removed, ...restsOf(held, memory, user) }, taken };
}
