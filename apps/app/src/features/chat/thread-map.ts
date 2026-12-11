/**
 * Your Sylo's live thread (src/core's chat snapshot) as this app's chat items and presence: pure, so the link
 * (features/chat/link.ts) only keeps the memo and writes the stores.
 *
 * Your Sylo writes messages, not turns: each of its messages shows as a reply of its own, words only. While it
 * thinks or works with nothing written yet, a reply in waiting stands at the end, the errands it's on as its
 * steps; just after one of its messages lands it holds back a beat, as the next one or the turn's end usually
 * follows at once. Its open questions (choice cards) sit under its latest message when they came, and one
 * answered here keeps its receipt there after your Sylo closes it.
 *
 * The conversation is one, filed in threads (client protocol, rules 53 to 56): the screen shows one thread at a time,
 * the main chat or a side chat, and the reply in waiting stands in the thread of the newest message it answers.
 * A task your Sylo is on stays in the thread it was started from, so that thread shows it working until it ends.
 *
 * What your Sylo noted, changed or forgot in a reply sits under that reply as receipts (./noted/live.ts places them, and says where);
 * a turn that noted something and wrote nothing in the thread has them on a row of their own, where its reply would be.
 */
import { t } from "@lingui/core/macro";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { CardFrame } from "@sylo/protocol/client/frames";
import type { ChatSnapshot } from "@/core/chat/store";
import { isProgressKey, type StepView, type ThreadItem } from "@/core/chat/thread";
import type { ChoiceRequest, RequestAnswer } from "@/mock/cards/types";
import type { PresenceSnapshot } from "@/presence/store";
import { homeOf, type Reach, reachOf } from "../../core/chat/asks-by-chat.ts";
import { isAway, linkStateOf } from "../../core/chat/link-state.ts";
import { plainLine } from "../../fx/markdown.ts";
import { refsOf } from "./attachments/desk";
import { makingPictures } from "./cards/artifacts/picture-making";
import { artifactFromRef } from "./cards/artifacts/wire";
import { joinLegacySplit, partsOf, rowHolds } from "./legacy-split";
import { wordsUnderLatest } from "./message-words";
import type { DetailPlaced } from "./noted/detail-receipts";
import type { Placed } from "./noted/live";
import type { PagePlaced } from "./noted/page-receipts";
import type { NotedReceipt } from "./noted/receipt";
import type { TodoPlaced } from "./noted/todo-receipts";
import type { AssistantItem, ChatItem } from "./store";

/** The reply that stands at the end while your Sylo thinks or works with nothing written yet: each one's row id starts with it. */
export const WAITING_ID = "sylo:waiting";
export const isWaiting = (id: string) => id.startsWith(WAITING_ID);

/**
 * Where an ask stands: the chat it was drawn in (null: the main chat) and the row it was drawn under. A question drawn under a turn's reply in
 * waiting also keeps `after`, the message of the person's that turn answers: that row is no more once the turn writes (or a later turn
 * begins), and the receipt then stands under the turn's own reply, or right after that message when the turn wrote none. `afterSeq` is that message's `seq`
 * (client protocol, rule 18), the server's own order: with the message gone too, the receipt stands after the last row whose `seq` is lower. One clock, kept by
 * the server: no device time is compared with it, no number of deletions moves it, and no window of remembered neighbours can run out. `behind` is for the
 * message that has no `seq` yet (a send the server has not stored): the rows that came before it, nearest first (a few), until its `seq` arrives.
 */
export type Stand = { chat: string | null; row: string; after?: string; afterSeq?: number; behind?: readonly string[] };
/** How many rows before the asking message a stand remembers, while it has no `seq`. */
const BEHIND = 16;
/** The `seq` of a person's message, once the server has it (client protocol, rule 18). */
const askSeq = (it: ChatItem): number | undefined => (it.kind === "user" ? it.seq : undefined);
/** The ids of the rows before `at`, nearest first. */
const rowsBefore = (items: readonly ChatItem[], at: number): string[] =>
  items
    .slice(Math.max(0, at - BEHIND), Math.max(0, at))
    .map((it) => it.id)
    .reverse();

/** A question answered here, and where it stood when the person answered: its receipt is drawn there and nowhere else. */
export type Answered = { request: ChoiceRequest; at: number; answer: RequestAnswer; stand: Stand };

/** What the mapping remembers between snapshots. */
export type ThreadMemo = {
  /** When this device first saw something without a time of its own (a message on its way, a run, a card). */
  firstSeen: Map<string, number>;
  /** Receipts of the questions answered here, drawn where the question stood (`placeAsks`). Whether a question is settled is the store's (`settledCards`); this only draws what became of it. */
  answered: Map<string, Answered>;
  /** Which message each question was asked under, for a question that shows in the chat it names. */
  homes: Map<string, string>;
  /** Where each open question was last drawn: the one fact `recordAnswer` keeps its receipt by, written by `placeAsks` alone. */
  drawn: Map<string, Stand & { request: ChoiceRequest }>;
  /** The reply in waiting's row and the thread it stands in, until a message grows out of it. */
  waiting: { id: string; thread: string | null } | null;
  /** The row each of your Sylo's messages shows in, fixed when it's first seen being written. */
  rowOf: Map<string, string>;
  waits: number;
  /** Your Sylo's messages this device saw being written. */
  writing: Set<string>;
  /** The one it last saw land, on this device's clock, while the work that wrote it goes on. */
  landed: { key: string; at: number } | null;
  /** When the work shown last ended, while that end waits out SETTLE_MS. */
  endedAt: number | null;
  /** Each settled message's row, by the thread's item: the core keeps an item the same object until it changes. */
  rows: WeakMap<ThreadItem, ChatItem>;
};

