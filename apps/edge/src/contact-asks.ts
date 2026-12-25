// What the ask before a message to a contact reads beside the outside mark (the commands spec, rule 280), kept under keys of its own: no other check reads any of it,
// and nothing here changes a mark another check reads. It knows two things the mark cannot say. A task that marked work started is no reader of outside content, but its
// words may be what that work read: they count here, wherever they go. And a routine's run that read nothing from outside is on no list of clean tasks: its words count for
// every other check and not here. Where it can't tell, the words count.
import { feedReplayMarkOf } from "./feed-access.ts";
import { CleanRuns, OutsideMet, OutsideReplies, type OutsideStorage, type RestsToTest, restsOutside } from "./outside-met.ts";
import { remoteMarkOf } from "./remote-commands.ts";

const PREFIX = "contact-asks.";
const REPLIES_KEY = `${PREFIX}replies`;
const RESTATED_KEY = `${PREFIX}restated`;
const CLEAR_KEY = `${PREFIX}clear-replies`;
const RUNS_KEY = `${PREFIX}clean-runs`;

/** `kv` under a prefix, so a second record of a kind never meets the first. */
function under(kv: OutsideStorage, prefix: string): OutsideStorage {
  return {
    get: (key) => kv.get(prefix + key),
    put: (key, value) => kv.put(prefix + key, value),
    delete: (key) => kv.delete(prefix + key),
    list: (options) => [...kv.list({ prefix: prefix + options.prefix })].map(([key, value]): [string, unknown] => [key.slice(prefix.length), value]),
  };
}

/** What a view of the conversation holds, as `TurnsHost.replaysOutside` says it. */
export interface ContactView {
  readonly notes: boolean;
  readonly runs: readonly string[];
  readonly seqs: readonly number[];
  readonly work?: boolean;
  readonly asks?: boolean;
}

/** The replies every check counts, and those that only restate outside words, which count for a task alone (`RESTATED_KEY` of `outside-met.ts` says why). */
interface HeldReplies {
  readonly replies: OutsideReplies;
  readonly restated: OutsideReplies;
}

export class ContactAsks {
  readonly #outside: OutsideMet;
  readonly #tracked: HeldReplies;
  /** The marks that only this ask reads: by a work's own id for words it was handed, by its replay id for words in its view, as the outside mark's are. */
  readonly #marks: OutsideMet;
  /** The replies that count here and are not in `#tracked`, as those are kept. */
  readonly #own: HeldReplies;
  /** The replies in `#tracked` whose turn had nothing in it that counts here. One it doesn't name counts. */
  readonly #clear: OutsideReplies;
  /** The tasks and routines' runs whose words count nothing here: only one that ended is listed. */
  readonly #runs: CleanRuns;

  constructor(kv: OutsideStorage, outside: OutsideMet, tracked: HeldReplies) {
    this.#outside = outside;
    this.#tracked = tracked;
    this.#marks = new OutsideMet(under(kv, PREFIX));
    this.#own = { replies: new OutsideReplies(kv, REPLIES_KEY), restated: new OutsideReplies(kv, RESTATED_KEY) };
    this.#clear = new OutsideReplies(kv, CLEAR_KEY);
    this.#runs = new CleanRuns(kv, RUNS_KEY);
  }

  /** Whether a message to a contact from `work` waits for the person's yes. `startedClean`: what started it is known to have had nothing that counts here. */
  asks(work: string, startedClean: boolean): boolean {
    return !startedClean || [work, feedReplayMarkOf(work), remoteMarkOf(work)].some((id) => this.#counts(id));
  }

  /** A mark that can't be read counts as one. */
  #counts(id: string): boolean {
    return (!this.#outside.clean(id) && !this.#outside.excused(id)) || !this.#marks.clean(id);
  }

  /** Marks `id` for this ask alone. Gives back what takes the mark away again. */
  mark(id: string): () => void {
    if (!this.#marks.clean(id)) {
      return () => undefined;
    }
    this.#marks.mark(id);
    return () => this.#marks.end(id);
  }

  /** Whether `id` is marked for every reader, this ask among them: nothing it reads next changes that. */
  settled(id: string): boolean {
    return this.#outside.met(id) && this.#counts(id);
  }

  /** Whether a view holds words that count here. `task`: a task reads it, for whom a reply that only restates such words counts too. */
  inView(view: ContactView, task: boolean): boolean {
    return (view.asks ?? view.work === true) || view.notes || !this.#runs.allClean(view.runs) || this.#among(view.seqs, task);
  }

  #among(seqs: readonly number[], task: boolean): boolean {
    const kinds = task ? (["replies", "restated"] as const) : (["replies"] as const);
    return kinds.some((kind) => this.#counted(this.#tracked[kind].noted(seqs)).length > 0 || this.#own[kind].among(seqs));
  }

  /** Whether this ask's own lists, which keep the newest replies only, may once have held a reply among `replies` (`inView` says what `task` is). */
  forgot(replies: RestsToTest["ranges"], task: boolean): boolean {
    return this.#own.replies.forgot(replies) || (task && this.#own.restated.forgot(replies));
  }

  /** The replies among `seqs`, all in `#tracked`, that count here too. */
  #counted(seqs: readonly number[]): number[] {
    const clear = new Set(this.#clear.noted(seqs));
    return seqs.filter((seq) => !clear.has(seq));
  }

  /** Whether lines resting on `rests` hold words that count here: the Journal's own rule (`restsOutside`) over these records. */
  restsOn(rests: RestsToTest, task: boolean): boolean {
    const both = (kind: keyof HeldReplies) => ({
      notedIn: (ranges: RestsToTest["ranges"]) => [...this.#counted(this.#tracked[kind].notedIn(ranges)), ...this.#own[kind].notedIn(ranges)],
      forgot: (ranges: RestsToTest["ranges"]) => this.#tracked[kind].forgot(ranges) || this.#own[kind].forgot(ranges),
    });
    return restsOutside(rests, { replies: both("replies"), restated: both("restated"), runs: this.#runs, met: () => false }, task ? "task" : "turn");
  }

  /** The turn `turn` wrote reply `seq`, which `#tracked` holds by now where every check counts it. */
  replied(turn: string, seq: number, thread?: string): void {
    const inReplies = this.#outside.met(turn);
    const held = inReplies || this.#outside.met(feedReplayMarkOf(turn));
    if (!this.asks(turn, true)) {
      if (held) {
        this.#clear.note(seq, thread);
      }
    } else if (this.#counts(turn)) {
      if (!inReplies) {
        this.#own.replies.note(seq, thread);
      }
    } else if (!held) {
      this.#own.restated.note(seq, thread);
    }
  }

  /** Words that count here alone were written in the chat as `seq` by no turn of it: a note from another chat or task. */
  wrote(seq: number, thread?: string): void {
    this.#own.replies.note(seq, thread);
  }

  /** The task or routine's run `run` ended. Before its marks are dropped. */
  ended(run: string, startedClean: boolean): void {
    if (!this.asks(run, startedClean)) {
      this.#runs.note(run);
    }
  }

  /** `work` is over: its marks go. */
  drop(work: string): void {
    this.#marks.end(work);
    this.#marks.end(feedReplayMarkOf(work));
  }
}
