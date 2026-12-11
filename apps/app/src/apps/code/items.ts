/**
 * A Remote thread as the main chat draws one. The host's lines are folded into rows (./model.ts `foldLines`); here each row becomes the chat's own
 * message type (features/chat/store `UserItem`, `AssistantItem`), so a session is drawn by the chat's rows, ledger and cards and by nothing of
 * Remote's own.
 *
 *   you        → a `UserItem` (your bubble; under the newest, until the program answers it: "Sending" / "Waiting for connection" while the computer has not taken
 *                it (queued), "Delivered" once it has (written into the session), "Read" once the program has started on it, or "Not sent")
 *   says       → the words of an `AssistantItem` (the faint bubble, written in as they arrive)
 *   steps      → the same turn's `steps`: the Work Ledger, then "Worked 14s · 6 steps · on your Mac" once it ends
 *   note       → a quiet line (an `AssistantItem` the screen draws as a line: `noteOf`)
 *   the dots   → a turn that is `waiting`
 *
 * A turn is the work and then the words it ends in, so a run of steps starts a new turn once words have been written, and words start one once a
 * turn already has some. Pure: what the clock says goes in through `Stamps`, which Remote keeps for the open session.
 */
import { plural, t } from "@lingui/core/macro";
import { wordsUnderLatest } from "@/features/chat/message-words";
import { timeOf } from "@/features/chat/stamps";
import type { AssistantItem, ChatItem, LedgerStep, UserItem } from "@/features/chat/store";
import type { ChoiceRequest } from "@/mock/cards/types";
import type { CodeState } from "./model";
import { type Question, type Step, showsDots, type ThreadRow } from "./model";

/** When each row was first seen and when its words last grew, so a row keeps one time however often the thread is drawn again. */
export interface Stamps {
  /** The one time every row of history carries: it is no real time, so a row with it is never given a time over it (./RemoteThread.tsx). */
  readonly historyAt: number;
  /** The time the row first stood here: old for what a session already held when it was opened, so history never plays an arrival. */
  seen(key: string): number;
  /** The time `text` last changed for `key`. */
  grew(key: string, text: string): number;
}

/**
 * `saidAt` is when the computer's own records say a line was said (capability `remote_line_times`), by the line's place in the count a row is keyed by (`12`, or `e3`
 * for the conversation a run carries on): the time a row of history carries, so a thread read from its transcript has the times the chat's rows have, and the
 * time between messages is the chat's own rule (features/chat/RowStamp.tsx). A row of history with none gets `historyAt`, which is never drawn as a time.
 */
export function createStamps(now: () => number, baseline: number, historyAt: number, saidAt: (line: string) => number | undefined = () => undefined): Stamps {
  const seen = new Map<string, number>();
  const words = new Map<string, { text: string; at: number }>();
  const first = (key: string): number => {
    const was = seen.get(key);
    if (was !== undefined) return was;
    // a line the host already held when the session was opened (its index in the key) is history; the person's first words open it
    // (`e` before the index: a session this run carries on, all of it history)
    const line = /^(e?)(-?\d+)-/.exec(key);
    if (key !== "first" && (line === null || (line[1] !== "e" && Number(line[2]) >= baseline))) {
      const at = now();
      seen.set(key, at);
      return at;
    }
    // history: when it was said, if the records say; else the one time that is no time. That is not kept, so a time that comes in later is the row's from then on.
    const said = line === null ? undefined : saidAt(`${line[1]}${line[2]}`);
    if (said === undefined) return historyAt;
    seen.set(key, said);
    return said;
  };
  return {
    historyAt,
    seen: first,
    grew(key, text) {
      const was = words.get(key);
      if (was?.text === text) return was.at;
      const at = was === undefined ? first(key) : now();
      words.set(key, { text, at });
      return at;
    },
  };
}

/**
 * When a row was said, for the time over it (features/chat/RowStamp.tsx): the chat's own, except that a row of history has none. History carries the one shared
 * `historyAt`, which is no real time, so it never gets a time over it, and the first row after it does (its row above has no time: it opens a stretch).
 */
export function timeIn(stamps: Stamps): (item: ChatItem | undefined) => number | undefined {
  return (item) => {
    const at = timeOf(item);
    return at === stamps.historyAt ? undefined : at;
  };
}

const NOTE = "note:";

/** What the thread says in the place of a session's compaction. */
export const COMPACTED = "Compacted";

/** The same words in the language on screen. */
export const compactedWords = (): string => t`Compacted`;

/**
 * How many tasks a moved session's takeover prompt (the computer writes it, device-host change `host-session-move`) restarts, one numbered line each. Called
 * only for a row the host marked `moved`: it is the computer's words, never the person's, and is not drawn.
 */
export function movedTasks(text: string): number {
  return (text.match(/^\d+\. /gmu) ?? []).length;
}

