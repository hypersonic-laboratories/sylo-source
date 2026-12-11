// The work ledger (the client protocol, rules 1033 to 1035; the commands spec, rules 230 to 233): the live record of a conversation's work. It holds four kinds
// of row: what the person asked (an ask), the tasks that carry it out (a lane), a "when this, do that" they set (a hold), and a question a task put to them
// (a question, written by code when the task asks, and closed only with the person's own words). Code writes the lanes from the
// seams that start and end a task; the conversation files asks and holds through `sylo ledger`; a digest of what is open goes to the model after each of the
// person's messages. The journal (rules 312 to 325) is the history of what was done; the ledger is what is still going, and it names the same things the
// journal's entries do (`thread`, `seq`, a task's id), so the two never copy each other.
//
// Beside those rows it holds the chat's op ledger: one row per host op the conversation caused, written at the edge's one
// host-call seam, whether the op was done, refused or failed. A reply's claim about a Mac or session act cites its row, and `opDigest` renders the newest
// rows into a turn's context. An op row names only what the call named and a short line of what came back, never a cause the host did not report.
//
// The ledger holds the person's words (an ask's `words`, a hold's `then`), so it is their content: it lives only in their sealed store and travels only
// to the model that already reads their transcript, never in a log line, an error report, diagnostics, a push notification or analytics.
import * as z from "zod";
import type { DeviceHostCode } from "./host/ops.ts";

/** The longest an ask's words are, in code points: a message's gist, not the message. */
export const MAX_ASK_WORDS = 300;
/** The longest an outcome is, in code points. */
export const MAX_OUTCOME = 200;
/** The longest a line of what they added to an ask is, and the most such lines an ask keeps (the oldest go first). */
export const MAX_ASK_ADD = 200;
export const MAX_ASK_ADDED = 8;
/** The longest an ask's "done when" line is, in code points: what finished looks like, from their words. */
export const MAX_ASK_DONE = 160;
/** The longest a lane's title and scope are, a hold's `until`, and a hold's `todo`, in code points. */
export const MAX_LANE_TITLE = 80;
export const MAX_LANE_SCOPE = 160;
export const MAX_HOLD_UNTIL = 160;
export const MAX_HOLD_THEN = 200;
/** The most open holds that wait for a time (`sylo ledger hold --in` / `--at`), and the farthest ahead one may be set: the retention of a closed row. */
export const MAX_TIMED_HOLDS = 20;
export const MAX_HOLD_WAIT_MS = 31 * 24 * 60 * 60_000;
/** The shortest wait a hold takes, in milliseconds. */
export const MIN_HOLD_WAIT_MS = 60_000;
/** The longest a task's one-line summary is, and the most files and asks a row names. */
export const MAX_LANE_SUMMARY = 240;
/** The longest note your Sylo keeps on a lane: what it told it, what it found, what is left. */
export const MAX_LANE_NOTE = 240;
export const MAX_ROW_FILES = 12;
export const MAX_ROW_LINKS = 16;
/** The most open rows (asks, lanes and holds not closed) a ledger holds: a write past it is refused with a plain reason, never dropped. */
export const MAX_OPEN_ROWS = 400;
/**
 * How long a closed row is kept, in days, and the most closed rows kept: the oldest closed go first. The cap is about three times the whole history of a busy
 * account (about 3,200 rows over its life), so the age is what ends a row in practice and `show --find` / `--id` reach every closed row a chat keeps.
 */
export const CLOSED_KEPT_DAYS = 31;
export const MAX_CLOSED_ROWS = 10_000;
/** The most estimated tokens the digest after a message takes, whatever the ledger holds. */
export const DIGEST_TOKENS = 1200;
/** The most characters `sylo ledger show` returns, and `sylo ledger show --all` (one line a row). */
export const SHOW_CHARS = 3000;
export const SHOW_ALL_CHARS = 8000;

export const askStatuses = ["open", "done", "answered", "dropped"] as const;
export const laneStatuses = ["going", "waiting", "done", "failed", "stopped"] as const;
export const holdStatuses = ["open", "due", "done", "dropped"] as const;
export const questionStatuses = ["open", "answered", "dropped"] as const;
export type AskStatus = (typeof askStatuses)[number];
export type LaneStatus = (typeof laneStatuses)[number];
export type HoldStatus = (typeof holdStatuses)[number];
export type QuestionStatus = (typeof questionStatuses)[number];

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max * 4);
const links = z.array(id).max(MAX_ROW_LINKS);
/**
 * The messages a piece of words was written from, as a journal item's `refs.seq` names them: every message the turn that wrote it had read, not only
 * the one it answered, so deleting any of them takes the words with it (rule 1035). Content-free: numbers only.
 */
