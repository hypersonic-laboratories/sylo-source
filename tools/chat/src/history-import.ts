// Bringing in a whole history from the command line (`--import-history`), as the app's Import screen does (client protocol, change `history_import`): the body goes
// through the session's own `importPaste` with `history: true`, in windows of parts a minute apart so no minute holds more than your Sylo takes of them, on a
// connection whose `welcome` settled `history_import`. With `--wait-import` it then follows the import's source until your Sylo has read it or stopped, carrying it on
// (`source_resume`, the person's Carry on) as many times as `--carry-on` says when it stopped for its allowance. What it says at the end is one line of JSON: counts,
// days and fixed words, never a word of the history.
import { HISTORY_PARTS_A_MINUTE, type ListedSource, type SourceOrigin } from "@sylo/protocol/client/frames";
import { splitHistory } from "@sylo/protocol/client/imports";
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import type { FileHistory } from "./history-file.ts";

/** The parts sent at once and how long before the next window, as the app paces a history (its import desk's `HISTORY_WINDOW`). */
export const HISTORY_WINDOW = HISTORY_PARTS_A_MINUTE - 100;
export const HISTORY_WINDOW_MS = 60_000;
/** How often the source is asked for while the import is read, beside the `source` frames your Sylo sends: a frame lost to a reconnect is caught up here. */
export const SOURCE_POLL_MS = 20_000;

/** How a history import stood when the client left it. */
export const IMPORT_ENDS = ["sent", "done", "stopped", "refused", "timeout", "not_sent"] as const;
export type ImportEnd = (typeof IMPORT_ENDS)[number];

/** The one line `--import-history` prints at its end, under the member `history_import`. */
export interface ImportSummary {
  /**
   * `sent`: taken whole, not waited for. `done`: read whole. `stopped`: your Sylo stopped it (`cut`). `refused`: not taken (`cut` is the code). `timeout`: still
   * going as the client left. `not_sent`: the client left before a connection opened, so nothing went.
   */
  readonly state: ImportEnd;
  readonly source?: string;
  /** The person's messages in the body, the conversations they belong to and the parts it went in. */
  readonly messages: number;
  readonly conversations: number;
  readonly parts: number;
  /** As your Sylo's source says them: messages read, facts kept new, facts it already held, and what it dropped. */
  readonly read?: number;
  readonly facts?: number;
  readonly same?: number;
  readonly dropped?: number;
  /** The first and last day your Sylo counted, and how many days have a message. */
  readonly firstDay?: string;
  readonly lastDay?: string;
  readonly days?: number;
  /** Why it stopped or was refused, and why it was waiting as the client left. */
  readonly cut?: string;
  readonly paused?: string;
  /** Where the reading was (`reading`, `merging`, `pages`, `paused`, `done`). */
  readonly phase?: string;
  /** How many times it was carried on. */
  readonly carriedOn: number;
  readonly seconds: number;
}

/** The summary's line, as the client prints it. */
export function summaryLine(summary: ImportSummary): string {
  return JSON.stringify({ history_import: summary });
}

/** The summary in what a client printed, or undefined when it printed none that reads. */
export function summaryIn(output: string): ImportSummary | undefined {
  for (const line of output.split("\n").reverse()) {
    if (!line.startsWith('{"history_import":')) {
      continue;
    }
    try {
      const { history_import: held } = JSON.parse(line) as { history_import?: Partial<ImportSummary> };
      if (
        held !== undefined &&
        (IMPORT_ENDS as readonly unknown[]).includes(held.state) &&
        typeof held.messages === "number" &&
        typeof held.conversations === "number" &&
        typeof held.parts === "number" &&
        typeof held.carriedOn === "number" &&
        typeof held.seconds === "number"
      ) {
        return held as ImportSummary;
      }
    } catch {
      // Not the client's own line.
    }
  }
  return undefined;
}

