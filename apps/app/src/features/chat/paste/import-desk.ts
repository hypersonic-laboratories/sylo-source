/**
 * A paste on its way to your Sylo as a source (client protocol, rules 447 to 466), as this device sees it until your Sylo's own message about it
 * is in the thread: the parts going, the refusal in words, or the source made.
 *
 *   const desk = new ImportDesk(ports);
 *   desk.start(text, "claude", "sure", "chat");   // "message": nothing here to bring in. "busy": nothing was sent, put it back
 *   desk.hear(result);                            // each `source_import_result` of `onSources`
 *   desk.getState().imports                       // what to draw: the bubble in a chat, the progress on the Import screen
 *
 * - The words are handed to the session, which holds them as parts until each is answered, and are kept here only while a try again could still be
 *   offered (a refusal that a moment may mend); once the source is made, or the person lets the refusal go, nothing is held. Never written down.
 * - The row of the import message, once it comes, has the id `p:<import>` (its `clientMessageId` is the import); a bubble made here has the same
 *   id, so the live row replaces it and nothing shows twice.
 * - A deep import's history (`full`) goes the same way, as a body of up to 16 MiB in up to 1,200 parts (`history: true`, where the connection said
 *   `history_import`), sent in windows of parts so no minute holds more than your Sylo takes of them; "older" when the connection can't take it. Where
 *   the connection also said `history_replies`, the body with the other side's answers goes instead, and a try again sends the body it started with.
 */
import { HISTORY_PARTS_A_MINUTE, type SourceOrigin, type SourceRecognition } from "@sylo/protocol/client/frames";
import { historyProblem, importMessageText, pasteLineCount, pasteProblem, splitHistory, splitPaste } from "@sylo/protocol/client/imports";

import { bubbleText, canTryAgain, type Holding } from "./import-words";

/** The most imports kept in view: a long session keeps the newest. */
const MOST = 30;

export type Surface = "chat" | "screen";

export type LocalImport = {
  readonly importId: string;
  /** The transcript row's id: the one your Sylo's message about this import will have. */
  readonly id: string;
  readonly surface: Surface;
  /** The chat it was pasted in: null for the main chat. */
  readonly thread: string | null;
  readonly at: number;
  readonly from: SourceOrigin;
  readonly lines: number;
  readonly parts: number;
  readonly received: number;
  readonly status: "sending" | "refused" | "made";
  /** Why it was turned away, or `offline` and `unknown` when no answer came. */
  readonly code?: string;
  /** A history import this Sylo still holds when this one was turned away: why it says one at a time. */
  readonly holding?: Holding | undefined;
  readonly source?: string;
  /** Whether the paste is still held for a try again. */
  readonly again: boolean;
  /** It is the person's whole history from an app (a full export, read on this device), not a paste: the Import screen words it so. */
  readonly full?: true;
};

export type ImportState = { readonly imports: readonly LocalImport[] };

/** What the session tells of a part (rule 450). */
export type PartResult = {
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
  readonly import?: string;
  readonly part?: number;
  readonly received?: number;
  readonly source?: string;
};

export type ImportPorts = {
  now(): number;
  newId(): string;
  /** The chat on screen: null for the main chat. */
  thread(): string | null;
  /** Whether the connection takes a paste as a source. */
  takes(): boolean;
  /** Whether the connection takes a deep import's history as a source (it said `history_import`). */
  takesHistory?(): boolean;
  /** Whether a history's lines may carry the other side's answers on the connection (it said `history_replies`). */
  takesHistoryReplies?(): boolean;
  /** A history import still held (paused, or stopped until Carry on), if there is one. */
  holding?(): Holding | undefined;
  /** Whether a connection is on its way back: there is one, and it has not had its welcome yet (the phone was away, at the file chooser, say). */
  connecting(): boolean;
  /** Lets `ms` pass. */
  wait(ms: number): Promise<void>;
  /** Hands the paste to the session as `importId`; false when it would send nothing. A history sends the parts of `window` only. */
  send(
    importId: string,
    paste: {
      from: SourceOrigin;
      recognised: SourceRecognition;
      text: string;
      history?: true;
      window?: { first: number; count: number };
    },
  ): boolean;
  /** A step of an import, for the app's own log: a code and counts, never the words. */
  step?(step: string, counts: Readonly<Record<string, number | string>>): void;
};

const EMPTY: ImportState = { imports: [] };

/** How long a connection on its way back is waited for before a paste, and how often it is looked at. */
const READY_MS = 10_000;
const READY_STEP_MS = 250;

/** The parts of a history sent at once, and how long before the next: your Sylo takes `HISTORY_PARTS_A_MINUTE` a minute, and the window leaves room under it. */
export const HISTORY_WINDOW = HISTORY_PARTS_A_MINUTE - 100;
export const HISTORY_WINDOW_MS = 60_000;

export const rowIdOf = (importId: string): string => `p:${importId}`;

