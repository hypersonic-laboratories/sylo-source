// A call's transcript as your Sylo keeps it, and how it is kept true to what was actually said.
//
// Two histories exist during a call. The line's assistant keeps one: the callee's words as its speech-to-text heard them, and your Sylo's
// words as its text-to-speech actually said them, which is less than we sent when the callee talked over the end of a sentence (a barge-in).
// Your Sylo keeps its own: the lines it shows the person live, the notes they sent, the keys pressed, the gaps in the recording. Each turn
// request brings the line's history, and `diffTranscript` brings ours in line with it: the callee's new lines are added, a line of ours the
// callee cut short becomes what was said, and a line that was never heard at all is taken back. The line's history is read only for what was
// said; the prompt is always built from ours.

import { type TriggerReason, triggerOf } from "./lines.ts";
import { sameWords, wordKey, wordsOf } from "./text.ts";

/** Who a line is from: the callee, your Sylo, or the person (a note only your Sylo hears). */
export type Speaker = "them" | "sylo" | "you";

/** What a line is: words said on the call, a note from the person, a filler, keys pressed, or a gap in the recording. */
export type LineKind = "said" | "note" | "filler" | "press" | "gap";

export interface CallLine {
  /** The line's number in this call, from 1, in the order lines were made; never reused. */
  readonly id: number;
  readonly speaker: Speaker;
  readonly kind: LineKind;
  readonly text: string;
  /** When it was said, in ms from the call's answer. */
  readonly at: number;
  /** False while your Sylo's line is still being spoken (streamed), true once it is whole. */
  readonly final: boolean;
}

/** One message of the line's history, read from a turn request: who it is from and its words. */
export interface HistoryMessage {
  readonly role: "system" | "developer" | "user" | "assistant" | "tool";
  readonly text: string;
  /** For a system or developer message that is one of our triggers: its reason. */
  readonly trigger?: TriggerReason;
}

/** A history message as `readTurnRequest` makes it, with the trigger read from a system or developer message only (the callee can't make one). */
export function historyMessage(role: HistoryMessage["role"], text: string): HistoryMessage {
  const trigger = role === "system" || role === "developer" ? triggerOf(text) : undefined;
  return trigger === undefined ? { role, text } : { role, text, trigger };
}

/** What `diffTranscript` changed, and the transcript after it. */
export interface TranscriptDiff {
  /** Lines the line's history has and ours didn't: the callee's new words, or words of ours we hadn't kept. */
  readonly added: readonly CallLine[];
  /** Lines of ours whose words were not what was said: they now hold what was. */
  readonly revised: readonly CallLine[];
  /** Lines of ours that were never heard, by id: taken out of the transcript. */
  readonly unsaid: readonly number[];
  /** The transcript after the changes, in order. */
  readonly lines: readonly CallLine[];
}

export interface DiffOptions {
  /** When the lines added are said to have been said, in ms from the answer: the request's time, since the history carries none. */
  readonly at: number;
}

type Side = "them" | "sylo";

interface OurRun {
  readonly side: Side;
  readonly lines: readonly CallLine[];
}

interface TheirRun {
  readonly side: Side;
  readonly texts: readonly string[];
}

/** Lines that carry words said on the call, by the callee or your Sylo: the ones the line's history can confirm. */
function spoken(line: CallLine): boolean {
  return (line.kind === "said" || line.kind === "filler") && line.speaker !== "you";
}

function runs<T>(items: readonly T[], sideOf: (item: T) => Side): { readonly side: Side; readonly items: readonly T[] }[] {
  const out: { side: Side; items: T[] }[] = [];
  for (const item of items) {
    const side = sideOf(item);
    const last = out.at(-1);
    if (last?.side === side) {
      last.items.push(item);
    } else {
      out.push({ side, items: [item] });
    }
  }
  return out;
}

/**
 * Brings our transcript in line with the line's history (see the file's comment). Ours and theirs are both read as runs of one side's words,
 * matched in order. In a run of the callee's, each of their messages is one line: a line whose words differ takes theirs, and messages past
 * ours are added. In a run of your Sylo's, our lines are walked word by word against what was said: a line said whole stays, the line where the
 * words stop matching becomes the words actually said, and the lines after it are taken back. A run of ours with no run of theirs at its place
 * was never heard; a run of theirs with none of ours is added. Notes, keys pressed and gaps aren't in the line's history and stay as they were.
 */
export function diffTranscript(ours: readonly CallLine[], history: readonly HistoryMessage[], options: DiffOptions): TranscriptDiff {
  const said = history.filter((message) => (message.role === "user" || message.role === "assistant") && message.text.trim() !== "");
  const theirRuns: TheirRun[] = runs(said, (message) => (message.role === "user" ? "them" : "sylo")).map((run) => ({
    side: run.side,
    texts: run.items.map((message) => message.text.trim()),
  }));
  const ourRuns: OurRun[] = runs(ours.filter(spoken), (line) => (line.speaker === "them" ? "them" : "sylo")).map((run) => ({
    side: run.side,
    lines: run.items,
  }));
  const diff = new Reconciliation(ours, options.at);
  let mine = 0;
  let theirs = 0;
  while (mine < ourRuns.length || theirs < theirRuns.length) {
    const our = ourRuns[mine];
    const their = theirRuns[theirs];
    if (our !== undefined && their !== undefined && our.side === their.side) {
      diff.matched(our, their);
      mine += 1;
      theirs += 1;
    } else if (our !== undefined && (their === undefined || our.side === "sylo")) {
      diff.oursAlone(our);
      mine += 1;
    } else if (their !== undefined) {
      diff.theirsAlone(their);
      theirs += 1;
    }
  }
  return diff.result();
}

