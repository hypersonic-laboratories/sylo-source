// One ask, one owner. A message of the person's has one owner side: the tasks the intake plan handed it to whole (one per item it started), or else the turn that took it (the turn and the
// follow-ups it earned). It has at most one first line. Once the ask has an owner, only the owner speaks about it: every message of your Sylo's about a person's
// message goes through `AskLedger.commit` (turns.ts, runs.ts), and a message from anyone else, or a second first line, is dropped, content-free counted, and never
// written. Before this, six writers (the intake's first line, the turn's opener and answer, a task, a claim's follow-up turn and a turn the edge restarted) could
// speak for one message, each pair held apart by its own mechanism or by none. The record is durable (one checkpoint key beside the intake plans), so a restart
// finds the owner a turn that did not survive had.
//
// The gate fails open: a message the ledger knows nothing of (a reaction, a greeting, a task's outcome, an ask older than the record) is never held, and so is a
// store that cannot be read. It drops only on a record that says another actor owns the ask.
import type { CheckpointStore } from "./store.ts";

/** Where the records are kept: one JSON blob under this checkpoint key. */
export const ASKS_KEY = "asks";
/** The most asks and the most turn links kept; the oldest go first. A follow-up comes seconds after its turn, so the record needs only the recent past. */
export const ASKS_KEPT = 256;
/** The most links of a chain of follow-ups followed; a chain is a turn, its follow-up and rarely a third. */
const CHAIN_DEPTH = 16;

/** What a message is: `first` is the intake's line that opens the reply; `answer` is every other message about the ask (a reply, a card, a notice). */
export type AskKind = "first" | "answer";
/** Why a message was dropped. */
export type AskWhy = "owner" | "second_first" | "first_unplanned";

/** Who owns an ask: a task the plan handed it to, or a turn that took it. An ask has a set of them: every task the plan started for it, or else the turns that took it. */
export type AskOwner = { readonly turn: string } | { readonly run: string };
/** Who speaks: a turn, or a task (with the turn that started it, when one did). */
export interface AskBy {
  readonly turn?: string;
  readonly run?: string;
}

/** One message of your Sylo's about the person's messages `answers`. */
export interface AskSpeech {
  /** The seqs of the person's messages it is about; none means it is about no ask, and nothing holds it. */
  readonly answers: readonly number[];
  readonly by: AskBy;
  readonly kind: AskKind;
  readonly messageId: string;
}

interface AskEntry {
  /** Who speaks for the ask. Only ever added to: a task the plan hands the ask to replaces the turns, and no turn joins once a task owns it. */
  owners?: AskOwner[];
  /** The message id of the ask's first line. */
  first?: string;
}

interface AskState {
  /** By the person's message seq. */
  asks: Record<string, AskEntry>;
  /** A follow-up turn's id to the turn it follows. */
  chain: Record<string, string>;
}

const empty = (): AskState => ({ asks: {}, chain: {} });

/** The entry of the ask `seq`, made when it has none. */
function entryOf(state: AskState, seq: number): AskEntry {
  const key = String(seq);
  const found = state.asks[key];
  if (found !== undefined) {
    return found;
  }
  const made: AskEntry = {};
  state.asks[key] = made;
  return made;
}

function isOwner(value: unknown): value is AskOwner {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const own = value as { readonly turn?: unknown; readonly run?: unknown };
  return (typeof own.turn === "string") !== (typeof own.run === "string");
}

function readEntries(raw: unknown): Record<string, AskEntry> {
  const asks: Record<string, AskEntry> = {};
  if (typeof raw !== "object" || raw === null) {
    return asks;
  }
  for (const [seq, entry] of Object.entries(raw)) {
    if (!Number.isSafeInteger(Number(seq)) || typeof entry !== "object" || entry === null) {
      continue;
    }
    const { owners, first } = entry as { readonly owners?: unknown; readonly first?: unknown };
    const held = Array.isArray(owners) ? owners.filter(isOwner) : [];
    asks[seq] = { ...(held.length > 0 ? { owners: held } : {}), ...(typeof first === "string" ? { first } : {}) };
  }
  return asks;
}

function readChain(raw: unknown): Record<string, string> {
  const chain: Record<string, string> = {};
  if (typeof raw !== "object" || raw === null) {
    return chain;
  }
  for (const [turn, follows] of Object.entries(raw)) {
    if (typeof follows === "string") {
      chain[turn] = follows;
    }
  }
  return chain;
}

/** The state a stored blob holds; what does not read as one is empty, never an error. */
export function readAsks(stored: Uint8Array | undefined): AskState {
  if (stored === undefined) {
    return empty();
  }
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(stored));
    const raw = typeof value === "object" && value !== null ? (value as { readonly asks?: unknown; readonly chain?: unknown }) : {};
    return { asks: readEntries(raw.asks), chain: readChain(raw.chain) };
  } catch {
    return empty();
  }
}

/** The turn a chain of follow-ups starts from: itself when it follows none. */
function rootOf(state: AskState, turn: string): string {
  let at = turn;
  for (let depth = 0; depth < CHAIN_DEPTH; depth += 1) {
    const before = state.chain[at];
    if (before === undefined) {
      return at;
    }
    at = before;
  }
  return at;
}