/** The fixed words of the message your Sylo writes for this import (rule 453), for a chat that is not the one it lands in. */
export const madeWords = (each: Pick<LocalImport, "from" | "lines"> & { readonly full?: true }): string =>
  bubbleText(importMessageText(each.from, each.lines), each.full === true ? "history" : each.from === "file" ? "file" : "paste");

export class ImportDesk {
  readonly #ports: ImportPorts;
  readonly #listeners = new Set<() => void>();
  #state: ImportState = EMPTY;
  /** The words of a paste a refusal may be tried again for; in memory only. */
  readonly #held = new Map<string, { text: string; recognised: SourceRecognition; history: boolean }>();
  /** Which sending of a history is the current one for each import: a window waiting stops when a newer sending (a try again) took over. */
  readonly #runs = new Map<string, number>();

  constructor(ports: ImportPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): ImportState => this.#state;

  /** Whether the connection takes a paste as a source (a history: as a history): where it does not, a paste goes the way it did before. */
  takes(history = false): boolean {
    return history ? this.#ports.takesHistory?.() === true : this.#ports.takes();
  }

  /** Whether a history's lines may carry the other side's answers on the connection (it said `history_replies`): only then are they read and sent. */
  takesAnswers(): boolean {
    return this.#ports.takesHistoryReplies?.() === true;
  }

  /**
   * What the connection comes to for a paste about to be brought in. A connection that is not open yet (the app has just come back from the file
   * chooser, and its socket with it) is waited for, up to `READY_MS`: `takes` once it is open at the minor that takes pastes, `older` when there is
   * none to wait for or it is open and does not take them (the caller brings the lines in as it did before), `away` when it never came back, which
   * is no reason to bring them in line by line and report the device as not connected. For a history, "older" is a connection that is open and did
   * not say `history_import`.
   */
  async ready(history = false): Promise<"takes" | "older" | "away"> {
    for (let waited = 0; waited < READY_MS && !this.takes(history) && this.#ports.connecting(); waited += READY_STEP_MS) {
      await this.#ports.wait(READY_STEP_MS);
    }
    if (this.takes(history)) return "takes";
    return this.#ports.connecting() ? "away" : "older";
  }

  /** The imports that stand in the chat `thread`, oldest first. */
  inChat(thread: string | null): readonly LocalImport[] {
    return this.#state.imports.filter((each) => each.surface === "chat" && each.thread === thread);
  }

  /** The newest import started from the Import screen. */
  onScreen(): LocalImport | undefined {
    return this.#state.imports.findLast((each) => each.surface === "screen");
  }

  /**
   * Brings `text` in. `taken`: it is on its way, or turned away in words (too large), either of which the imports then show. `message`: it is no
   * paste (nothing in it, or not text), and the caller does with it what it did before. `busy`: the session would send nothing, and the words are the
   * caller's still.
   */
  start(text: string, from: SourceOrigin, recognised: SourceRecognition, surface: Surface): "taken" | "message" | "busy" {
    const started = this.#begin(text, from, recognised, surface, false);
    return started === "older" ? "busy" : started;
  }

  /**
   * Brings in a deep import's history body (`historyOf`) from the Import screen, as a source of its own kind: as `start`, and `older` when the connection
   * did not say `history_import` (nothing was sent). `answered` is the same body with the other side's answers, sent instead where the connection said
   * `history_replies` and it is a body that can go; the body chosen is the one held for a try again.
   */
  startHistory(text: string, from: SourceOrigin, recognised: SourceRecognition, answered?: string): "taken" | "message" | "busy" | "older" {
    const withAnswers = answered !== undefined && this.#ports.takesHistoryReplies?.() === true && (splitHistory(answered)?.length ?? 0) > 0;
    return this.#begin(withAnswers ? answered : text, from, recognised, "screen", true);
  }

