// What the Journal's items are written from: the record of a conversation, of a task, and of a whole day, as turns (client protocol, rule 1046). A turn is
// what the person wrote, the work done that the reply names, and the reply, in the order they happened. Read from the object's own transcript and runs with
// the keys held; a card's answer, an import, a quick reply and an empty message are not turns, and a helper's work is the task it works for's.
import { isChipsText } from "@sylo/loop/chips";
import type { RecordTurn } from "@sylo/loop/journal-items";
import { type Committed, type Run, type SyloMessage, theirWords } from "@sylo/loop/store";
import { chatSource, LEGACY_SOURCE, sourceOrLegacy, type WorkSource, withRun } from "@sylo/protocol/client/work-source";
import type { ItemsHost } from "./journal-items-host.ts";

/** The most messages one read of a conversation opens, and one day's pass. */
const READ_MESSAGES = 600;
const DAY_MESSAGES = 1_500;
/** A window around a day's UTC midnight that holds every instant of the local day in any time zone. */
const WINDOW_BEFORE_MS = 14 * 3_600_000;
const WINDOW_AFTER_MS = 36 * 3_600_000;
/** The most steps of a task its record shows a call. */
const MAX_STEPS = 12;

type Reading = Pick<ItemsHost, "transcript" | "runs" | "threadTitle" | "when" | "dayOf" | "outsideOf">;

interface Draft {
  readonly at: number;
  readonly label: string;
  readonly unit: string;
  source: WorkSource;
  person: string;
  readonly work: string[];
  reply: string;
  /** The numbers of the messages the turn is made of. */
  readonly seqs: number[];
  /** When the turn's last message was made. */
  until: number;
}

/** The key of a conversation's unit. */
export function chatKey(thread: string | undefined): string {
  return `chat:${thread ?? "main"}`;
}

/** The key of the unit of work a source names, for items to be made once and updated: the conversation, a task, a Remote session or an app's call. */
export function unitKeyOf(source: WorkSource): string {
  const s = sourceOrLegacy(source);
  if (s.run !== undefined && s.app !== "routine") {
    return `run:${s.run}`;
  }
  switch (s.app) {
    case "chat":
      return chatKey(s.thread);
    case "remote":
      return `remote:${s.computer ?? ""}:${s.session ?? ""}`;
    case "routine":
      return `routine:${s.routine ?? ""}:${s.run ?? ""}`;
    default:
      return `${s.app}:${s.session ?? s.run ?? ""}`;
  }
}

// The turns being made, one open turn for each thread: the next message of the person's starts a new turn only once the last was answered.
class Drafts {
  readonly list: Draft[] = [];
  readonly #open = new Map<string, Draft>();

  person(thread: string | undefined, draft: Draft): void {
    const open = this.#open.get(thread ?? "");
    if (open !== undefined && open.reply === "") {
      open.person = `${open.person}\n${draft.person}`;
      open.source = draft.source;
      open.seqs.push(...draft.seqs);
      open.until = Math.max(open.until, draft.until);
      return;
    }
    this.#open.set(thread ?? "", draft);
    this.list.push(draft);
  }

  openFor(thread: string | undefined): Draft | undefined {
    return this.#open.get(thread ?? "");
  }
}

/** Whether a task is an import (a history, a paste or a filing all open their run with the import source): the pass never reads one. */
function isImportRun(run: Run): boolean {
  return run.source?.app === "import";
}

export class RecordReader {
  readonly #host: Reading;

  constructor(host: Reading) {
    this.#host = host;
  }