export interface HistoryImportInput {
  readonly session: ChatSession;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  /** The body and its counts (`historyOfFile`). */
  readonly history: FileHistory;
  /** The body with the other side's answers (`historyOfFile` with `answers`), sent instead on a connection whose server said `history_replies`. */
  readonly answered?: FileHistory;
  /** Whether it waits until your Sylo has read the import, or leaves once the body is taken. */
  readonly shouldWait: boolean;
  /** How many times an import stopped for its allowance is carried on. */
  readonly carryOn: number;
  /** Prints lines for the person. */
  readonly say: (lines: readonly string[]) => void;
  readonly newId?: () => string;
  readonly now?: () => number;
  /** Runs `task` after `ms`, and a way to call it off; the process's timers unless given. */
  readonly later?: (task: () => void, ms: number) => () => void;
}

const startTimer = (task: () => void, ms: number): (() => void) => {
  const timer = setTimeout(task, ms);
  return () => clearTimeout(timer);
};

export class HistoryImport {
  readonly #input: HistoryImportInput;
  readonly #importId: string;
  #parts: number;
  readonly #newId: () => string;
  readonly #now: () => number;
  readonly #later: NonNullable<HistoryImportInput["later"]>;
  readonly #began: number;
  /** `waiting` for an open connection, `sending` parts, `reading` (the source made, its reading followed), `resuming`, `done` or `failed`. */
  #state: "waiting" | "sending" | "reading" | "resuming" | "done" | "failed" = "waiting";
  #problem: string | undefined;
  #end: ImportEnd | undefined;
  #cut: string | undefined;
  /** The next part to send, from 1. */
  #next = 1;
  #received = 0;
  #source: string | undefined;
  #store: string | undefined;
  #latest: ListedSource | undefined;
  #carried = 0;
  /** The body sent: the history, or the one with answers once the server says it takes them. */
  #body: FileHistory;
  #resumeOp: string | undefined;
  /** The source's version as it stood stopped when it was last carried on: a telling no newer than it is that same stop, not a new one. */
  #carriedAt = 0;
  #viewRequest: string | undefined;
  readonly #timers = new Set<() => void>();

  constructor(input: HistoryImportInput) {
    this.#input = input;
    this.#newId = input.newId ?? (() => crypto.randomUUID());
    this.#now = input.now ?? (() => Date.now());
    this.#later = input.later ?? startTimer;
    this.#began = this.#now();
    this.#importId = this.#newId();
    this.#body = input.history;
    this.#parts = splitHistory(input.history.text)?.length ?? 0;
    if (input.history.problem !== undefined || this.#parts === 0) {
      this.#refuse(input.history.problem ?? "too_large", `the history can't be sent (${input.history.problem ?? "too_large"})`);
    }
  }

  get isDone(): boolean {
    return this.#state === "done";
  }

  get problem(): string | undefined {
    return this.#problem;
  }

  /** What it is waiting on, for a timeout's words. */
  get waitingFor(): string {
    switch (this.#state) {
      case "waiting":
        return "your Sylo's connection";
      case "sending":
        return `your Sylo to take the history (${this.#received} of ${this.#parts} parts taken)`;
      case "resuming":
        return "your Sylo to carry the import on";
      default: {
        const history = this.#latest?.extraction?.history;
        return history?.paused === undefined ? "your Sylo to read the history" : `your Sylo to read the history (it waits: ${history.paused})`;
      }
    }
  }