/** What the thread says in the place of a move's prompt: where the session came from is the row's own header, so it says only that, and how many tasks start again. */
export function movedWords(tasks: number): string {
  const count = plural(tasks, { one: "# task", other: "# tasks" });
  return tasks === 0 ? t`Moved here` : t`Moved here; restarting ${count}`;
}

/** A row of the person's that the host marked as a compaction: the host's, never the bubble they sent from here (`sent-`). */
function isCompactionRow(row: { key: string; mark?: string }): boolean {
  return !row.key.startsWith("sent-") && row.mark === "compaction";
}

/** The words of a quiet line, or undefined for any other row. */
export function noteOf(item: ChatItem): { text: string; tone: "plain" | "danger" } | undefined {
  if (item.kind !== "assistant" || !item.id.startsWith(NOTE)) return undefined;
  return { text: item.text, tone: item.failure === "general" ? "danger" : "plain" };
}

function ledgerStep(step: Step, at: number, done: number | null): LedgerStep {
  const label = step.detail ? `${step.name} ${step.detail}` : step.name;
  return {
    id: step.id,
    label,
    kind: "device",
    state: step.status === "running" ? "running" : step.status === "failed" ? "failed" : "done",
    actions: [],
    startedAt: at,
    finishedAt: step.status === "running" ? null : (done ?? at),
  };
}

function turn(id: string, at: number): AssistantItem {
  return {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "",
    textAt: at,
    textDone: false,
    phase: "working",
    completedAt: null,
  };
}

/** A question the program asks, as the chat's choice card: one request a question, answered by its options' ids. */
export function choiceRequests(requestId: string, questions: readonly Question[]): ChoiceRequest[] {
  return questions.map((q, qi) => ({
    id: `${requestId}-${qi}`,
    kind: "choice" as const,
    question: q.question,
    ...(q.multi ? { multi: true } : {}),
    options: q.options.map((o, oi) => ({ id: String(oi), label: o.label, ...(o.description ? { detail: o.description } : {}) })),
  })) as ChoiceRequest[];
}

/**
 * An id no other session's rows share. A row is keyed by its place in its own session's lines (`0-0` is the first line a session was opened at, in every
 * session), and the list's caches (the heights rows were measured at, features/chat/held-rows.ts) are one for the whole app, keyed by the row's id: another
 * session's row with the same id was laid out at its own height. Scoped, a session's rows are only ever its own.
 */
export function scopedId(id: string, scope: string): string {
  return `${id}@${scope}`;
}

/** The id a row has within its own session (what the session's stores, marks and reactions are keyed by). */
export function unscopedId(id: string): string {
  const at = id.lastIndexOf("@");
  return at < 0 ? id : id.slice(0, at);
}

export interface ItemsOptions {
  readonly state: CodeState;
  readonly stamps: Stamps;
  /** The session these rows are of: its rows' ids carry it (`scopedId`), so no two sessions' rows are one to the list. */
  readonly scope?: string;
  /** The tool calls the program makes are drawn (the Work Ledger). Off, which is the default, a thread is the conversation alone, as the main chat shows it. */
  readonly tools?: boolean;
  /** The computer these rows' words go to, as the person knows it: what a row in doubt says it is checking with. */
  readonly host?: string | undefined;
  /** The session's open question, as the chat's choice cards (answered ones carry `answer`). */
  readonly question?: { readonly id: string; readonly requests: readonly ChoiceRequest[]; readonly answers: Readonly<Record<string, readonly string[]>> };
}