  /** The turns of a conversation after the message numbered `after`, oldest first, and how far its messages were read. */
  async chatTurns(thread: string | undefined, after: number): Promise<{ readonly turns: RecordTurn[]; readonly through: number; readonly seq: number }> {
    const messages = (await this.#host.transcript.latest(after, READ_MESSAGES)).filter((message) => message.thread === thread);
    const turns = await this.#turnsOf(messages, chatKey(thread), 1);
    const through = messages.reduce((top, message) => Math.max(top, message.seq), after);
    const seq = turns.reduce((top, turn) => Math.max(top, turn.source?.seq ?? 0), 0);
    return { turns, through, seq };
  }

  /** A task as a turn: its brief as what was asked, its steps as the work, and how it ended as the reply. */
  async runTurn(run: Run, n: number, unit: string): Promise<RecordTurn> {
    const at = run.endedAt ?? run.startedAt;
    const thread = run.source?.thread;
    // The words that reached the run are the person's own messages (a `steer` or `told` step names the message it copies): the item rests on them, so deleting
    // one takes the item and the run is written again from what is left (`#drain`). A task rests on one conversation, so a step of another thread is not shown.
    const mail = (step: { readonly kind?: string }): boolean => step.kind === "steer" || step.kind === "told";
    const steps = (run.steps ?? []).filter((step) => !mail(step) || step.thread === thread);
    const seqs = steps.flatMap((step) => (mail(step) && step.seq !== undefined ? [step.seq] : []));
    return {
      n,
      at,
      when: await this.#host.when(at),
      label: `task: ${run.title}`,
      unit,
      source: withRun(run.source ?? LEGACY_SOURCE, run.runId),
      person: run.brief ?? run.title,
      work: steps.slice(0, MAX_STEPS).map((step) => step.label),
      reply: `${endingOf(run)}${run.summary === undefined ? "" : `: ${run.summary}`}`,
      until: at,
      since: Math.min(run.startedAt, at),
      ...(seqs.length === 0 ? {} : { seqs }),
    };
  }

  /** The day's whole record: every conversation turn and every task that ended that day, oldest first, numbered from 1. */
  async dayRecord(day: string): Promise<RecordTurn[]> {
    const turns = [...(await this.#turnsOf(await this.#messagesOf(day), undefined, 1)), ...(await this.#tasksOf(day))];
    return turns.sort((a, b) => a.at - b.at).map((turn, index) => ({ ...turn, n: index + 1 }));
  }

  // The day's messages, oldest first: every instant of the person's day lies within 14 hours before and 36 after the day's UTC midnight, whatever the zone.
  async #messagesOf(day: string): Promise<Committed[]> {
    const start = Date.parse(`${day}T00:00:00Z`);
    const heads = await this.#host.transcript.between(start - WINDOW_BEFORE_MS, start + WINDOW_AFTER_MS, 5_000);
    const wanted = heads.filter((head) => head.card !== true).map((head) => head.seq);
    const opened = wanted.length === 0 ? [] : await this.#host.transcript.bySeqs(wanted.slice(-DAY_MESSAGES));
    const same: Committed[] = [];
    for (const message of opened) {
      if ((await this.#host.dayOf(message.at)) === day) {
        same.push(message);
      }
    }
    return same;
  }

  async #tasksOf(day: string): Promise<RecordTurn[]> {
    const turns: RecordTurn[] = [];
    // Every task that ended in the day's window, however many have ended since: the window that holds every instant of the person's day.
    const start = Date.parse(`${day}T00:00:00Z`);
    for (const ended of await this.#host.runs.endedBetween(start - WINDOW_BEFORE_MS, start + WINDOW_AFTER_MS)) {
      const run = (await this.#host.dayOf(ended.endedAt)) === day ? await this.#host.runs.get(ended.runId) : undefined;
      // An import is not read by the pass: its line, when it ended done, is written from counts alone, and nothing the person brought in reaches the Journal.
      if (run !== undefined && run.parentRunId === undefined && !isImportRun(run)) {
        turns.push(await this.runTurn(run, 0, `run:${run.runId}`));
      }
    }
    return turns;
  }

  async #turnsOf(messages: readonly Committed[], unit: string | undefined, first: number): Promise<RecordTurn[]> {
    const drafts = new Drafts();
    for (const message of [...messages].sort((a, b) => a.seq - b.seq)) {
      if (message.from === "person") {
        await this.#person(drafts, message, unit);
      } else {
        await this.#reply(drafts, message);
      }
    }
    const made: RecordTurn[] = [];
    for (const [index, draft] of drafts.list.entries()) {
      made.push({ ...draft, n: first + index, when: await this.#host.when(draft.at) });
    }
    return made;
  }

  async #person(drafts: Drafts, message: Committed, unit: string | undefined): Promise<void> {
    // Only what the person typed or dictated is something they said: a tap on a label some message of your Sylo's offered, a card's answer and a paste are not (`theirWords`).
    const words = theirWords(message);
    if (words === undefined || words.trim() === "") {
      return;
    }
    const source = chatSource("person", { thread: message.thread, seq: message.seq });
    const label = message.thread === undefined ? "chat" : ((await this.#host.threadTitle(message.thread)) ?? "chat");
    drafts.person(message.thread, {
      at: message.at,
      label,
      unit: unit ?? chatKey(message.thread),
      source,
      person: words,
      work: [],
      reply: "",
      seqs: [message.seq],
      until: message.at,
    });
  }

  // Whether the task `runId` read nothing from outside, by the host's answer; one that cannot answer says it did.
  #clean(runId: string): boolean {
    try {
      return !this.#host.outsideOf({ outside: false, runs: [runId], ranges: [] });
    } catch {
      return false;
    }
  }

  async #reply(drafts: Drafts, message: Committed<SyloMessage>): Promise<void> {
    const draft = drafts.openFor(message.thread);
    if (draft === undefined) {
      return;
    }
    if (message.runId !== undefined) {
      draft.seqs.push(message.seq);
      draft.until = Math.max(draft.until, message.at);
      const run = await this.#host.runs.get(message.runId);
      if (run !== undefined) {
        // A conversation's turn shows a task's words only when the task is clean, by the Journal's one rule (`outsideOf`): the words of one that read outside content
        // reach the journal through that task's own turn, whose item carries its mark, and never inside a conversation's item that marks nobody.
        draft.work.push(
          this.#clean(message.runId) ? `task "${run.title}": ${run.status}${run.summary === undefined ? "" : `, ${run.summary}`}` : `task: ${run.status}`,
        );
      }
      return;
    }
    if (!isChipsText(message.text) && message.text.trim() !== "") {
      draft.seqs.push(message.seq);
      draft.until = Math.max(draft.until, message.at);
      draft.reply = draft.reply === "" ? message.text : `${draft.reply}\n${message.text}`;
    }
  }
}

function endingOf(run: Run): string {
  switch (run.status) {
    case "done":
    case "failed":
    case "stopped":
      return run.status;
    default:
      return "still going";
  }
}