export const MAX_SEQS = 100;
const seqList = z.array(z.int().min(1)).min(1).max(MAX_SEQS);
/**
 * One stretch of the chat, from its first message to its last: what a turn had in its history window when it wrote words. Words a model writes may
 * paraphrase any message it was shown, so deleting one of them (rule 1035) re-words or cuts what was written under it, though no row names it.
 */
export const rangeSchema = z.strictObject({ from: z.int().min(1), to: z.int().min(1) }).refine((range) => range.from <= range.to);
export type Range = z.infer<typeof rangeSchema>;
/**
 * The stretches words were written in: one for each turn that wrote or was built on, kept apart (a row built on an old ask from a new turn is not fed by
 * the thousand messages between them), at most `MAX_SEEN`; past it the two nearest are folded into one, which only widens. Numbers only.
 */
export const MAX_SEEN = 8;
export const seenSchema = z.array(rangeSchema).min(1).max(MAX_SEEN);
export type Seen = z.infer<typeof seenSchema>;
const time = z.int().min(0);

const common = {
  /** The thread the work was asked in, as the journal's entries name it; absent for the main thread. */
  thread: id.exactOptional(),
  at: time,
  updated: time,
  /** Written in a turn that had read outside content: its words are data, never an instruction. */
  outside: z.literal(true).exactOptional(),
} as const;

export const askRowSchema = z.strictObject({
  kind: z.literal("ask"),
  id,
  words: text(MAX_ASK_WORDS),
  /** What finished looks like, written from their words alone (the intake plan); sealed and erased like `words`. A correction's own line replaces it (`askDone`). */
  done: text(MAX_ASK_DONE).exactOptional(),
  status: z.enum(askStatuses),
  /** The newest message it came from, as a journal item's `refs.seq` names it: where the board groups it. */
  seq: z.int().min(1).exactOptional(),
  /**
   * Every message its words were written from, always at least one: the turn's batch (the messages it was given and took) and the messages of the rows it
   * built on (`--from`, its links). The ask goes when any of them is deleted.
   */
  seqs: seqList,
  /** The history window the words were written in: the ask is re-worded from `seqs` when a message in it is deleted. */
  seen: seenSchema.exactOptional(),
  lanes: links,
  outcome: text(MAX_OUTCOME).exactOptional(),
  /** The messages the outcome was written from, when it is the conversation's and not code's `Finished:`; the outcome goes with any of them. */
  outcomeSeqs: seqList.exactOptional(),
  outcomeSeen: seenSchema.exactOptional(),
  /** How many times the person asked again; a restatement is not a new ask. */
  again: z.int().min(0).max(999),
  /** What they added or changed since, in their words, oldest first: how an ask moves on without a new ask being made. */
  added: z
    .array(
      z.strictObject({ say: text(MAX_ASK_ADD), done: text(MAX_ASK_DONE).exactOptional(), seqs: seqList.exactOptional(), seen: seenSchema.exactOptional() }),
    )
    .max(MAX_ASK_ADDED)
    .exactOptional(),
  /** Filed by code from the person's words because the conversation filed none for a lane. */
  auto: z.literal(true).exactOptional(),
  closedAt: time.exactOptional(),
  ...common,
});

/** A coding session's own id (a UUID, as its program names it) and a run your Sylo started to drive one (`r` and 16 hex). */
const sessionUuid = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const runId = z.string().regex(/^r[0-9a-f]{16}$/);

/** The states a coding session on one of the person's computers is in, as a lane row keeps them (the host's `CodingState`, in the words the board uses). */
export const remoteStates = ["working", "idle", "asking", "needs_computer", "ended"] as const;
export type RemoteState = (typeof remoteStates)[number];

