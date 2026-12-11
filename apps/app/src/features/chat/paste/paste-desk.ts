/**
 * What the composer does with a send that may be a dump of facts from another AI app: ask, bring it in, and take it out again.
 *
 *   const taken = pasteDesk.take(text);          // "message": send it as usual. "kept": handled here, nothing is sent. "busy": put it back
 *   pasteDesk.addToMepedia() / sendAsMessage()   // the strip's two buttons, for an `ask`
 *   pasteDesk.undo(id)                           // the import bubble's "Not facts? Send it as a message" (a connection without sources only)
 *
 * - A dump is never a chat message and never reaches the model: `import` brings it in as facts (a task where the connection takes tasks,
 *   rule 297) and the chat shows a bubble of counts alone; `ask` holds it in a strip over the composer until the person chooses; only
 *   "Send as a message" and the bubble's undo send the words, and then as the plain message they would have been.
 * - The words are held in memory, here, and only as long as a choice can still be made: for an ask, until it is answered or dropped; for
 *   an import, 10 minutes from the paste (`UNDO_MS`), or until the undo is done. They are never written to disk or a log.
 * - The bubble is drawn on every device from the import's run (`seeRuns`): a device that did not paste has the batch and a count, not the
 *   words, and so no undo. A connection below the minor that added import tasks sends a plain import that this device files itself, and has
 *   no run: its bubble is this device's alone and goes with the app.
 * - Which app it came from is what the person did here (the Import card's app, or the one last opened in the last 30 minutes), else "another
 *   app". Nothing is read out of the words to tell.
 *
 * - On a connection that takes a paste as a source (client protocol, rules 447 to 466) the desk only decides: `import` is `sure`, the strip's
 *   "Add to Mepedia" is `asked`, and the paste goes to `asSource` (./import-desk), which sends it whole; your Sylo reads it itself, there is no
 *   batch of lines, no undo and no words held here. The paths below are for a connection that does not take it.
 *
 * Ports stand in for the live chat and the import engine, so the desk is tested without either.
 */

import { plural, t } from "@lingui/core/macro";
import type { SourceRecognition } from "@sylo/protocol/client/frames";
import { pasteLineCount, pasteProblem } from "@sylo/protocol/client/imports";

import type { ImportFrom } from "../../mepedia/assistants";
import { readImport } from "../../mepedia/noted/import-lines";
import type { ImportReading } from "../../mepedia/noted/source";
import { classifyPaste, type PasteContext } from "./memory-paste";

/** How long the bubble offers "Not facts? Send it as a message", from the paste. */
export const UNDO_MS = 10 * 60_000;
/** The most bubbles kept: a long session of pastes keeps the newest. */
const MOST_BUBBLES = 30;

export type Ask = { readonly count: number; readonly from: ImportFrom };

export type Bubble = {
  /** `paste-<batch>`: the transcript row's id, the same on every device. */
  readonly id: string;
  readonly batch: string;
  readonly from: ImportFrom;
  /** How many facts, or null while a device that did not paste has not yet heard. */
  readonly count: number | null;
  readonly at: number;
  readonly thread: string | null;
  /** Until when "Not facts?" is offered (this device pasted it, and holds the words), else null. */
  readonly undoUntil: number | null;
  readonly phase: "in" | "undoing" | "failed";
};

export type DeskState = {
  readonly ask: Ask | null;
  /** A word for the strip when the import could not start: another is going, or the connection is down. */
  readonly note: string | null;
  readonly bubbles: readonly Bubble[];
};

export type DeskPorts = {
  now(): number;
  /** The chat on screen: null for the main chat. */
  thread(): string | null;
  /** Starts the import; the batch it comes in as, or undefined when nothing was started (another import is going, or the connection is down). */
  bringIn(reading: ImportReading, from: ImportFrom): string | undefined;
  /** Takes the import out again; `done` is told whether it went. */
  undoImport(batch: string, done: (went: boolean) => void): void;
  /** Sends words as the person's own message, in the chat on screen. */
  send(text: string): void;
  /** What the conversation and the phone say of a reply being on its way. */
  context(): { importCardShown: boolean; assistantOpenedAt?: number; assistant?: ImportFrom };
  /** Where a paste goes as a source, on a connection that takes it; absent where nothing does. */
  asSource?: {
    takes(): boolean;
    start(text: string, from: ImportFrom, recognised: SourceRecognition): "taken" | "message" | "busy";
  };
};

/** What `take` did with the words. */
export type Taken = { kind: "message" } | { kind: "kept" } | { kind: "busy" };