  /** The line to print as the client leaves: how the import stood. */
  get summary(): ImportSummary {
    const { history } = this.#input;
    const extraction = this.#latest?.extraction;
    const read = extraction?.history;
    const end: ImportEnd = this.#end ?? (this.#state === "waiting" ? "not_sent" : "timeout");
    return {
      state: end,
      ...(this.#source === undefined ? {} : { source: this.#source }),
      messages: history.messages,
      conversations: history.conversations,
      parts: this.#parts,
      ...(extraction === undefined ? {} : { facts: extraction.facts, same: extraction.same, dropped: extraction.dropped }),
      ...(read === undefined
        ? {}
        : { read: read.read, firstDay: read.from, lastDay: read.to, days: Math.max(0, (extraction?.chunks ?? 1) - 1), phase: read.phase }),
      ...(this.#cut === undefined ? {} : { cut: this.#cut }),
      ...(read?.paused === undefined || end === "done" ? {} : { paused: read.paused }),
      carriedOn: this.#carried,
      seconds: Math.round((this.#now() - this.#began) / 100) / 10,
    };
  }

  /** Hears a step of the connection: begins once it is open and synced, then follows the parts' answers and the source. */
  heard(step: Step): void {
    for (const event of step.events) {
      this.#event(event);
    }
    const { session } = this.#input;
    if (this.#state === "waiting" && session.isOpen && !session.isSyncing) {
      this.#begin();
    }
  }

  stop(): void {
    for (const cancel of this.#timers) {
      cancel();
    }
    this.#timers.clear();
  }

  #begin(): void {
    const { session, say } = this.#input;
    if (!session.takesHistoryImport) {
      // The connection is open and its welcome did not settle `history_import`: your Sylo there takes no deep import, and nothing is sent.
      this.#refuse("unavailable", "your Sylo doesn't take a history import on this connection (its welcome didn't say history_import)");
      return;
    }
    // A server that said `history_replies` is sent the answers too, where they make a body that can go.
    const answered = this.#input.answered;
    const parts = answered === undefined || answered.problem !== undefined ? undefined : splitHistory(answered.text)?.length;
    if (session.takesHistoryReplies && answered !== undefined && parts !== undefined && parts > 0) {
      this.#body = answered;
      this.#parts = parts;
    }
    const history = this.#body;
    this.#state = "sending";
    say([
      `· bringing in ${history.messages} ${history.messages === 1 ? "message" : "messages"} of ${history.conversations} conversations, in ${this.#parts} parts`,
    ]);
    this.#window();
  }

  /** Sends the next window of parts, and sets the one after it a minute on. */
  #window(): void {
    if (this.#state !== "sending" || this.#next > this.#parts) {
      return;
    }
    const { session, apply } = this.#input;
    const history = this.#body;
    const first = this.#next;
    const count = Math.min(HISTORY_WINDOW, this.#parts - first + 1);
    this.#next = first + count;
    apply(
      session.importPaste(this.#importId, {
        from: history.from as SourceOrigin,
        // The command line says where the file came from, as the app is sure of an export's app.
        recognised: "sure",
        text: history.text,
        history: true,
        window: { first, count },
        ...(this.#store === undefined ? {} : { store: this.#store }),
      }),
    );
    if (this.#next <= this.#parts) {
      this.#after(HISTORY_WINDOW_MS, () => this.#window());
    }
  }

  #after(ms: number, task: () => void): void {
    const cancel = this.#later(() => {
      this.#timers.delete(cancel);
      task();
    }, ms);
    this.#timers.add(cancel);
  }