/** The rows of a thread as the chat's items, oldest first. */
export function itemsOf(rows: readonly ThreadRow[], opts: ItemsOptions): ChatItem[] {
  const { state, stamps } = opts;
  const tools = opts.tools === true;
  const out: ChatItem[] = [];
  let cur: AssistantItem | undefined;
  const close = () => {
    cur = undefined;
  };
  const open = (key: string): AssistantItem => {
    const t = turn(key, stamps.seen(key));
    out.push(t);
    cur = t;
    return t;
  };
  // items are rebuilt rather than patched: `out` holds the latest object of each turn
  const set = (t: AssistantItem, change: Partial<AssistantItem>): AssistantItem => {
    const next = { ...t, ...change };
    out[out.lastIndexOf(t)] = next;
    cur = next;
    return next;
  };

  // the program has begun on a message of yours once a later line of its own stands (words, a tool, or the end of its turn)
  const answered = programAfter(rows);
  for (const [index, row] of rows.entries()) {
    switch (row.kind) {
      case "you": {
        close();
        // a row on its way counts from its latest try: a Retry of an old row is not "Still sending." the moment it is pressed
        const at = row.since === undefined ? stamps.seen(row.key) : Math.max(stamps.seen(row.key), row.since);
        const moved = row.key.startsWith("sent-") || row.mark !== "moved" ? undefined : movedTasks(row.text);
        if (moved !== undefined) {
          out.push({ ...turn(`${NOTE}${row.key}`, at), text: movedWords(moved), textDone: true, phase: "done", completedAt: at });
          break;
        }
        if (isCompactionRow(row)) {
          out.push({ ...turn(`${NOTE}${row.key}`, at), text: compactedWords(), textDone: true, phase: "done", completedAt: at });
          break;
        }
        const user: UserItem = {
          kind: "user",
          id: row.key,
          text: row.text,
          at,
          ...(row.attachments === undefined ? {} : { attachments: row.attachments }),
          ...(row.bySylo === undefined ? {} : { bySylo: row.bySylo }),
          ...(row.delivery === "sending" ? { delivery: "sending" as const } : row.delivery === "failed" ? { delivery: "not_sent" as const } : {}),
          ...(row.doubt === undefined
            ? {}
            : { doubt: { how: row.doubt, host: opts.host, ...(row.doubtSince === undefined ? {} : { since: row.doubtSince }) } }),
          ...(row.owner !== undefined ? {} : (receiptOf(row.delivery, row.taken === true || answered[index] === true) ?? {})),
        };
        out.push(user);
        break;
      }
      case "says": {
        let t = cur && cur.text === "" ? cur : open(row.key);
        t = set(t, {
          text: row.text,
          textAt: stamps.grew(row.key, row.text),
          textDone: !row.streaming,
          phase: row.streaming ? "writing" : "done",
          completedAt: row.streaming ? null : stamps.seen(row.key),
          workedMs: null,
        });
        break;
      }
      case "steps": {
        // the pictures a tool gave back are the turn's, whether or not the tool calls are drawn: a picture is never hidden behind a ledger that is not shown
        const pictures = row.steps.flatMap((s) => s.pictures ?? []);
        const galleries = row.steps.flatMap((s) => s.galleries ?? []);
        if (!tools && pictures.length === 0 && galleries.length === 0) break;
        const t = cur && cur.text === "" ? cur : open(row.key);
        const at = stamps.seen(row.key);
        const held = t.pictures ?? [];
        const handed = t.galleries ?? [];
        set(t, {
          ...(tools ? { steps: row.steps.map((s) => ledgerStep(s, at, at)) } : {}),
          phase: row.steps.some((s) => s.status === "running") ? "working" : "writing",
          ...(pictures.length === 0 ? {} : { pictures: [...held, ...pictures.filter((p) => !held.some((h) => h.id === p.id))] }),
          ...(galleries.length === 0 ? {} : { galleries: [...handed, ...galleries.filter((g) => !handed.some((h) => h.key === g.key))] }),
        });
        break;
      }
      case "done": {
        // the turn's end: the ledger's receipt says how long it worked, or that it was ended early
        const t = cur ?? out.findLast((it): it is AssistantItem => it.kind === "assistant" && !it.id.startsWith(NOTE));
        const seconds = /(\d+)s$/.exec(row.text)?.[1];
        if (t) {
          out[out.lastIndexOf(t)] = {
            ...t,
            phase: row.ok ? "done" : "stopped",
            // the chat's "Stopped. I haven't done anything else." is its own voice; a session says only that it was ended, in the ledger's receipt
            moved: true,
            textDone: true,
            completedAt: stamps.seen(row.key),
            workedMs: seconds === undefined ? null : Number(seconds) * 1000,
          };
        }
        close();
        break;
      }
      case "note": {
        // a turn the person ended stops where it stood
        if (row.tone === "plain" && cur && row.mark === "ended") {
          set(cur, { phase: "stopped", moved: true, textDone: true, completedAt: stamps.seen(row.key), workedMs: null });
        }
        close();
        const note = turn(`${NOTE}${row.key}`, stamps.seen(row.key));
        out.push({
          ...note,
          text: row.tone === "plain" && row.mark === "compaction" ? compactedWords() : row.text,
          textDone: true,
          phase: "done",
          completedAt: note.startedAt,
          ...(row.tone === "danger" ? { failure: "general" as const } : {}),
        });
        break;
      }
    }
  }

  // a turn that has not been closed ends with the session's own state: working turns stay open, a session that waits has finished its turn
  const working = state === "working" || state === "asking";
  const last = out[out.length - 1];
  if (last?.kind === "assistant" && !last.id.startsWith(NOTE) && last.completedAt === null && !working) {
    out[out.length - 1] = { ...last, phase: "done", textDone: true, completedAt: stamps.seen(`end:${last.id}`), workedMs: null };
  }
  if (showsDots(state, rows as ThreadRow[], tools)) {
    const key = "typing";
    const t = turn(key, stamps.seen(key));
    out.push({ ...t, phase: "waiting", firstEventAt: null });
  }
  // the open question, as the chat's own choice cards under a turn of their own
  if (opts.question) {
    const key = `ask:${opts.question.id}`;
    const at = stamps.seen(key);
    const t = turn(key, at);
    out.push({
      ...t,
      phase: "done",
      textDone: true,
      completedAt: at,
      requests: opts.question.requests.map((request) => {
        const picked = opts.question?.answers[request.id];
        return { request, at, ...(picked ? { answer: { outcome: "done" as const, at, picked: [...picked] } } : {}) };
      }),
    });
  }
  const made = wordsUnderLatest(out);
  return opts.scope === undefined ? made : made.map((item) => ({ ...item, id: scopedId(item.id, opts.scope as string) }));
}