const EMPTY: DeskState = { ask: null, note: null, bubbles: [] };
export const busyNote = () => t`Couldn’t start that import just now. Try again in a moment.`;

export function pastedWords(bubble: Pick<Bubble, "count" | "from">): string {
  const from = bubble.from === "Another app" ? t`another app` : bubble.from;
  if (bubble.count === null) return t`Pasting facts from ${from}`;
  return plural(bubble.count, { one: `Pasted # fact from ${from}`, other: `Pasted # facts from ${from}` });
}

const FROM_TITLE = /^Adding memories from (ChatGPT|Claude|Gemini|Meta AI|Muse)$/;
const BROUGHT_IN = /^Brought in (\d+) /;

export class PasteDesk {
  readonly #ports: DeskPorts;
  readonly #listeners = new Set<() => void>();
  #state: DeskState = EMPTY;
  /** The words of an ask, and of each import still offering its undo. In memory only. */
  #asked: string | undefined;
  readonly #held = new Map<string, string>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(ports: DeskPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): DeskState => this.#state;

  /** The bubbles that stand in `thread`, oldest first. */
  bubblesIn(thread: string | null): readonly Bubble[] {
    return this.#state.bubbles.filter((bubble) => bubble.thread === thread);
  }

  /** Looks at the words being sent. Only a "message" is the caller's to send. */
  take(text: string): Taken {
    const now = this.#ports.now();
    const seen = this.#ports.context();
    const ctx: PasteContext = {
      now,
      importCardShown: seen.importCardShown,
      ...(seen.assistantOpenedAt === undefined ? {} : { assistantOpenedAt: seen.assistantOpenedAt }),
    };
    const verdict = classifyPaste(text, ctx);
    if (verdict === "message") return { kind: "message" };
    const source = this.#ports.asSource?.takes() === true ? this.#ports.asSource : undefined;
    if (source !== undefined) return this.#takeAsSource(text, verdict, this.#from(seen, now), source);
    const read = readImport(text);
    if (read.kind !== "lines" || read.lines.length === 0) return { kind: "message" };
    const from = this.#from(seen, now);
    if (verdict === "ask") {
      this.#asked = text;
      this.#set({ ask: { count: read.lines.length, from }, note: null });
      return { kind: "kept" };
    }
    return this.#bringIn(text, read, from) ? { kind: "kept" } : { kind: "busy" };
  }

  /** The strip's "Add to Mepedia". */
  addToMepedia(): void {
    const text = this.#asked;
    const ask = this.#state.ask;
    if (text === undefined || ask === null) return;
    const source = this.#ports.asSource?.takes() === true ? this.#ports.asSource : undefined;
    if (source !== undefined) {
      const started = source.start(text, ask.from, "asked");
      if (started === "busy") this.#set({ note: busyNote() });
      else {
        this.#asked = undefined;
        this.#set({ ask: null, note: null });
        if (started === "message") this.#ports.send(text);
      }
      return;
    }
    const read = readImport(text);
    if (read.kind !== "lines") {
      this.dismissAsk();
      return;
    }
    if (this.#bringIn(text, read, ask.from)) {
      this.#asked = undefined;
      this.#set({ ask: null, note: null });
    } else this.#set({ note: busyNote() });
  }

  /** The strip's "Send as a message": the words go as the message they would have been. */
  sendAsMessage(): void {
    const text = this.#asked;
    if (text === undefined) return;
    this.#asked = undefined;
    this.#set({ ask: null, note: null });
    this.#ports.send(text);
  }