export function newMemo(): ThreadMemo {
  return {
    firstSeen: new Map(),
    answered: new Map(),
    homes: new Map(),
    drawn: new Map(),
    waiting: null,
    rowOf: new Map(),
    waits: 0,
    writing: new Set(),
    landed: null,
    endedAt: null,
    rows: new WeakMap(),
  };
}

// After your Sylo's message lands, its next one or the turn's end usually follows at once: the reply in waiting holds back this long,
// so it never comes and goes between a reply's messages or after its last.
export const TYPING_GRACE_MS = 500;
// A little longer than your Sylo's quiet before it answers a burst of messages, so one sent mid-reply never blinks the hedgehog idle.
export const SETTLE_MS = 700;

export function seen(memo: ThreadMemo, key: string, now: number): number {
  const at = memo.firstSeen.get(key);
  if (at !== undefined) return at;
  memo.firstSeen.set(key, now);
  return now;
}

/**
 * Keeps an answer given here as a receipt, from now on, where the question stood when it was answered: the chat and the row `placeAsks` last
 * drew it in. A question never drawn was never shown, so there is nothing to keep a receipt of.
 */
export function recordAnswer(memo: ThreadMemo, card: CardFrame, answer: RequestAnswer, now: number) {
  const drawn = memo.drawn.get(card.cardId);
  if (drawn === undefined) return;
  memo.answered.set(card.cardId, {
    request: choiceOf(card),
    at: seen(memo, card.cardId, now),
    answer,
    stand: { chat: drawn.chat, row: drawn.row, after: drawn.after, afterSeq: drawn.afterSeq, behind: drawn.behind },
  });
}

/**
 * Whether the composer's stop has anything to stop: a turn running, or a reply being written. A background run alone is none: the thread
 * shows it as work going on (the reply in waiting below carries its step), but a stop from the composer stops the turn and runs carry on
 * (client protocol, rule 31), so offering it then would do nothing. A run's own Stop is on its page in Things.
 */
export function canStopTurn(snapshot: Pick<ChatSnapshot, "isReplying">): boolean {
  return snapshot.isReplying;
}

/** A task's progress line: a message of your Sylo's with a `progress-` id, which the loop writes while the task works (the client protocol: it is never a notification and never unread). */
const isProgressLine = (it: ThreadItem): boolean => it.kind === "sylo" && isProgressKey(it.key);
/**
 * A task's progress lines are no row: the chat holds the conversation, and what a task is doing now is its own live status (the Tasks button's line and the task's
 * detail, where its steps are rows), never a message at the end of the thread. A line stored by this or an older build is left out, so it neither draws nor splits a reply.
 */
function withoutProgress(items: readonly ThreadItem[]): readonly ThreadItem[] {
  return items.some(isProgressLine) ? items.filter((it) => !isProgressLine(it)) : items;
}

/**
 * One thread of the conversation as this app's chat items: your messages, your Sylo's replies, and the reply in waiting. `placed` is
 * where the receipts for what your Sylo noted show (./noted/live.ts), when there are any. `holding`: the snapshot is the one pacing shows
 * (./pacing), and messages of your Sylo's in this thread are being held back a beat, so the dots stand at the end.
 */