  #event(event: ChatEvent): void {
    if (this.#state === "done" || this.#state === "failed") {
      return;
    }
    switch (event.kind) {
      case "source_import_result":
        this.#part(event);
        return;
      case "not_sent":
        this.#notSent(event.problem);
        return;
      case "source":
        this.#told(event.source);
        return;
      case "source_view":
        this.#viewed(event);
        return;
      case "note_result":
        this.#resumed(event.opId, event.outcome, event.code);
        return;
      case "welcome":
        this.#connectedAnew();
        return;
      default:
        return;
    }
  }

  /** A connection anew while the import is read: the source is asked for once it has synced, as a frame may have gone with the old one. */
  #connectedAnew(): void {
    if (this.#state === "reading") {
      this.#after(0, () => this.#ask());
    }
  }

  /** The session would not send a part: the body can't go as it is. */
  #notSent(problem: string): void {
    if (this.#state === "sending") {
      this.#refuse(problem, `the history wasn't sent (${problem})`);
    }
  }

  /** A source your Sylo told every connection of: the import's own is read. */
  #told(source: ListedSource): void {
    if (source.source === this.#source) {
      this.#read(source);
    }
  }

  /** The answer to this import's own ask for its source. */
  #viewed(event: Extract<ChatEvent, { readonly kind: "source_view" }>): void {
    if (event.requestId !== this.#viewRequest) {
      return;
    }
    this.#viewRequest = undefined;
    if (event.outcome === "answered" && event.read.source.source === this.#source) {
      this.#store = event.read.store;
      this.#read(event.read.source);
    }
  }

  /** What became of a part: a refusal ends the import; the last part's answer names the source your Sylo made. */
  #part(result: Extract<ChatEvent, { readonly kind: "source_import_result" }>): void {
    if (this.#state !== "sending" || result.import !== this.#importId) {
      return;
    }
    if (result.outcome !== "done") {
      const code = result.outcome === "refused" ? (result.code ?? "refused") : result.outcome;
      this.#refuse(code, `your Sylo didn't take the history (${code})`);
      return;
    }
    this.#received = Math.max(this.#received, result.received ?? 0);
    this.#store = result.store ?? this.#store;
    if (result.source === undefined) {
      return;
    }
    this.#source = result.source;
    this.#input.say([`· your Sylo took the history (source ${result.source})`]);
    if (!this.#input.shouldWait) {
      this.#finish("sent");
      return;
    }
    this.#state = "reading";
    this.#ask();
    this.#poll();
  }

  /** Asks for the source as it stands now, under the store marker the session holds for the sources (the one a read must name). */
  #ask(): void {
    const { session, apply } = this.#input;
    const store = session.sources.store ?? this.#store;
    if (this.#state !== "reading" || this.#source === undefined || store === undefined || !session.isOpen) {
      return;
    }
    this.#viewRequest = this.#newId();
    apply(session.getSource(this.#viewRequest, this.#source, store));
  }

  #poll(): void {
    this.#after(SOURCE_POLL_MS, () => {
      if (this.#state === "reading" || this.#state === "resuming") {
        this.#ask();
        this.#poll();
      }
    });
  }

  /** The source as your Sylo last said it: read whole, stopped, or still going. */
  #read(source: ListedSource): void {
    if (this.#state !== "reading") {
      return;
    }
    // An older telling never replaces a newer one.
    if (this.#latest !== undefined && source.version < this.#latest.version) {
      return;
    }
    this.#latest = source;
    const extraction = source.extraction;
    if (source.state !== "kept") {
      // The words were deleted or the source forgotten from another device: nothing more will be read of it.
      this.#stopped("person");
      return;
    }
    if (extraction === undefined || extraction.state === "reading") {
      return;
    }
    if (extraction.state === "done") {
      this.#finish("done");
      return;
    }
    if (extraction.cut === "spend" && source.version <= this.#carriedAt) {
      // The stop it was already carried on from, told again before the reading moved.
      return;
    }
    if (extraction.cut === "spend" && this.#carried < this.#input.carryOn) {
      this.#carriedAt = source.version;
      this.#carry();
      return;
    }
    this.#stopped(extraction.cut ?? "stopped");
  }

  /** Carry on: a fresh allowance for an import stopped for want of its own, as the person's button asks for. */
  #carry(): void {
    const { session, apply, say } = this.#input;
    // An op names the store marker the session holds, as a screen's does.
    const store = session.notes.store ?? this.#store;
    if (this.#source === undefined || store === undefined) {
      this.#stopped("spend");
      return;
    }
    this.#state = "resuming";
    this.#carried += 1;
    this.#resumeOp = this.#newId();
    say([`· the import stopped for its allowance: carrying it on (${this.#carried} of ${this.#input.carryOn})`]);
    apply(session.resumeSource(this.#resumeOp, store, this.#source));
  }

  #resumed(opId: string, outcome: string, code: string | undefined): void {
    if (opId !== this.#resumeOp || this.#state !== "resuming") {
      return;
    }
    this.#resumeOp = undefined;
    if (outcome === "done") {
      this.#state = "reading";
      return;
    }
    // Refused (`gone`, `busy`, `stale`) or never answered: the import stays stopped for its allowance.
    this.#state = "reading";
    this.#stopped(`spend_${outcome === "refused" ? (code ?? "refused") : outcome}`);
  }

  #stopped(cut: string): void {
    this.#cut = cut;
    this.#end = "stopped";
    this.#fail(`your Sylo stopped reading the history (${cut})`);
  }

  #refuse(code: string, problem: string): void {
    this.#cut = code;
    this.#end = "refused";
    this.#fail(problem);
  }

  #fail(problem: string): void {
    this.#state = "failed";
    this.#problem = problem;
    this.stop();
  }

  #finish(end: ImportEnd): void {
    this.#end = end;
    this.#state = "done";
    this.stop();
  }
}