/** Whether `by` is the owner, or acts for it: a turn of the owner's chain, a task the owner turn started, or the owner task itself. */
function speaksFor(state: AskState, by: AskBy, owner: AskOwner): boolean {
  if ("run" in owner) {
    return by.run === owner.run;
  }
  return by.turn !== undefined && rootOf(state, by.turn) === rootOf(state, owner.turn);
}

/** Whether the task `runId` owns any ask: a task is the plan's owner of the messages it was started for, whatever message its speech is filed under. */
function ownsAny(state: AskState, runId: string): boolean {
  return Object.values(state.asks).some((entry) => entry.owners?.some((owner) => "run" in owner && owner.run === runId) === true);
}

/**
 * Whether a message may be committed. It may when it is about no ask the ledger holds, when one ask it is about is unowned or owned by the speaker, and, for a first
 * line, when one of those asks has none yet (a batch that holds an old message again and a new one keeps the new one's first line). A batch of asks is spoken for by
 * whoever owns any of them: dropping needs every one to be somebody else's. A task also speaks for any ask it owns, whichever message of the batch its speech is filed under.
 */
export function judge(state: AskState, speech: AskSpeech): { readonly ok: true } | { readonly ok: false; readonly why: AskWhy } {
  const entries = speech.answers.flatMap((seq) => state.asks[String(seq)] ?? []);
  if (entries.length === 0) {
    return { ok: true };
  }
  if (speech.kind === "first" && entries.every((entry) => entry.first !== undefined && entry.first !== speech.messageId)) {
    return { ok: false, why: "second_first" };
  }
  if (entries.some((entry) => entry.owners === undefined || entry.owners.some((owner) => speaksFor(state, speech.by, owner)))) {
    return { ok: true };
  }
  if (speech.by.run !== undefined && ownsAny(state, speech.by.run)) {
    return { ok: true };
  }
  return { ok: false, why: "owner" };
}

/** What the store needs: the checkpoint store's three calls. */
export type AskStore = Pick<CheckpointStore, "get" | "put" | "delete">;

/** Whether the record, read from `store` now, lets `speech` be committed: for a writer that is not the ledger's (a task's commit). Any failure to read lets it through. */
export async function mayCommit(store: AskStore | undefined, speech: AskSpeech): Promise<{ readonly ok: true } | { readonly ok: false; readonly why: AskWhy }> {
  if (store === undefined || speech.answers.length === 0) {
    return { ok: true };
  }
  try {
    return judge(readAsks(await store.get(ASKS_KEY)), speech);
  } catch {
    return { ok: true };
  }
}

export interface AskLedgerOptions {
  /** A message was dropped: its kind and why, never its words. */
  readonly dropped?: (report: { readonly kind: AskKind; readonly why: AskWhy }) => void;
  /** The store could not be read or written; the gate lets everything through meanwhile. */
  readonly failed?: (error: unknown) => void;
}

/**
 * The turns' side of the record: the one writer. It reads the store once and keeps what it writes, so a check is a lookup; a task's commit reads the store itself
 * (`mayCommit`), and the two meet in the store.
 */
export class AskLedger {
  readonly #store: AskStore | undefined;
  readonly #options: AskLedgerOptions;
  #state: AskState | undefined;
  #queue: Promise<unknown> = Promise.resolve();
  /** The asks whose first line the turn's plan decided to commit (`planFirst`): the only first lines this ledger lets through. */
  readonly #firsts = new Set<number>();

  constructor(store: AskStore | undefined, options: AskLedgerOptions = {}) {
    this.#store = store;
    this.#options = options;
  }

  /** Reads the record, once; a store that cannot be read leaves it empty and is tried again next time. */
  async load(): Promise<void> {
    if (this.#state !== undefined || this.#store === undefined) {
      return;
    }
    try {
      this.#state = readAsks(await this.#store.get(ASKS_KEY));
    } catch (error) {
      this.#options.failed?.(error);
    }
  }