export function threadItems(
  snapshot: ChatSnapshot,
  memo: ThreadMemo,
  now: number,
  thread: string | null = null,
  placed?: Placed,
  pages?: PagePlaced,
  holding = false,
  details?: DetailPlaced,
  todos?: TodoPlaced,
  reach: Reach = reachOf(snapshot, thread),
): { items: ChatItem[]; activeTurnId: string | null; recheckAt?: number } {
  const items: ChatItem[] = [];
  let streaming: string | null = null;
  const answering = snapshot.items.findLast((it) => it.kind === "person");
  const inThread = (it: { thread?: string }) => (it.thread ?? null) === thread;
  // a reply the old loop stored one message per paragraph is one row again (./legacy-split); a task's progress line draws no row (`withoutProgress`)
  for (const it of joinLegacySplit(withoutProgress(snapshot.items))) {
    if (it.kind === "gap" || !inThread(it)) continue;
    // a settled message that hasn't changed is the row it was: nothing in it hangs on the time
    const known = memo.rows.get(it);
    if (known && !memo.writing.has(it.key)) {
      items.push(known);
      continue;
    }
    const at = it.at ?? seen(memo, it.key, now);
    if (it.kind === "person") {
      // the chip on your bubble is your Sylo's reaction to your words; `reaction` here is your own, which no screen shows on them
      const sylos = it.syloReaction === undefined ? null : { reaction: it.syloReaction };
      const carried = it.attachments ?? (it.attachmentIds === undefined ? undefined : refsOf(it.attachmentIds));
      const mine = {
        ...(it.seq === undefined ? null : { seq: it.seq }),
        ...(it.importSource === undefined ? null : { importSource: it.importSource }),
        ...(it.replyToId === undefined ? null : { replyToId: it.replyToId }),
        ...(carried === undefined || carried.length === 0 ? null : { attachments: carried }),
        ...(it.voice === undefined ? null : { voice: it.voice }),
        ...(it.receipt === undefined ? null : { receipt: it.receipt }),
      };
      const row: ChatItem = { kind: "user", id: it.key, text: it.text, at, ...(it.status === "sent" ? null : { delivery: it.status }), ...mine, ...sylos };
      memo.rows.set(it, row);
      items.push(row);
      continue;
    }
    // the first message written after the reply in waiting grows out of it: one row, from the dots to the words
    if (it.isStreaming && !memo.rowOf.has(it.key)) {
      const row = memo.waiting?.thread === thread ? memo.waiting.id : it.key;
      memo.rowOf.set(it.key, row);
      if (row !== it.key) memo.waiting = null;
    }
    const id = memo.rowOf.get(it.key) ?? it.key;
    if (it.isStreaming) {
      streaming = id;
      memo.writing.add(it.key);
    } else if (memo.writing.delete(it.key)) memo.landed = { key: it.key, at: now };
    const parts = partsOf(it);
    const joined =
      parts === undefined
        ? undefined
        : { seqs: parts.seqs, serverIds: parts.keys, ...(parts.reactedSeqs.length === 0 ? null : { reactedSeqs: parts.reactedSeqs }) };
    const row: AssistantItem = {
      ...reply(id, it.text, at, it.isStreaming, now),
      serverId: it.key,
      ...(it.runId === undefined ? null : { runId: it.runId }),
      ...(it.seq === undefined ? null : { seq: it.seq }),
      ...(it.importSource === undefined ? null : { importSource: it.importSource }),
      ...(joined === undefined ? null : joined),
      ...(it.reaction === undefined ? null : { reaction: it.reaction }),
      ...(it.artifacts === undefined ? null : { artifacts: documentCards(it.artifacts, it.goneArtifacts) }),
    };
    if (!it.isStreaming) memo.rows.set(it, row);
    items.push(row);
  }
  const state = snapshot.presence?.state;
  // the dots mean one thing: the main thread is producing a message. Presence `working` is a task's or a command's work with no turn on it: it is no reason for dots
  // (a message of yours still waiting for its answer, below, keeps them)
  const composing = snapshot.isOpen && (state === "thinking" || state === "making");
  const working = snapshot.isOpen && state === "working";
  const writingElsewhere = snapshot.items.some((it) => it.kind === "sylo" && it.isStreaming && !inThread(it));
  const last = items.at(-1);
  // a message of yours here that nothing answered keeps the dots under it while your Sylo is busy anywhere, whatever another chat writes: delivered (it waits
  // for its turn, maybe behind another chat's), or the newest read of any chat (the turn on it is the latest started; an older one's turn ended wordless)
  const newestRead = snapshot.items.reduce<number | undefined>((seq, it) => (it.kind === "person" && it.receipt === "read" ? (it.seq ?? seq) : seq), undefined);
  const waits = (it: ThreadItem | undefined): boolean =>
    it?.kind === "person" &&
    (it.receipt === "delivered" || (it.receipt === "read" && it.seq !== undefined && newestRead === it.seq)) &&
    it.syloReaction === undefined;
  const waitsHere = last?.kind === "user" && !last.bySylo && !last.pasted && waits(lastPersonOrSylo(snapshot.items, thread));
  // a message waiting in another chat has the dots: never under this chat's finished reply, even when this chat holds the newest message
  const waitsElsewhere = threadsWaiting(snapshot.items, waits).some((other) => other !== thread);
  const answersHere = waitsHere || (!waitsElsewhere && !writingElsewhere && (answering === undefined || inThread(answering)));
  const busy = composing || (working && last?.kind === "user");
  // `holding`: messages of your Sylo's wait their beat (./pacing), and the dots stand in this thread meanwhile, busy or not
  if (!busy && !holding) {
    memo.waiting = null;
    memo.landed = null;
  }
  const turnSteps = snapshot.steps.filter(inThread);
  // the beat after a message lands holds only while that message ends the thread; a step shows the ledger at once
  const beatEnds =
    memo.landed && last?.kind === "assistant" && rowHolds(last, { key: memo.landed.key }) && turnSteps.length === 0 ? memo.landed.at + TYPING_GRACE_MS : 0;
  const wanted = (holding && !streaming) || (busy && !streaming && answersHere);
  const inBeat = wanted && !holding && now < beatEnds;
  if (wanted && !inBeat) {
    const since = snapshot.presence?.since ?? now;
    const waiting = memo.waiting?.thread === thread ? memo.waiting : { id: `${WAITING_ID}:${++memo.waits}`, thread };
    memo.waiting = waiting;
    const afterSylo = items.at(-1)?.kind === "assistant";
    items.push({
      ...reply(waiting.id, "", since, true, now),
      // the steps of its work are on its task, never in the thread: the dots stand until it writes
      phase: "waiting",
      firstEventAt: null,
      afterSylo,
    });
  }
  // in the beat, the message that just landed stays the active reply: the turn is still on
  const beatRow = inBeat ? (last?.id ?? null) : null;
  // a question sits in the chat it was asked in: a card names its thread, and none names the main chat (client protocol, rule 33)
  withQuestions(items, snapshot, memo, now, holding, reach);
  const active = streaming ?? (memo.waiting && items.at(-1)?.id === memo.waiting.id ? memo.waiting.id : beatRow);
  if (active !== null && turnSteps.length > 0) withMaking(items, active, turnSteps);
  if (placed !== undefined) withNoted(items, placed, thread, now);
  if (pages !== undefined) withPaged(items, pages, thread, now);
  if (details !== undefined) withDetailed(items, details, thread, now);
  if (todos !== undefined) withTodoed(items, todos, thread, now);
  return { items: wordsUnderLatest(items), activeTurnId: active, ...(inBeat ? { recheckAt: beatEnds } : null) };
}

/**
 * A picture the turn is making holds its place on the row the turn's reply is being written in (the reply in waiting, then the message that grows out of it), in the
 * shape its step names. The message that carries the picture is that same row (`memo.rowOf`), and once it lands the turn's steps are its own and the place is gone:
 * the picture is drawn where its place stood, in the same card (./cards/TurnCards.tsx keys a turn's pictures by their order, ./cards/artifacts/picture-making.ts).
 */