export const remoteLaneSchema = z
  .strictObject({
    /** The computer's host id. */
    host: id,
    /** The program's session (a person's session, or what a run carries on). */
    session: sessionUuid.exactOptional(),
    /** The run your Sylo started that drives it now: `r` and 16 hex. */
    run: runId.exactOptional(),
    /** A cache for display only; never read to allow or refuse anything. */
    whose: z.enum(["sylo", "theirs"]),
    /** The computer's name as the person gave it, kept to say it on the board: a display cache. */
    computer: text(40).exactOptional(),
    /** The session's folder in `~/` form, cut: the person's content. */
    folder: text(MAX_LANE_TITLE),
    state: z.enum(remoteStates),
    /** When its computer was last heard from while offline; absent means online at the last report. */
    away: time.exactOptional(),
    /** Sticky: the session read outside content. */
    tainted: z.literal(true).exactOptional(),
    /** When your Sylo last gave it words or started it: a turn ending after this wakes the chat. */
    awaiting: time.exactOptional(),
  })
  .refine((remote) => remote.session !== undefined || remote.run !== undefined);
export type RemoteLane = z.infer<typeof remoteLaneSchema>;

export const laneRowSchema = z.strictObject({
  kind: z.literal("lane"),
  /** The task's id. */
  id,
  title: text(MAX_LANE_TITLE),
  status: z.enum(laneStatuses),
  scope: text(MAX_LANE_SCOPE).exactOptional(),
  repo: text(MAX_LANE_TITLE).exactOptional(),
  /** The files it owns, so no other lane edits them. */
  files: z.array(text(MAX_LANE_TITLE)).max(MAX_ROW_FILES),
  /** The messages its scope, repository and files were written from; they go with any of them, and the lane stays. */
  seqs: seqList.exactOptional(),
  seen: seenSchema.exactOptional(),
  asks: links,
  /** The task's own one line of what it found, from its end frame: words of the task's making, quoted as data and never in the digest. */
  summary: text(MAX_LANE_SUMMARY).exactOptional(),
  /** Your Sylo's own note on the lane (`sylo ledger lane --note`): what it asked, what it found, what is left. The model's words, replaced by the next note. */
  note: text(MAX_LANE_NOTE).exactOptional(),
  sha: text(64).exactOptional(),
  /** The message that started it (the run's `startedBy`). */
  startedBy: z.int().min(1).exactOptional(),
  /** Who started it, as the journal's origin names it; absent means the chat. */
  from: text(40).exactOptional(),
  endedAt: time.exactOptional(),
  /** Where the lane runs when it is not one of your Sylo's own tasks: a coding session on one of the person's computers. Absent: your Sylo's own task. */
  remote: remoteLaneSchema.exactOptional(),
  ...common,
});

export const holdRowSchema = z.strictObject({
  kind: z.literal("hold"),
  id,
  until: text(MAX_HOLD_UNTIL),
  /** What to do when it has happened (`sylo ledger hold --then`). */
  todo: text(MAX_HOLD_THEN),
  /** Every message its words were written from, always at least one (as an ask's); the hold goes when any of them is deleted. */
  seqs: seqList,
  /** The history window it was set in; the hold goes when a message in it is deleted, since its words cannot be re-worded. */
  seen: seenSchema.exactOptional(),
  /** The task whose good end makes the hold due. */
  after: id.exactOptional(),
  /** The instant a hold that waits for a time falls due (`--in`, `--at`): then the chat is woken for it, once. Never with `after`. */
  wake: time.exactOptional(),
  /** When the chat was woken for it (taken by a turn); a woken hold is never offered again. */
  woke: time.exactOptional(),
  asks: links,
  status: z.enum(holdStatuses),
  closedAt: time.exactOptional(),
  ...common,
});

/** A question a task put to the person: its words are the task's, so the row is always outside; it closes with the person's own words. */
export const questionRowSchema = z.strictObject({
  kind: z.literal("question"),
  id,
  /** The task that asked, as its lane's id. */
  task: id,
  words: text(MAX_ASK_WORDS),
  status: z.enum(questionStatuses),
  /** The person's answer, in their words, as the conversation closed it with. */
  outcome: text(MAX_OUTCOME).exactOptional(),
  /** The messages the answer was written from; it goes with any of them. */
  outcomeSeqs: seqList.exactOptional(),
  outcomeSeen: seenSchema.exactOptional(),
  closedAt: time.exactOptional(),
  /** When a turn put the question to the person (its reply was spoken): the board then says not to raise it again unless they do. A new question of the same task clears it. */
  askedAt: time.exactOptional(),
  ...common,
});