/** The changes one diff makes, gathered as the runs are walked. */
class Reconciliation {
  readonly #ours: readonly CallLine[];
  readonly #at: number;
  #nextId: number;
  readonly added: CallLine[] = [];
  readonly revised = new Map<number, CallLine>();
  readonly unsaid = new Set<number>();
  // Lines added go right after the last line of ours already matched (0: before everything), so the transcript keeps the call's order.
  readonly #insertions = new Map<number, CallLine[]>();
  #anchor = 0;

  constructor(ours: readonly CallLine[], at: number) {
    this.#ours = ours;
    this.#at = at;
    this.#nextId = ours.reduce((max, line) => Math.max(max, line.id), 0) + 1;
  }

  add(side: Side, text: string): void {
    const line: CallLine = { id: this.#nextId++, speaker: side, kind: "said", text, at: this.#at, final: true };
    this.added.push(line);
    const list = this.#insertions.get(this.#anchor) ?? [];
    list.push(line);
    this.#insertions.set(this.#anchor, list);
  }

  /** A run of ours and a run of theirs at the same place, of the same side. */
  matched(our: OurRun, their: TheirRun): void {
    this.#anchor = our.lines.at(-1)?.id ?? this.#anchor;
    if (our.side === "them") {
      matchCallee(our.lines, their.texts, this);
    } else {
      matchSylo(our.lines, their.texts.join(" "), this);
    }
  }

  /**
   * A run of ours the line's history has nothing for at its place. Your Sylo's words there were never heard. The callee's stay as they were:
   * the line's history is not trusted to take back what the callee said.
   */
  oursAlone(our: OurRun): void {
    if (our.side === "sylo") {
      for (const line of our.lines) {
        this.unsaid.add(line.id);
      }
    } else {
      this.#anchor = our.lines.at(-1)?.id ?? this.#anchor;
    }
  }

  /** A run of theirs we hold nothing for: added. */
  theirsAlone(their: TheirRun): void {
    for (const text of their.texts) {
      this.add(their.side, text);
    }
  }

  result(): TranscriptDiff {
    const lines: CallLine[] = [...(this.#insertions.get(0) ?? [])];
    for (const line of this.#ours) {
      if (!this.unsaid.has(line.id)) {
        lines.push(this.revised.get(line.id) ?? line);
      }
      lines.push(...(this.#insertions.get(line.id) ?? []));
    }
    return { added: this.added, revised: [...this.revised.values()], unsaid: [...this.unsaid], lines };
  }
}

function matchCallee(lines: readonly CallLine[], texts: readonly string[], diff: Reconciliation): void {
  texts.forEach((text, index) => {
    const line = lines[index];
    if (line === undefined) {
      diff.add("them", text);
    } else if (!sameWords(line.text, text)) {
      diff.revised.set(line.id, { ...line, text, final: true });
    }
  });
}

/** Walks our lines of one run of your Sylo's against the words actually said (see `diffTranscript`). */
function matchSylo(lines: readonly CallLine[], saidText: string, diff: Reconciliation): void {
  const { revised, unsaid } = diff;
  const words = wordsOf(saidText);
  let at = 0;
  let cut = false;
  let lastKept: CallLine | undefined;
  for (const line of lines) {
    const own = wordsOf(line.text);
    if (cut || at >= words.length) {
      unsaid.add(line.id);
      continue;
    }
    const whole = own.every((word, index) => wordKey(word) === wordKey(words[at + index] ?? ""));
    if (whole) {
      at += own.length;
      lastKept = line;
      if (!line.final) {
        revised.set(line.id, { ...line, final: true });
      }
      continue;
    }
    // The words stop matching in this line: it becomes what was said from here on, and nothing after it was heard.
    const text = words.slice(at).join(" ");
    revised.set(line.id, { ...line, text, final: true });
    at = words.length;
    cut = true;
  }
  // More was said than we kept (the line read a number out its own way, say): the last line we kept carries the rest.
  if (at < words.length && lastKept !== undefined) {
    const held = revised.get(lastKept.id) ?? lastKept;
    revised.set(lastKept.id, { ...held, text: `${held.text} ${words.slice(at).join(" ")}`, final: true });
  }
}

/**
 * Cuts your Sylo's streamed words into clauses as they come, so each finished clause can be shown as a line while the rest is still being said.
 * A clause ends at `.`, `!`, `?` or `;` followed by a space, or at a line break; `flush` gives what is left when the answer ends.
 */
export class ClauseSplitter {
  #held = "";

  /** Adds streamed text; returns the clauses it finished, trimmed, in order. */
  push(delta: string): string[] {
    this.#held += delta;
    const out: string[] = [];
    for (;;) {
      const match = this.#held.match(/[.!?;](?=\s)|\n/u);
      if (match?.index === undefined) {
        break;
      }
      const end = match.index + match[0].length;
      const clause = this.#held.slice(0, end).trim();
      this.#held = this.#held.slice(end);
      if (clause !== "") {
        out.push(clause);
      }
    }
    return out;
  }

  /** What is left, trimmed; undefined when nothing is. */
  flush(): string | undefined {
    const rest = this.#held.trim();
    this.#held = "";
    return rest === "" ? undefined : rest;
  }
}