function withMaking(items: ChatItem[], active: string, steps: readonly StepView[]) {
  const making = makingPictures(steps);
  if (making.length === 0) return;
  const at = items.findLastIndex((it) => it.id === active);
  const row = items[at];
  if (row?.kind !== "assistant") return;
  items[at] = { ...row, artifacts: [...(row.artifacts ?? []), ...making] };
}

/** The last message of `thread` (the main chat when null), yours or your Sylo's. */
function lastPersonOrSylo(items: readonly ThreadItem[], thread: string | null): ThreadItem | undefined {
  return items.findLast((it) => (it.kind === "person" || it.kind === "sylo") && !isProgressLine(it) && (it.thread ?? null) === thread);
}

/** The chats whose last message is one of yours that `waits` says is waiting or being answered. */
function threadsWaiting(items: readonly ThreadItem[], waits: (it: ThreadItem) => boolean): (string | null)[] {
  const lastOf = new Map<string | null, ThreadItem>();
  for (const it of items) {
    if ((it.kind === "person" || it.kind === "sylo") && !isProgressLine(it)) lastOf.set(it.thread ?? null, it);
  }
  return [...lastOf].flatMap(([chat, it]) => (waits(it) ? [chat] : []));
}

/** Every message id a row answers to: its own, and for a reply joined from old split messages (./legacy-split) each of its parts'. A user row answers to its row id. */
function ownIds(it: ChatItem): readonly string[] {
  if (it.kind !== "assistant") return [it.id];
  return it.serverIds ?? (it.serverId === undefined ? [] : [it.serverId]);
}

/** The receipts placed under a row, by any message it is made of: a turn's receipts stand under its last message, which a joined row holds with the rest. */
function receiptsUnder<R>(under: ReadonlyMap<string, readonly R[]>, it: AssistantItem): readonly R[] | undefined {
  const placed = ownIds(it).filter((id) => under.has(id));
  return placed.length === 0 ? undefined : placed.flatMap((id) => under.get(id) ?? []);
}

/**
 * Puts each receipt where it shows in this thread: under the message of your Sylo's it belongs to, or on a row of its own after the
 * message it follows. The rows are built anew each time, and `shareItems` hands back the earlier object for each that reads the same.
 */
function withNoted(items: ChatItem[], placed: Placed, thread: string | null, now: number) {
  if (placed.under.size > 0) {
    for (const [i, it] of items.entries()) {
      const noted = it.kind === "assistant" ? receiptsUnder(placed.under, it) : undefined;
      if (it.kind === "assistant" && noted !== undefined) items[i] = { ...it, noted: [...noted] };
    }
  }
  // newest first, so rows that follow one message end up in the order they came
  for (const row of [...placed.loose].reverse()) {
    if (row.thread !== thread) continue;
    const at = row.after === null ? -1 : items.findIndex((it) => (it.kind === "assistant" ? rowHolds(it, { key: row.after as string }) : it.id === row.after));
    if (row.after !== null && at < 0) continue;
    items.splice(at + 1, 0, { ...reply(row.id, "", row.at, false, now), noted: [...row.receipts] });
  }
}

/** Puts each page receipt where it shows in this thread, as `withNoted` puts the notes' (./noted/page-receipts.ts). */
function withPaged(items: ChatItem[], placed: PagePlaced, thread: string | null, now: number) {
  if (placed.under.size > 0) {
    for (const [i, it] of items.entries()) {
      const paged = it.kind === "assistant" ? receiptsUnder(placed.under, it) : undefined;
      if (it.kind === "assistant" && paged !== undefined) items[i] = { ...it, paged: [...paged] };
    }
  }
  for (const row of [...placed.loose].reverse()) {
    if (row.thread !== thread) continue;
    const at = row.after === null ? -1 : items.findIndex((it) => (it.kind === "assistant" ? rowHolds(it, { key: row.after as string }) : it.id === row.after));
    if (row.after !== null && at < 0) continue;
    items.splice(at + 1, 0, { ...reply(row.id, "", row.at, false, now), paged: [...row.receipts] });
  }
}

/** Puts each details receipt where it shows in this thread, as `withNoted` puts the notes' (./noted/detail-receipts.ts). */
function withDetailed(items: ChatItem[], placed: DetailPlaced, thread: string | null, now: number) {
  if (placed.under.size > 0) {
    for (const [i, it] of items.entries()) {
      const detailed = it.kind === "assistant" ? receiptsUnder(placed.under, it) : undefined;
      if (it.kind === "assistant" && detailed !== undefined) items[i] = { ...it, detailed: [...detailed] };
    }
  }
  for (const row of [...placed.loose].reverse()) {
    if (row.thread !== thread) continue;
    const at = row.after === null ? -1 : items.findIndex((it) => (it.kind === "assistant" ? rowHolds(it, { key: row.after as string }) : it.id === row.after));
    if (row.after !== null && at < 0) continue;
    items.splice(at + 1, 0, { ...reply(row.id, "", row.at, false, now), detailed: [...row.receipts] });
  }
}

/** Puts each to-do or reminder card where it shows in this thread, as `withNoted` puts the notes' (./noted/todo-receipts.ts). */
function withTodoed(items: ChatItem[], placed: TodoPlaced, thread: string | null, now: number) {
  if (placed.under.size > 0) {
    for (const [i, it] of items.entries()) {
      const todoed = it.kind === "assistant" ? receiptsUnder(placed.under, it) : undefined;
      if (it.kind === "assistant" && todoed !== undefined) items[i] = { ...it, todoed: [...todoed] };
    }
  }
  for (const row of [...placed.loose].reverse()) {
    if (row.thread !== thread) continue;
    const at = row.after === null ? -1 : items.findIndex((it) => (it.kind === "assistant" ? rowHolds(it, { key: row.after as string }) : it.id === row.after));
    if (row.after !== null && at < 0) continue;
    items.splice(at + 1, 0, { ...reply(row.id, "", row.at, false, now), todoed: [...row.receipts] });
  }
}