/**
 * Equal in value: strings, numbers and booleans by value, arrays element by element, plain objects key by key (the same keys, not only as many), anything
 * else (a function, a class instance) by identity. It stops at the first difference and reads no JSON, so an unchanged row costs one pass over its fields.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as readonly unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!sameValue(a[i], other[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let count = 0;
  for (const key in left) {
    if (!(key in right) || !sameValue(left[key], right[key])) return false;
    count += 1;
  }
  let others = 0;
  for (const _ in right) others += 1;
  return count === others;
}

/**
 * The rows of a thread with the identity they had: each item that is equal in value to the previous item of the same id, and has the same row above it saying the same, is that
 * previous object, and when every item is reused in the same place, `prev` itself is returned. `itemsOf` rebuilds every item on every change; the chat's rows
 * select by identity (features/chat/use-turn-row.ts, row-reads.ts), so a rebuilt row that says the same would be drawn again for nothing. A row that changed in
 * any field is a new object and is drawn with its new content; so is a row with another row above it than it had, for a row is drawn under the row above it
 * (./RemoteThread.tsx `renderRow`). The order is `next`'s.
 */
export function keepSame<T extends { readonly id: string }>(prev: readonly T[], next: T[]): T[] {
  if (prev.length === 0) return next;
  const was = new Map<string, number>();
  for (const [index, item] of prev.entries()) was.set(item.id, index);
  let all = prev.length === next.length;
  // whether each item says what the previous item of its id said, before the row above it is looked at
  const same = next.map((item) => {
    const at = was.get(item.id);
    return at !== undefined && sameValue(prev[at], item);
  });
  const kept = next.map((item, index) => {
    const at = was.get(item.id);
    // the row above is the one it had and says the same: a row's gap and its time stamp are drawn from that row's value, not only its id. Only the row
    // directly above is read (./RemoteThread.tsx `renderRow`), so a change redraws the row and the one under it, never the rest of the thread.
    const above = index === 0 ? at === 0 : at !== undefined && at > 0 && prev[at - 1].id === next[index - 1].id && same[index - 1];
    if (at === undefined || !same[index] || !above) {
      all = false;
      return item;
    }
    if (at !== index) all = false;
    return prev[at];
  });
  return all ? (prev as T[]) : kept;
}

/**
 * The word under a message of yours, as the chat's receipts say it (features/chat/message-words.ts): queued is not a receipt (the foot says "Sending" or
 * "Waiting for connection", features/chat/send-foot.ts), "delivered" is the computer having taken the words into the session, "read" is the program having
 * started on them. A message not taken, or not sent, has none.
 */
export function receiptOf(delivery: "sent" | "sending" | "failed", programBegan: boolean): { receipt: "delivered" | "read" } | undefined {
  if (delivery !== "sent") return undefined;
  return { receipt: programBegan ? "read" : "delivered" };
}

/**
 * For each message of yours, whether the program has begun on it: a line of its own (words, a tool, the end of its turn) stands after it that is not the tail
 * of a turn that was already running when the message was sent (its lines are the program finishing what it was doing, not reading these words). Sent into
 * a running turn, the message is read from the first line after that turn's end.
 */
function programAfter(rows: readonly ThreadRow[]): boolean[] {
  const out: boolean[] = new Array(rows.length).fill(false);
  let running = false;
  let pending: { index: number; tail: boolean } | undefined;
  for (const [index, row] of rows.entries()) {
    if (row.kind === "you" && !isCompactionRow(row)) {
      // the next message of yours ends what the program did before it: those lines answered the earlier one
      pending = { index, tail: running };
    } else if (row.kind === "says" || row.kind === "steps" || row.kind === "done") {
      if (pending !== undefined && !pending.tail) {
        out[pending.index] = true;
        pending = undefined;
      } else if (pending !== undefined && row.kind === "done") {
        pending.tail = false;
      }
      running = row.kind !== "done";
    }
  }
  return out;
}

/** The turn that is working now, for the chat's one working loop (the ledger's shimmer). */
export function workingId(items: readonly ChatItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    if (it?.kind === "assistant" && (it.phase === "working" || it.phase === "writing" || it.phase === "waiting")) return it.id;
  }
  return null;
}