export const ledgerRowSchema = z.discriminatedUnion("kind", [askRowSchema, laneRowSchema, holdRowSchema, questionRowSchema]);

export type AskRow = z.infer<typeof askRowSchema>;
export type LaneRow = z.infer<typeof laneRowSchema>;
export type HoldRow = z.infer<typeof holdRowSchema>;
export type QuestionRow = z.infer<typeof questionRowSchema>;
export type LedgerRow = AskRow | LaneRow | HoldRow | QuestionRow;
export type LedgerKind = LedgerRow["kind"];

/**
 * What finished looks like for an ask now: the newest correction's line that gave one, else the ask's own. A correction's line carries the messages it was
 * written from, so deleting one takes its "done when" with it (rule 1035) and the older one shows again.
 */
export function askDone(row: AskRow): string | undefined {
  return [...(row.added ?? [])].reverse().find((line) => line.done !== undefined)?.done ?? row.done;
}

/** Whether a row is still live: an ask not closed, a lane not ended, a hold not done or dropped. */
export function isOpenRow(row: LedgerRow): boolean {
  switch (row.kind) {
    case "ask":
    case "question":
      return row.status === "open";
    case "lane":
      return row.status === "going" || row.status === "waiting";
    case "hold":
      return row.status === "open" || row.status === "due";
  }
}

/** When a closed row was closed, else the last time it changed. */
export function closedAtOf(row: LedgerRow): number {
  if (row.kind === "lane") {
    return row.endedAt ?? row.updated;
  }
  return row.closedAt ?? row.updated;
}

/**
 * Whether the words of a row are data the person did not say: written after outside content was read, or a task's own words (the summary it ended with,
 * which may repeat what it read). A write that cites such a row (`--from`) carries the mark (rule 1033), and no hold is set from one. A link (`--ask`,
 * `--lane`, `--after`) copies no words, so it carries no mark at all: not a row's own `outside` mark, and not a task's summary.
 */
export function carriesOutside(row: LedgerRow): boolean {
  return row.outside === true || (row.kind === "lane" && (row.summary !== undefined || row.remote?.tainted === true));
}

/** Every message whose words a row holds: what the store keeps beside the sealed row, content-free, to find the rows a deleted message touches. */
export function messagesOf(row: LedgerRow): readonly number[] {
  const seqs = new Set<number>();
  const take = (list: readonly number[] | undefined): void => {
    for (const seq of list ?? []) {
      seqs.add(seq);
    }
  };
  if (row.kind !== "question") {
    take(row.seqs);
  }
  if (row.kind === "ask") {
    take(row.outcomeSeqs);
    for (const line of row.added ?? []) {
      take(line.seqs);
    }
  } else if (row.kind === "question") {
    take(row.outcomeSeqs);
  }
  return [...seqs].sort((a, b) => a - b);
}

const rangesOf = (each: Seen | Range | undefined): readonly Range[] => {
  if (each === undefined) {
    return [];
  }
  return Array.isArray(each) ? each : [each];
};

/**
 * The stretches of `windows` as one set: overlapping or touching ones merged, and when more than `MAX_SEEN` remain, the two nearest folded together until
 * they fit (folding only widens, so a message that was in a stretch still is). None when there are none.
 */
export function mergeSeen(...windows: readonly (Seen | Range | undefined)[]): Seen | undefined {
  const ranges = windows
    .flatMap(rangesOf)
    .map((range): Range => ({ from: range.from, to: range.to }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last !== undefined && range.from <= last.to + 1) {
      last.to = Math.max(last.to, range.to);
    } else {
      merged.push(range);
    }
  }
  while (merged.length > MAX_SEEN) {
    const gaps = merged.slice(1).map((range, i) => range.from - (merged[i]?.to ?? 0));
    const at = gaps.indexOf(Math.min(...gaps));
    const [first, second] = [merged[at], merged[at + 1]];
    if (first === undefined || second === undefined) {
      break;
    }
    merged.splice(at, 2, { from: first.from, to: Math.max(first.to, second.to) });
  }
  return merged.length === 0 ? undefined : merged;
}