/**
 * Every receipt the rows show, by its id: what is said aloud is worked out against these at the next mirror (./noted/words.ts
 * `tellReceipts`). A reply still being written shows none yet (its receipts are drawn once its words are whole), so one is told
 * after the reply it belongs to has been read out, never before.
 */
export function receiptsShown(items: readonly ChatItem[]): Map<string, NotedReceipt> {
  const shown = new Map<string, NotedReceipt>();
  for (const it of items) {
    if (it.kind === "assistant" && it.textDone) for (const receipt of it.noted ?? []) shown.set(receipt.id, receipt);
  }
  return shown;
}

/**
 * `next` with each item that reads as it did given back as the earlier object, so only the rows that changed render again; `prev` itself
 * when none changed, so nothing does.
 */
export function shareItems(prev: ChatItem[], next: ChatItem[]): ChatItem[] {
  // nearly always the rows stand where they stood (a streamed word changes the last): each is looked for in its own place first, and the
  // whole list is read into a map only for a row that moved
  let before: Map<string, ChatItem> | undefined;
  const earlier = (it: ChatItem, at: number): ChatItem | undefined => {
    const there = prev[at];
    if (there?.id === it.id) return there;
    before ??= new Map(prev.map((each) => [each.id, each]));
    return before.get(it.id);
  };
  const shared = next.map((it, at) => {
    const was = earlier(it, at);
    if (!was || was === it) return it;
    // words that didn't grow keep the moment they last grew (StreamingText's catch-up reads it)
    const kept = it.kind === "assistant" && was.kind === "assistant" && it.text === was.text ? { ...it, textAt: was.textAt } : it;
    return same(was, kept) ? was : kept;
  });
  return shared.length === prev.length && shared.every((it, i) => it === prev[i]) ? prev : shared;
}

/** Deep equality for plain data (the chat's items). */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function reply(id: string, text: string, at: number, streaming: boolean, now: number): AssistantItem {
  return {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text,
    textAt: streaming ? now : at,
    textDone: !streaming,
    phase: streaming ? "writing" : "done",
    completedAt: streaming ? null : at,
    // your Sylo says when a message came, not how long it took
    workedMs: null,
  };
}

/** The cards of the documents under a message of your Sylo's (client protocol, rule 432): each as it stands now, or no longer kept once your Sylo says it is gone. */
function documentCards(refs: readonly ArtifactRef[], gone: readonly string[] = []): NonNullable<AssistantItem["artifacts"]> {
  return refs.map((ref) => ({ artifact: { ...artifactFromRef(ref), ...(gone.includes(ref.id) ? { state: "gone" as const } : null) }, at: Date.parse(ref.at) }));
}

/**
 * Where the asks and their outcomes stand in the chat on screen, and the one place that decides it: the open questions (client protocol,
 * rule 33) and the receipts of the ones answered here are placed together, so a receipt is never found anywhere its question was not.
 *
 * The chat of a question is `homeOf` (the one it names, or the chat on screen when that one can't be opened, as for the badge, the dots and the
 * dock). In the chat it names a question is pinned for good under the latest reply shown when it arrives. A card names no message, so while
 * messages are held back a beat (`holding`, ./pacing) the card may belong to one of those: a card with no place yet waits, unseen, until nothing
 * is held, and then takes its place under the latest reply, held ones included. A question shown here only because its own chat can't be
 * opened is drawn under the latest reply of the moment and pinned to nothing, so it takes its own chat's place once that opens.
 *
 * Each question drawn leaves its stand (`memo.drawn`: the chat and the row), and its receipt is drawn at that stand, in that chat alone: a
 * receipt is never worked out again from a pin or a reach, which can have moved on since.
 */