  /** The strip's ×: the words are given back, to put in the composer again. */
  dismissAsk(): string | undefined {
    const text = this.#asked;
    this.#asked = undefined;
    if (this.#state.ask !== null || this.#state.note !== null) this.#set({ ask: null, note: null });
    return text;
  }

  /** The bubble's "Not facts? Send it as a message": the import comes out, and then the words are sent. */
  undo(id: string): void {
    const bubble = this.#state.bubbles.find((each) => each.id === id);
    const text = this.#held.get(id);
    if (bubble === undefined || text === undefined || bubble.phase === "undoing") return;
    this.#patch(id, { phase: "undoing" });
    this.#ports.undoImport(bubble.batch, (went) => {
      if (!went) {
        this.#patch(id, { phase: "failed" });
        return;
      }
      this.#let(id);
      this.#set({ bubbles: this.#state.bubbles.filter((each) => each.id !== id) });
      this.#ports.send(text);
    });
  }

  /**
   * The imports the session's runs name (rule 297), as bubbles: this device's own, a count richer as the steps come; another device's, with a
   * count and no words to undo. `readsSource` names the runs that read an import source (the first, and the ones that carry on after a stop), which have a message
   * of their own; a run id is only compared with ids this device already holds, never cut up. Quiet: the mirror that calls it draws what it returns, so nothing is told. True when something changed.
   */
  seeRuns(
    runs: readonly { runId: string; title: string; startedAt: number; thread?: string; kind?: string; steps?: readonly { label: string }[] }[],
    readsSource: (runId: string) => boolean = () => false,
  ): boolean {
    let bubbles = this.#state.bubbles;
    for (const run of runs) {
      if (run.kind !== "import") continue;
      // the run that reads a paste your Sylo made a source of has the message about it for its bubble (./import-desk)
      if (readsSource(run.runId)) continue;
      // this device's own bubble is found by comparing its batch with the run's id (the run of a batch is `import-<batch>`); any other run is its own key
      const own = bubbles.find((each) => run.runId === `import-${each.batch}`);
      const batch = own?.batch ?? run.runId;
      const brought = run.steps?.map((step) => BROUGHT_IN.exec(step.label)?.[1]).findLast((n) => n !== undefined);
      const count = brought === undefined ? null : Number(brought);
      const known = bubbles.find((each) => each.batch === batch);
      if (known === undefined) {
        const from = (FROM_TITLE.exec(run.title)?.[1] ?? "Another app") as ImportFrom;
        const bubble: Bubble = { id: `paste-${batch}`, batch, from, count, at: run.startedAt, thread: run.thread ?? null, undoUntil: null, phase: "in" };
        bubbles = [...bubbles, bubble].slice(-MOST_BUBBLES);
      } else if (known.count === null && count !== null) {
        bubbles = bubbles.map((each) => (each === known ? { ...each, count } : each));
      }
    }
    if (bubbles === this.#state.bubbles) return false;
    this.#state = { ...this.#state, bubbles };
    return true;
  }

  /** Signed out, or another chat linked: nothing held, nothing shown. */
  reset(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.#held.clear();
    this.#asked = undefined;
    this.#set(EMPTY);
  }

  // ───────────────────────────────────────── inside

  /** A connection that takes a paste as a source: `import` goes whole as `sure`, `ask` waits for the person, who then says (`asked`). */
  #takeAsSource(text: string, verdict: "import" | "ask", from: ImportFrom, source: NonNullable<DeskPorts["asSource"]>): Taken {
    const problem = pasteProblem(text);
    if (problem === "empty" || problem === "malformed") return { kind: "message" };
    if (verdict === "ask") {
      this.#asked = text;
      this.#set({ ask: { count: pasteLineCount(text), from }, note: null });
      return { kind: "kept" };
    }
    const started = source.start(text, from, "sure");
    if (started === "message") return { kind: "message" };
    if (started === "busy") {
      this.#set({ note: busyNote() });
      return { kind: "busy" };
    }
    return { kind: "kept" };
  }

  #from(seen: ReturnType<DeskPorts["context"]>, now: number): ImportFrom {
    const opened = seen.assistantOpenedAt;
    const recent = opened !== undefined && now >= opened && now - opened <= 30 * 60_000;
    return recent && seen.assistant !== undefined ? seen.assistant : "Another app";
  }

  #bringIn(text: string, read: Extract<ReturnType<typeof readImport>, { kind: "lines" }>, from: ImportFrom): boolean {
    const batch = this.#ports.bringIn(read, from);
    if (batch === undefined) {
      this.#set({ note: busyNote() });
      return false;
    }
    const at = this.#ports.now();
    const id = `paste-${batch}`;
    const bubble: Bubble = { id, batch, from, count: read.lines.length, at, thread: this.#ports.thread(), undoUntil: at + UNDO_MS, phase: "in" };
    this.#held.set(id, text);
    this.#timers.set(
      id,
      setTimeout(() => this.#expire(id), UNDO_MS),
    );
    const others = this.#state.bubbles.filter((each) => each.id !== id);
    this.#set({ note: null, bubbles: [...others, bubble].slice(-MOST_BUBBLES) });
    return true;
  }

  /** The ten minutes are over: the words are let go, and the bubble stays as counts. */
  #expire(id: string): void {
    this.#let(id);
    this.#patch(id, { undoUntil: null, phase: "in" });
  }

  #let(id: string): void {
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
    this.#held.delete(id);
  }

  #patch(id: string, change: Partial<Bubble>): void {
    this.#set({ bubbles: this.#state.bubbles.map((each) => (each.id === id ? { ...each, ...change } : each)) });
  }

  #set(change: Partial<DeskState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }
}