  #begin(text: string, from: SourceOrigin, recognised: SourceRecognition, surface: Surface, full: boolean): "taken" | "message" | "busy" | "older" {
    const problem = full ? historyProblem(text) : pasteProblem(text);
    if (problem === "empty" || problem === "malformed") return "message";
    if (full && !this.takes(true)) return "older";
    const importId = this.#ports.newId();
    const entry: LocalImport = {
      importId,
      id: rowIdOf(importId),
      surface,
      thread: surface === "chat" ? this.#ports.thread() : null,
      at: this.#ports.now(),
      from,
      // a history's first line is its header, not a message
      lines: full ? Math.max(1, pasteLineCount(text) - 1) : pasteLineCount(text),
      parts: (full ? splitHistory(text) : splitPaste(text))?.length ?? 1,
      received: 0,
      status: "sending",
      again: false,
      ...(full ? { full: true as const } : {}),
    };
    if (problem === "too_large") {
      this.#add({ ...entry, status: "refused", code: "too_large" });
      this.#ports.step?.("refused", { code: "too_large", lines: entry.lines, parts: entry.parts });
      return "taken";
    }
    this.#held.set(importId, { text, recognised, history: full });
    this.#add(entry);
    if (!this.#dispatch(entry, text, recognised, full)) {
      this.#held.delete(importId);
      this.#drop(importId);
      this.#ports.step?.("busy", { lines: entry.lines, parts: entry.parts });
      return "busy";
    }
    this.#ports.step?.("start", { lines: entry.lines, parts: entry.parts, surface });
    return "taken";
  }

  /** What became of a part this device sent. A refusal stays: later parts' answers do not mend it. */
  hear(result: PartResult): void {
    const importId = result.import;
    const entry = importId === undefined ? undefined : this.#find(importId);
    if (entry === undefined || entry.status === "made") return;
    if (result.outcome === "done") {
      const received = Math.max(entry.received, result.received ?? 0);
      this.#ports.step?.(result.source === undefined ? "part_done" : "made", { received, parts: entry.parts });
      if (result.source !== undefined) {
        this.#held.delete(entry.importId);
        this.#patch(entry.importId, { status: "made", received, source: result.source, again: false });
      } else if (entry.status === "sending") this.#patch(entry.importId, { received });
      return;
    }
    if (entry.status === "refused") return;
    const code = result.outcome === "refused" ? (result.code ?? "refused") : result.outcome;
    this.#ports.step?.("refused", { code, received: entry.received, parts: entry.parts });
    this.#refuse(entry.importId, code);
  }

  /** "Try again": the same paste under the same import, so the parts your Sylo already holds are not asked for twice (rule 449). */
  again(importId: string): void {
    const entry = this.#find(importId);
    const held = this.#held.get(importId);
    if (entry === undefined || held === undefined || entry.status !== "refused") return;
    this.#ports.step?.("again", { parts: entry.parts });
    this.#patch(importId, { status: "sending", received: 0, again: false });
    // the session hears the answer it needs from here; a send that cannot go is the refusal it was
    if (!this.#dispatch(entry, held.text, held.recognised, held.history)) this.#refuse(importId, "offline");
  }

  /** The person lets an import go from view: its words with it. */
  dismiss(importId: string): void {
    this.#held.delete(importId);
    this.#runs.delete(importId);
    this.#drop(importId);
  }

  /** The chats' rows now hold your Sylo's own message for these imports: a main-chat bubble made here has done its work. Quiet: the caller draws. */
  settle(rows: ReadonlySet<string>): boolean {
    const keep = this.#state.imports.filter((each) => !(each.status === "made" && each.surface === "chat" && each.thread === null && rows.has(each.id)));
    if (keep.length === this.#state.imports.length) return false;
    this.#state = { imports: keep };
    return true;
  }

  /** Signed out, or another chat linked: nothing held, nothing shown. */
  reset(): void {
    this.#held.clear();
    this.#runs.clear();
    this.#set(EMPTY);
  }

  // ───────────────────────────────────────── inside

  #find(importId: string): LocalImport | undefined {
    return this.#state.imports.find((each) => each.importId === importId);
  }

  /** Sends the paste, or a history's first window of parts and the rest after it, a window a minute. False when the first send would send nothing. */
  #dispatch(entry: LocalImport, text: string, recognised: SourceRecognition, history: boolean): boolean {
    const base = { from: entry.from, recognised, text };
    if (!history) return this.#ports.send(entry.importId, base);
    const run = (this.#runs.get(entry.importId) ?? 0) + 1;
    this.#runs.set(entry.importId, run);
    const count = Math.min(HISTORY_WINDOW, entry.parts);
    if (!this.#ports.send(entry.importId, { ...base, history: true, window: { first: 1, count } })) return false;
    if (count < entry.parts) void this.#windows(entry.importId, run, base, count + 1, entry.parts);
    return true;
  }

  /** The windows of a history after the first, each a minute after the one before, until the last part or until the import is refused, let go or sent again. */
  async #windows(
    importId: string,
    run: number,
    base: { from: SourceOrigin; recognised: SourceRecognition; text: string },
    from: number,
    parts: number,
  ): Promise<void> {
    for (let first = from; first <= parts; ) {
      await this.#ports.wait(HISTORY_WINDOW_MS);
      const entry = this.#find(importId);
      if (entry?.status !== "sending" || this.#runs.get(importId) !== run) return;
      const count = Math.min(HISTORY_WINDOW, parts - first + 1);
      if (!this.#ports.send(importId, { ...base, history: true, window: { first, count } })) {
        this.#refuse(importId, "offline");
        return;
      }
      first += count;
    }
  }

  #refuse(importId: string, code: string): void {
    const again = canTryAgain(code) && this.#held.has(importId);
    if (!again) this.#held.delete(importId);
    const holding = code === "busy" || code === "too_many" ? this.#ports.holding?.() : undefined;
    this.#patch(importId, { status: "refused", code, again, holding });
  }

  #add(entry: LocalImport): void {
    this.#set({ imports: [...this.#state.imports, entry].slice(-MOST) });
  }

  #drop(importId: string): void {
    this.#set({ imports: this.#state.imports.filter((each) => each.importId !== importId) });
  }

  #patch(importId: string, change: Partial<LocalImport>): void {
    this.#set({ imports: this.#state.imports.map((each) => (each.importId === importId ? { ...each, ...change } : each)) });
  }

  #set(state: ImportState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}