function placeAsks(
  snapshot: Pick<ChatSnapshot, "cards" | "settledCards" | "answeredCards">,
  items: readonly ChatItem[],
  memo: ThreadMemo,
  now: number,
  holding: boolean,
  reach: Reach,
) {
  const chat = reach.shown;
  // the open cards leave out the ones this device settled
  const cards = snapshot.cards.filter((card) => homeOf(card.thread, reach) === chat);
  const lastReply = [...items].reverse().find((it) => it.kind === "assistant" && it.id !== memo.waiting?.id);
  // a stand holds only while its question is drawn in that chat: one that left this chat leaves no stand here
  for (const [id, stand] of memo.drawn) {
    if (stand.chat !== chat || cards.some((card) => card.cardId === id)) continue;
    // a question that is open in no chat, which this device did not settle, ended without this device: answered elsewhere (your Sylo says so, with the
    // choices), or closed unanswered (the idle tail, a stop, a sixth question). It stays where it stood and says which, never vanishing with nothing
    // said (client protocol, rule 34)
    const ended = !snapshot.cards.some((card) => card.cardId === id) && !snapshot.settledCards.has(id) && !memo.answered.has(id);
    if (ended) {
      const picked = snapshot.answeredCards.get(id);
      const answer: RequestAnswer = picked === undefined ? { outcome: "expired", at: now } : { outcome: "done", at: now, picked: [...picked] };
      memo.answered.set(id, {
        request: stand.request,
        at: seen(memo, id, now),
        answer,
        stand: { chat, row: stand.row, after: stand.after, afterSeq: stand.afterSeq, behind: stand.behind },
      });
    }
    memo.drawn.delete(id);
  }
  // A question asked while a message of the person's still waits for its first words is that turn's, and it stands after that message: under the reply in
  // waiting, which becomes the turn's reply when it is written. The latest reply there is then belongs to an earlier turn, and a question pinned under it
  // would be drawn above the very message that asked it (the buttons above the words they answer) for as long as the chat lasts. Until the turn has
  // a reply of its own the question is pinned to nothing, so it takes that reply once it exists.
  const turnOpen = items.findLastIndex((it) => it.kind === "user") > items.findLastIndex((it) => it.kind === "assistant" && it.id !== memo.waiting?.id);
  const theTurn = memo.waiting?.id ?? WAITING_ID;
  const askedItem = items.findLast((it) => it.kind === "user");
  const askedBy = askedItem?.id;
  const askedSeq = askedItem === undefined ? undefined : askSeq(askedItem);
  // in the chat it names: pinned under a reply of this chat; elsewhere: drawn under the latest one, pinned to nothing
  const named = (card: CardFrame) => cardThread(card) === chat;
  for (const card of cards) {
    if (named(card) && !memo.homes.has(card.cardId) && lastReply && !holding && !turnOpen) memo.homes.set(card.cardId, lastReply.id);
  }
  type Entry = NonNullable<AssistantItem["requests"]>[number];
  const under = new Map<string, Entry[]>();
  // A receipt whose row is no more (the reply in waiting a turn's question stood under) settles onto the turn's own reply the first time that reply is there:
  // the stand is rewritten to its id, so deleting the message that asked cannot move it afterwards. With no reply of the turn, it is a row of its own right
  // after the message that asked or, with that message gone too, after the nearest row that stood before it (`Stand.behind`, ids: no clock is read). A receipt
  // never falls to the end of the chat, below every message that came after.
  const anchor = new Map<string, string | null>();
  const placeOf = (cardId: string, a: Answered): string => {
    const stand = a.stand;
    if (stand.after === undefined || items.some((it) => it.id === stand.row)) return stand.row;
    const asked = items.findIndex((it) => it.id === stand.after);
    if (asked >= 0) {
      for (let i = asked + 1; i < items.length && items[i].kind !== "user"; i++) {
        if (items[i].kind === "assistant") {
          memo.answered.set(cardId, { ...a, stand: { ...stand, row: items[i].id } });
          return items[i].id;
        }
      }
      // the asking message is still there, for the day it is deleted: its `seq` once the server has it, the rows before it until then
      const seq = askSeq(items[asked]);
      if (seq !== undefined) {
        if (stand.afterSeq !== seq || stand.behind) memo.answered.set(cardId, { ...a, stand: { ...stand, afterSeq: seq, behind: undefined } });
      } else {
        const behind = rowsBefore(items, asked);
        if (!stand.behind || behind.length !== stand.behind.length || behind.some((id, i) => id !== stand.behind?.[i])) {
          memo.answered.set(cardId, { ...a, stand: { ...stand, behind } });
        }
      }
      anchor.set(stand.row, stand.after);
      return stand.row;
    }
    // the asking message is gone: after the last row the server put before it (by `seq`), or the nearest remembered row for a message with no `seq`
    const afterSeq = stand.afterSeq;
    const near =
      afterSeq !== undefined
        ? items.findLast((it) => it.seq !== undefined && it.seq < afterSeq)?.id
        : stand.behind?.find((id) => items.some((it) => it.id === id));
    anchor.set(stand.row, near ?? null);
    return stand.row;
  };
  const add = (row: string, entry: Entry) => under.set(row, [...(under.get(row) ?? []), entry]);
  for (const card of cards) {
    if (holding && !memo.homes.has(card.cardId)) continue;
    const pinned = named(card) ? memo.homes.get(card.cardId) : undefined;
    const row = pinned ?? (turnOpen ? theTurn : (lastReply?.id ?? theTurn));
    memo.drawn.set(card.cardId, {
      chat,
      row,
      request: choiceOf(card),
      ...(pinned === undefined && turnOpen && askedBy !== undefined
        ? {
            after: askedBy,
            ...(askedSeq === undefined
              ? {
                  behind: rowsBefore(
                    items,
                    items.findIndex((it) => it.id === askedBy),
                  ),
                }
              : { afterSeq: askedSeq }),
          }
        : {}),
    });
    add(row, { request: choiceOf(card), at: seen(memo, card.cardId, now) });
  }
  for (const [cardId, a] of memo.answered) {
    // a question the server ended is no settled card of this device's (`settledCards`), and its receipt stands all the same
    if ((snapshot.settledCards.has(cardId) || snapshot.answeredCards.has(cardId) || a.answer.outcome === "expired") && a.stand.chat === chat)
      add(placeOf(cardId, a), { request: a.request, at: a.at, answer: a.answer });
  }
  return { under, anchor };
}

/** Puts the asks and their receipts on the rows they stand under (`placeAsks`), a row of their own when that reply is not in this chat's rows. */
function withQuestions(
  items: ChatItem[],
  snapshot: Pick<ChatSnapshot, "cards" | "settledCards" | "answeredCards">,
  memo: ThreadMemo,
  now: number,
  holding: boolean,
  reach: Reach,
) {
  const { under, anchor } = placeAsks(snapshot, items, memo, now, holding, reach);
  for (const [row, requests] of under) {
    const i = items.findIndex((it) => it.id === row);
    const found = i >= 0 ? items[i] : undefined;
    if (found?.kind === "assistant") items[i] = { ...found, requests };
    else {
      const own = { ...reply(row, "", requests[0]?.at ?? now, false, now), requests };
      const at = anchor.has(row) ? (anchor.get(row) === null ? -1 : items.findIndex((it) => it.id === anchor.get(row))) : undefined;
      if (at !== undefined && (at >= 0 || anchor.get(row) === null)) items.splice(at + 1, 0, own);
      else items.push(own);
    }
  }
}