  /** Changes the record one edit at a time and writes it when the edit changed anything. */
  #edit(change: (state: AskState) => boolean): Promise<void> {
    const run = this.#queue.then(async () => {
      await this.load();
      const state = this.#state;
      if (state === undefined || this.#store === undefined || !change(state)) {
        return;
      }
      prune(state);
      await this.#store.put(ASKS_KEY, new TextEncoder().encode(JSON.stringify(state)));
    });
    this.#queue = run.catch((error: unknown) => this.#options.failed?.(error));
    return run.catch((error: unknown) => this.#options.failed?.(error));
  }

  /**
   * The turn takes the asks `seqs`. An ask nobody owns is its. An ask that has an owner never changes hands: a turn that takes one a turn already owns (the edge
   * restarted and the message was queued again) joins the owners, so the first turn's tasks and follow-ups still speak for it, and an ask a task owns stays the task's.
   */
  take(seqs: readonly number[], turnId: string): Promise<void> {
    return this.#edit((state) => {
      let changed = false;
      for (const seq of seqs) {
        const entry = entryOf(state, seq);
        const owners = entry.owners ?? [];
        if (owners.some((owner) => "run" in owner) || owners.some((owner) => speaksFor(state, { turn: turnId }, owner))) {
          continue;
        }
        entry.owners = [...owners, { turn: turnId }];
        changed = true;
      }
      return changed;
    });
  }

  /** The plan handed the asks `seqs` whole to the task `runId`: from now on the task speaks for them, with any other task the plan handed the same ask to, and the turn does not. */
  handOn(seqs: readonly number[], runId: string): Promise<void> {
    return this.#edit((state) => {
      let changed = false;
      for (const seq of seqs) {
        const entry = entryOf(state, seq);
        const owners = (entry.owners ?? []).filter((owner) => "run" in owner);
        if (owners.some((owner) => "run" in owner && owner.run === runId)) {
          continue;
        }
        entry.owners = [...owners, { run: runId }];
        changed = true;
      }
      return changed;
    });
  }

  /** The turn `turnId` is a follow-up of `follows`: it speaks for what that turn owns, and takes no ask of its own. */
  follow(turnId: string, follows: string): Promise<void> {
    return this.#edit((state) => {
      if (turnId === follows || state.chain[turnId] === follows) {
        return false;
      }
      state.chain[turnId] = follows;
      return true;
    });
  }

  /** A task that owns the ask `seq`, when one does. */
  runOf(seq: number): string | undefined {
    const owner = this.#state?.asks[String(seq)]?.owners?.find((each) => "run" in each);
    return owner !== undefined && "run" in owner ? owner.run : undefined;
  }

  /**
   * The turn's plan stands behind a first line for the asks `seqs` (`Turns.#commitAck`, the one caller): every action, nothing left for the turn's model to say.
   * A first line for an ask that was not planned here is dropped (`first_unplanned`), so a second writer can never open a reply the turn will also answer.
   */
  planFirst(seqs: readonly number[]): void {
    for (const seq of seqs) {
      this.#firsts.add(seq);
    }
  }

  /** Whether the message may be committed, from the record as it stands: for the place that sends a delta before the message is whole. */
  permits(speech: AskSpeech): boolean {
    if (speech.kind === "first" && speech.answers.length > 0 && !speech.answers.every((seq) => this.#firsts.has(seq))) {
      return false;
    }
    return this.#state === undefined || speech.answers.length === 0 || judge(this.#state, speech).ok;
  }

  /**
   * Commits the message with `write` unless the record holds it back, and keeps a first line as the ask's. Returns undefined, having written nothing, for a message
   * that was dropped. A first line is kept before it is written, and given back when the write fails, so a crash between the two never lets a second one through.
   */
  async commit<T>(speech: AskSpeech, write: () => Promise<T>): Promise<T | undefined> {
    await this.load();
    // The backstop of the one-reply rule: a first line the plan did not stand behind is never written.
    if (speech.kind === "first" && speech.answers.length > 0 && !speech.answers.every((seq) => this.#firsts.has(seq))) {
      this.#options.dropped?.({ kind: speech.kind, why: "first_unplanned" });
      return undefined;
    }
    if (this.#state !== undefined && speech.answers.length > 0) {
      const verdict = judge(this.#state, speech);
      if (!verdict.ok) {
        this.#options.dropped?.({ kind: speech.kind, why: verdict.why });
        return undefined;
      }
    }
    // The first line is the ask's before it is sent: a crash between the two leaves the ask with a line it may not have said, never one that lets a second through.
    const marked = speech.kind === "first" && speech.answers.length > 0 ? await this.#mark(speech) : [];
    try {
      return await write();
    } catch (error) {
      if (marked.length > 0) {
        await this.#unmark(marked, speech.messageId);
      }
      throw error;
    }
  }

  async #mark(speech: AskSpeech): Promise<readonly number[]> {
    const marked: number[] = [];
    await this.#edit((state) => {
      for (const seq of speech.answers) {
        const entry = entryOf(state, seq);
        if (entry.first === undefined) {
          entry.first = speech.messageId;
          marked.push(seq);
        }
      }
      return marked.length > 0;
    });
    return marked;
  }

  /** A first line that was not written is not the ask's. */
  async #unmark(seqs: readonly number[], messageId: string): Promise<void> {
    await this.#edit((state) => {
      let changed = false;
      for (const seq of seqs) {
        const entry = state.asks[String(seq)];
        if (entry !== undefined && entry.first === messageId) {
          const { first: _given, ...rest } = entry;
          state.asks[String(seq)] = rest;
          changed = true;
        }
      }
      return changed;
    });
  }
}

/** Keeps the newest `ASKS_KEPT` asks and links. */
function prune(state: AskState): void {
  const seqs = Object.keys(state.asks).sort((a, b) => Number(a) - Number(b));
  for (const seq of seqs.slice(0, Math.max(0, seqs.length - ASKS_KEPT))) {
    delete state.asks[seq];
  }
  const links = Object.keys(state.chain);
  for (const turn of links.slice(0, Math.max(0, links.length - ASKS_KEPT))) {
    delete state.chain[turn];
  }
}