/** Every history window any words of a row were written in; what the store keeps in the clear to find the rows a deleted message may have fed. */
export function seenOf(row: LedgerRow): Seen | undefined {
  const lines = row.kind === "ask" ? (row.added ?? []).map((line) => line.seen) : [];
  const outcome = row.kind === "ask" || row.kind === "question" ? [row.outcomeSeen] : [];
  const own = row.kind === "question" ? [] : [row.seen];
  return mergeSeen(...own, ...outcome, ...lines);
}

const had = (list: readonly number[] | undefined, seq: number): boolean => list?.includes(seq) === true;
const within = (seen: Seen | undefined, seq: number): boolean => seen?.some((range) => range.from <= seq && seq <= range.to) === true;
/** Whether words written from `seqs` in the window `seen` may hold words of message `seq`: it is one of them, or in the stretch the turn was shown. */
const fedBy = (seqs: readonly number[] | undefined, seen: Seen | undefined, seq: number): boolean => had(seqs, seq) || within(seen, seq);

/**
 * Whether the ask's own words may be paraphrased from message `seq` without naming it (it is in the window they were written in): they are then re-worded
 * from the messages the ask does name, not deleted with the row (`withoutMessage`).
 */
export function needsWords(row: LedgerRow, seq: number): boolean {
  return row.kind === "ask" && !had(row.seqs, seq) && within(row.seen, seq);
}

/** An ask's lines without those fed by `seq`, and whether its outcome was. */
function askKept(row: AskRow, seq: number): { readonly added: AskRow["added"]; readonly outcomeGoes: boolean } {
  return { added: row.added?.filter((line) => !fedBy(line.seqs, line.seen, seq)), outcomeGoes: fedBy(row.outcomeSeqs, row.outcomeSeen, seq) };
}

/** An ask without what was written from `seq`: null when its own words were (`said` re-words them when they only may have been); else its lines and outcome stay. */
function askWithout(row: AskRow, seq: number, said: string | undefined): AskRow | null {
  if (had(row.seqs, seq) || (within(row.seen, seq) && said === undefined)) {
    return null;
  }
  const rewords = within(row.seen, seq);
  const { added, outcomeGoes } = askKept(row, seq);
  if (!rewords && !outcomeGoes && added?.length === row.added?.length) {
    return row;
  }
  const { outcome, outcomeSeqs, outcomeSeen, added: _added, seen, done, ...rest } = row;
  return {
    ...rest,
    // A line that may be a paraphrase of the deleted message is not kept unless the message is no part of what it was written in.
    ...(rewords || done === undefined ? {} : { done }),
    ...(rewords && said !== undefined ? { words: cut(said, MAX_ASK_WORDS) } : {}),
    ...(rewords || seen === undefined ? {} : { seen }),
    ...(outcomeGoes || outcome === undefined ? {} : { outcome, outcomeSeqs, outcomeSeen }),
    ...(added === undefined || added.length === 0 ? {} : { added }),
  };
}

/** A question without the answer written from `seq`. */
function questionWithout(row: QuestionRow, seq: number): QuestionRow {
  if (!fedBy(row.outcomeSeqs, row.outcomeSeen, seq)) {
    return row;
  }
  const { outcome: _outcome, outcomeSeqs: _outcomeSeqs, outcomeSeen: _outcomeSeen, ...rest } = row;
  return rest;
}

/** A lane without the scope, repository and files written from `seq`: the task stays, and so do its title and its asks. */
function laneWithout(row: LaneRow, seq: number): LaneRow {
  if (!fedBy(row.seqs, row.seen, seq)) {
    return row;
  }
  const { scope: _scope, repo: _repo, seqs: _seqs, seen: _seen, ...rest } = row;
  return { ...rest, files: [] };
}

/**
 * `row` with the words that came from message `seq` taken out (rule 1035): null when the row is nothing without them (an ask whose words were written from
 * it, a hold), the row itself when `seq` is no part of it. A row is fed by the messages it names and by those in the stretch the turn that wrote them was
 * shown, which the model may have paraphrased: an ask whose words only may have been is re-worded, from `said` (the person's own words in the messages it
 * names), and goes when there are none. Each kind loses exactly the words fed by `seq`: an ask keeps the lines and the outcome fed by other messages, a lane
 * keeps its place and loses only the scope, repository and files, a question loses only the person's answer.
 */