/** A side thread as the sidebar lists it: its first words (its title until renamed), when its first message was written, and when it last moved. */
export type ThreadSummary = { id: string; firstText: string | null; firstAt: number; lastAt: number; lastReplySeq: number };

/** The side threads the conversation holds, in the order they began; the main thread isn't one. */
export function sideThreads(snapshot: ChatSnapshot, memo: ThreadMemo, now: number): ThreadSummary[] {
  const found = new Map<string, ThreadSummary>();
  for (const it of snapshot.items) {
    if (it.kind === "gap" || it.thread === undefined) continue;
    const at = it.at ?? seen(memo, it.key, now);
    const summary = found.get(it.thread) ?? { id: it.thread, firstText: null, firstAt: at, lastAt: at, lastReplySeq: 0 };
    found.set(it.thread, {
      ...summary,
      firstText: summary.firstText ?? (it.kind === "person" ? it.text : null),
      firstAt: Math.min(summary.firstAt, at),
      lastAt: Math.max(summary.lastAt, at),
      lastReplySeq: it.kind === "sylo" && !it.isStreaming && !isProgressLine(it) ? Math.max(summary.lastReplySeq, it.seq ?? 0) : summary.lastReplySeq,
    });
  }
  return [...found.values()];
}

/** The newest seq the snapshot holds, of any message in any thread (the conversation's own numbering): 0 for none. */
export function newestSeq(snapshot: ChatSnapshot): number {
  let latest = 0;
  for (const it of snapshot.items) {
    if (it.kind !== "gap") latest = Math.max(latest, it.seq ?? 0);
  }
  return latest;
}

/** The seq of your Sylo's newest finished reply in the main thread, 0 without one. */
export function mainReplySeq(snapshot: ChatSnapshot): number {
  let latest = 0;
  for (const it of snapshot.items) {
    if (it.kind === "sylo" && !it.isStreaming && it.thread === undefined && !isProgressLine(it)) latest = Math.max(latest, it.seq ?? 0);
  }
  return latest;
}

/** A reaction an earlier build kept on this device only, on your Sylo's message `seq`; `send` when your Sylo shows none there. */
export type LegacyReaction = { key: string; seq: number; emoji: string; thread?: string; send: boolean };

/**
 * The reactions in `kept` (by the message's key) on your Sylo's messages the snapshot holds: what goes up to your Sylo once its sync is
 * over. One where your Sylo already shows a reaction is only let go: the reaction it keeps is the newer.
 */
export function legacyReactions(snapshot: ChatSnapshot, kept: Readonly<Record<string, string>>): LegacyReaction[] {
  return snapshot.items.flatMap((it) => {
    if (it.kind !== "sylo" || it.seq === undefined) return [];
    const emoji = kept[it.key];
    if (emoji === undefined) return [];
    return [{ key: it.key, seq: it.seq, emoji, ...(it.thread === undefined ? null : { thread: it.thread }), send: it.reaction === undefined }];
  });
}

/** The keys of your Sylo's messages being written now. */
export function writingKeys(snapshot: ChatSnapshot): Set<string> {
  return new Set(snapshot.items.flatMap((it) => (it.kind === "sylo" && it.isStreaming ? [it.key] : [])));
}

/**
 * The words of your Sylo's messages in `thread` that were being written at the last snapshot (`writing`) and have landed whole since:
 * what a screen reader reads out. Replayed history was never written here, so it's never read out.
 */
export function landedWords(snapshot: ChatSnapshot, writing: ReadonlySet<string>, thread: string | null): string[] {
  return snapshot.items.flatMap((it) =>
    it.kind === "sylo" && !it.isStreaming && it.text && writing.has(it.key) && (it.thread ?? null) === thread ? [it.text] : [],
  );
}

/** Your Sylo's reactions to the person's messages, by the message's key: what `landedSyloReaction` reads the next snapshot against. */
export function syloReactions(snapshot: ChatSnapshot): Map<string, string> {
  const found = new Map<string, string>();
  for (const it of snapshot.items) {
    if (it.kind === "person" && it.syloReaction !== undefined) found.set(it.key, it.syloReaction);
  }
  return found;
}

/**
 * Your Sylo's reaction to the person's newest message in `thread`, when it wasn't on it at the last snapshot (`before`) or was another: what
 * a screen reader is told as it lands. One on an earlier message is heard when that message is read.
 */
export function landedSyloReaction(snapshot: ChatSnapshot, before: ReadonlyMap<string, string>, thread: string | null): string | null {
  const latest = snapshot.items.findLast((it) => it.kind === "person" && (it.thread ?? null) === thread);
  if (latest?.kind !== "person" || latest.syloReaction === undefined) return null;
  return before.get(latest.key) === latest.syloReaction ? null : latest.syloReaction;
}

/**
 * One mirror's turn at telling your Sylo's reactions: `told` is the one to say now, `reacted` what the next turn reads against (`before`).
 * What a sync brings is history, so nothing is told until the connection has caught up, and the first snapshot after only sets the mark.
 */
export function tellSyloReaction(
  snapshot: ChatSnapshot,
  before: ReadonlyMap<string, string> | null,
  thread: string | null,
): { told: string | null; reacted: ReadonlyMap<string, string> | null } {
  // a sealed Sylo without keys ends its sync having read nothing, and sends the rest of it once keys come (client protocol, rule 48)
  if (!snapshot.isSynced || snapshot.isSyncHeld) return { told: null, reacted: null };
  return { told: before ? landedSyloReaction(snapshot, before, thread) : null, reacted: syloReactions(snapshot) };
}