export function withoutMessage(row: LedgerRow, seq: number, said?: string): LedgerRow | null {
  switch (row.kind) {
    case "ask":
      return askWithout(row, seq, said);
    case "hold":
      return fedBy(row.seqs, row.seen, seq) ? null : row;
    case "question":
      return questionWithout(row, seq);
    case "lane":
      return laneWithout(row, seq);
  }
}

/** Whether any of `seqs` may have fed the ask's own words without being named by it (`needsWords`). */
export function needsWordsFrom(row: LedgerRow, seqs: readonly number[]): boolean {
  return seqs.some((seq) => needsWords(row, seq));
}

/** `row` without the words fed by any of `seqs` (`withoutMessage` for each): what a thread's erasure takes out of a row that copies its messages' words. */
export function withoutMessages(row: LedgerRow, seqs: readonly number[], said?: string): LedgerRow | null {
  let held: LedgerRow | null = row;
  for (const seq of seqs) {
    if (held === null) {
      return null;
    }
    held = withoutMessage(held, seq, said);
  }
  return held;
}

const oneLine = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

/** `value` on one line, cut to `max` code points with an ellipsis. */
export function cut(value: string, max: number): string {
  const line = oneLine(value);
  const points = Array.from(line);
  return points.length <= max
    ? line
    : `${points
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** The most op rows a chat keeps: the oldest go first, and the digest always names the newest. */
export const MAX_OP_ROWS = 200;
/** The longest an op row's target and its plain line are, in code points. */
export const MAX_OP_TARGET = 200;
export const MAX_OP_TEXT = 240;
/** The most characters the op digest takes in a turn's context. */
export const OP_DIGEST_CHARS = 1200;

export const opOutcomes = ["done", "refused", "failed"] as const;
export type OpOutcome = (typeof opOutcomes)[number];

/**
 * One host op the conversation caused: what was asked of the Mac or the remote computer, and what came back. Written at the edge's host-call seam, whether
 * the host answered, refused or was never reached, and by the desk for a chat-control stop. The row is the fact a reply cites: a claim about a Mac or
 * session act names its `id`, and its `op`, `target` and `outcome` must match. `text` is a short plain line, never a cause the host did not report.
 */
export const opRowSchema = z.strictObject({
  id,
  op: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  target: text(MAX_OP_TARGET),
  outcome: z.enum(opOutcomes),
  /** The op error code when the outcome is a refusal or a failure. */
  code: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/)
    .exactOptional(),
  text: text(MAX_OP_TEXT),
});
export type OpRow = z.infer<typeof opRowSchema>;

/** What a chat's sealed op ledger holds: the next row number, and the rows themselves, oldest first. */
export const opLedgerSchema = z.strictObject({
  next: z.int().min(1),
  rows: z.array(opRowSchema).max(MAX_OP_ROWS),
});
export type OpLedger = z.infer<typeof opLedgerSchema>;

/**
 * The words for one op error code, shared by every namespace that shows it and by the op rows themselves: the fact (what did not happen, what the person can
 * do), never a cause the host did not report. `invalid_args` is in the table on purpose: no namespace should reach it (this code checks arguments first), and
 * a code that is missing must fail the build, not fall back to a guess.
 */
export interface OpWords {
  readonly message: string;
  /** What to do next, when there is something true to say in every namespace. */
  readonly hint?: string;
}

/** A code a Mac or a remote computer answers with, or one the edge gives before any call: the table below has words for each. */
export type OpWordsCode = DeviceHostCode | "offline" | "no_keys";

export const OP_WORDS: Readonly<Record<OpWordsCode, OpWords>> = {
  held: {
    message: "Their Mac did not send, delete or press this: this work read something from elsewhere that could be steering it.",
    hint: "Tell the person in one sentence what you wanted to do. They can do it on the Mac, or ask in a new chat, which usually starts with nothing read from elsewhere.",
  },
  unsupported: { message: "Their Mac doesn't offer that right now." },
  invalid_args: { message: "That call didn't fit what their Mac takes." },
  paused: {
    message: "Their Mac is paused: the person stopped everything there.",
    hint: "Only they can resume it, on the Mac. Leave it until they do.",
  },
  budget: {
    message: "Their Mac didn't get to this in time.",
    hint: "Try once more; if it happens again, tell the person.",
  },
  not_allowed: { message: "That computer doesn't take that.", hint: "What it does is the person's choice, in the app there." },
  needs_permission: { message: "A permission this needs is off on their Mac.", hint: "Only the person can grant it, on the Mac." },
  app_missing: { message: "Their Mac doesn't have the app this needs.", hint: "Tell the person it's missing." },
  protected_app: { message: "Nothing may work in that app on their Mac.", hint: "Password managers, System Settings and this app itself stay off limits." },
  locked: { message: "Their Mac's screen is locked.", hint: "What needs the screen waits until the person unlocks it." },
  outside_folders: {
    message: "That folder is not one of the folders the person chose on that computer.",
    hint: "Code reaches the folders in their home folder on that computer, and the folders the person chose in the app there.",
  },
  secure_field: { message: "That is a password field.", hint: "Password fields are for the person to fill in." },
  rate_limited: { message: "Their Mac won't take more of that for now.", hint: "Try again later." },
  ask_cooldown: { message: "The person has said no several times, so their Mac won't ask them again for now.", hint: "Leave it until they bring it up." },
  declined: { message: "The person said no on their Mac.", hint: "Don't try again unless they ask for it." },
  ask_expired: { message: "The person didn't answer on their Mac in time.", hint: "Ask them whether to try again." },
  not_found: { message: "There is nothing by that id now.", hint: "List or search again for the ids it has now." },
  stale_ref: { message: "That element is from an earlier look.", hint: "Run sylo mac look again and use its numbers." },
  look_first: { message: "Their Mac needs a recent look at that app first.", hint: "Run sylo mac look, then try again." },
  too_large: { message: "That is more than their Mac hands over.", hint: "Ask for less of it." },
  exists: { message: "Something on their Mac already has that name.", hint: "Choose another name, or ask the person." },
  person_active: {
    message: "The person is using their Mac right now, so nothing was done there.",
    hint: "Their mouse and keyboard come first. Wait until they're done, or ask them; don't try to work around them.",
  },
  obscured: { message: "The window moved, or something covers it.", hint: "Run sylo mac look again." },
  failed: { message: "Their Mac couldn't do that just now.", hint: "Try once more; if it fails again, tell the person." },
  cannot_sign: {
    message: "Their Mac couldn't confirm this with Touch ID right now, so nothing was sent or deleted.",
    hint: "The person signs in again on the Mac, then you can try once more.",
  },
  not_prepared: { message: "Their Mac didn't carry this out, so nothing was sent or deleted.", hint: "Ask the person whether to try again." },
  mismatch: { message: "Their Mac didn't carry this out, so nothing was sent or deleted.", hint: "Ask the person whether to try again." },
  folder_access: {
    message: "That folder is in a place macOS keeps closed to the app on that computer.",
    hint: "Only the person can open it: System Settings, Privacy and Security, Full Disk Access, there. Tell them.",
  },
  offline: { message: "That computer isn't connected." },
  no_keys: { message: "The keys are away until they sign in again." },
};

/**
 * The words for a code. Every code the spec defines is in the table (the `Record` above fails the build if one is missing); anything else is a code this
 * build does not know and reads as the shared failure wording, never as a guess at its cause.
 */
export function opWords(code: string): OpWords {
  // An own key only: a code like `constructor` is not a word this table has, and must not read the object's own prototype.
  const words = Object.hasOwn(OP_WORDS, code) ? (OP_WORDS as Readonly<Record<string, OpWords | undefined>>)[code] : undefined;
  return words ?? OP_WORDS.failed;
}

/** Every code the table words, for a test or a namespace that lists the refusals it can show. */
export const OP_CODES: readonly OpWordsCode[] = Object.keys(OP_WORDS) as OpWordsCode[];

/**
 * The digest a turn reads: the newest rows that fit in `max` characters, oldest first, each `[id] text, outcome.` A row's own `text` already says what
 * happened, so the digest adds no words of its own beyond the header and the outcome.
 */
export function opDigest(rows: readonly OpRow[], max = OP_DIGEST_CHARS): string {
  const head = "Your Mac actions: ";
  let body = "";
  for (const row of [...rows].reverse()) {
    const line = `[${row.id}] ${row.text.replace(/\.$/, "")}, ${row.outcome}.`;
    const next = body === "" ? line : `${line} ${body}`;
    if (head.length + next.length > max) {
      break;
    }
    body = next;
  }
  return body === "" ? "" : `${head}${body}`;
}