/** The chat a question was asked in: a side chat's id, or null for the main chat, which a card with no thread names (client protocol, rule 33). */
export function cardThread(card: CardFrame): string | null {
  return card.thread ?? null;
}

export function choiceOf(card: CardFrame): ChoiceRequest {
  return {
    kind: "choice",
    id: card.cardId,
    question: card.note ? `${card.title} ${card.note}` : card.title,
    options: card.options.map((o) => ({ id: o.id, label: o.label })),
    multi: card.multiple,
  };
}

/** A label your Sylo wrote for the header, as every screen draws one (no emoji, Markdown mark or stray symbol); undefined when nothing of it is a word. */
function shown(label: string | undefined): string | undefined {
  const words = label === undefined ? "" : plainLine(label);
  return words === "" ? undefined : words;
}

/**
 * What waits on the person in the chat on screen, which is all its presence may say of the person being needed: `asks` is how many of the one list of
 * what waits where (core/chat/asks-by-chat.ts `asksOwnedBy`) belong to this chat, `rows` whether its own rows hold a need (a card, a hand-over, a wheel
 * in their hands). Your Sylo's `needs-you` presence is for every chat at once, so it says "Needs you" here only when something here does.
 */
export type ChatNeeds = { readonly asks: number; readonly rows: boolean };

/** Your Sylo's presence as the hedgehog shows it in this chat: thinking, working on something, needing you, asleep, or offline. */
export function presenceOf(snapshot: ChatSnapshot, needs: ChatNeeds): Partial<PresenceSnapshot> {
  const p = snapshot.presence;
  const clear = { activity: null, pendingApprovals: 0, approvalKind: undefined, takeover: null, lastReplyNeedsApproval: false, isOffline: isOffline(snapshot) };
  const run = snapshot.runs[0];
  switch (p?.state) {
    case "thinking": {
      // it thinks until it starts something or writes, then works at its laptop until the turn ends, between its messages too;
      // strictly after `since`: the server's clock can give the message just before the turn the same time
      const running = [...snapshot.steps].reverse().find((s) => s.state === "running");
      const writing = snapshot.items.some((it) => it.kind === "sylo" && it.isStreaming);
      const started = writing || snapshot.steps.length > 0 || snapshot.items.some((it) => it.kind === "sylo" && it.at !== undefined && it.at > p.since);
      // a label of your Sylo's own while it thinks is a call waiting on the person's answer on their Mac (client protocol, rule 83): it
      // says so over the step it waits in, which is still running, and over words being written
      const label = shown(p.label) ?? (writing ? "Writing" : (shown(running?.label) ?? (started ? t`Working on it` : "Thinking")));
      // the step it is on, its own, for the header's line (a wait on the Mac's answer and words being written say more)
      const step = p.label === undefined && !writing ? shown(running?.label) : undefined;
      return {
        ...clear,
        activity: { label, reading: false, turn: true, ...(started ? null : { thinking: true }), ...(step === undefined ? null : { step }) },
        podState: "working",
      };
    }
    case "working":
    case "making":
      return {
        ...clear,
        activity: { label: shown(p.label) ?? shown(run?.label) ?? shown(run?.title) ?? t`Working on it`, reading: false },
        podState: "working",
      };
    case "needs-you":
      // another chat's ask is no hand up here (client protocol, rule 33): the chat's own count, or what its rows hold
      if (needs.asks === 0 && !needs.rows) return { ...clear, podState: "awake" };
      return { ...clear, pendingApprovals: Math.max(1, needs.asks), approvalKind: "other", lastReplyNeedsApproval: true, podState: "awake" };
    case "sleeping":
      return { ...clear, podState: "sealed" };
    default:
      return { ...clear, podState: "awake" };
  }
}

/**
 * Offline when the phone can't reach its Sylo (the connection's word, which the edge's health check, the platform's network events and the open
 * socket's own liveness feed: core/chat/connection.ts), or once a reconnect has failed too, or it can't sign in. A restart's quick reconnect (one
 * retry, then connecting again) never greys the hedgehog, which keeps the state it last heard meanwhile (client protocol, rule 25): the edge
 * answers its health check through one.
 */
export function isOffline(snapshot: Pick<ChatSnapshot, "isOpen" | "status"> & { readonly isLinkDown?: true }): boolean {
  const state = linkStateOf(snapshot);
  // the hedgehog also greys when it can't sign in or the app is too old (client protocol, rule 25 keeps a restart's quick reconnect out of it)
  return isAway(state) || state === "blocked";
}

/**
 * What the hedgehog shows next, from `presenceOf`'s `next`: work shows as ended only once it has stayed ended for SETTLE_MS, so back-to-back
 * turns never blink it idle; needing you, sealing and going offline show at once. `recheckAt`: when to ask again if nothing changes before.
 */
export function settledPresence(
  shown: PresenceSnapshot,
  next: Partial<PresenceSnapshot>,
  memo: ThreadMemo,
  now: number,
): { presence: Partial<PresenceSnapshot>; recheckAt?: number } {
  const ending = shown.activity !== null && next.activity === null && next.podState === "awake" && !next.isOffline && !next.pendingApprovals;
  if (!ending) {
    memo.endedAt = null;
    return { presence: next };
  }
  memo.endedAt ??= now;
  const at = memo.endedAt + SETTLE_MS;
  if (now >= at) {
    memo.endedAt = null;
    return { presence: next };
  }
  return { presence: { ...next, activity: shown.activity, podState: shown.podState }, recheckAt: at };
}
