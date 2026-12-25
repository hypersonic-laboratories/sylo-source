/**
 * The live chat's own state: which src/core chat is linked, and what the mapping remembers. Sending, stopping, reacting and
 * answering a question go through here (the chat store calls in); features/chat/link.ts mirrors what comes back.
 * Apart from the store, so the store and the mirror don't import each other.
 */
import type { ThreadChange, Where } from "@sylo/protocol/client/session";

import { MOCK } from "@/api/config";
import { bindGhostPort } from "@/core/chat/ghost-store";
import { type KeptSend, keepEarly } from "@/core/chat/kept-outbox";
import type { ChatStore as CoreChat } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import type { RequestAnswer } from "@/mock/cards/types";
import { useSession } from "@/session/session";
import { whenAcked } from "../things/prefill";

import { keepSent } from "./attachments/desk";
import type { Uploading } from "./attachments/staging";
import { aboutTask } from "./reference";
import { dropAim, setAim, takeAim } from "./run-aim";
import { type LineMessage, SendLine } from "./send-line";
import { cardThread, newMemo, recordAnswer, type ThreadMemo } from "./thread-map";

let linked: CoreChat | null = null;
/** Whose chat it is: what the side chats keep on the device is stamped with it (features/sidechats/kept.ts). */
let account = "";
let memo: ThreadMemo = newMemo();
let changed: () => void = () => {};
/** The side chat on screen: the thread what the person writes goes to; null for the main chat. */
let thread: string | null = null;

/** Who wants to know when a chat links or lets go (`subscribeLive`): what a screen reads of the linked chat at render is stale if it only reads once. */
const linkListeners = new Set<() => void>();
function linkChanged() {
  for (const listener of [...linkListeners]) listener();
}

/** `listener` is called each time a chat links or lets go (the sign-out too). Returns the unsubscribe. */
export function subscribeLive(listener: () => void): () => void {
  linkListeners.add(listener);
  return () => {
    linkListeners.delete(listener);
  };
}

/**
 * What the person said before a chat was linked: sent once by the chat that links (`attach`), under the id it was given here, and kept sealed on the device
 * meanwhile (core/chat/kept-outbox.ts), so a kill before the chat links loses none of it.
 */
export type HeldSend = {
  readonly id: string;
  /** The `clientMessageId` it goes under: made as it is written, so its kept copy and the message sent are one (client protocol, rule 18). */
  readonly clientMessageId: string;
  readonly text: string;
  readonly reply: ReplyTarget | undefined;
  readonly tapped: string | undefined;
  readonly thread: string | null;
  readonly at: number;
};

/** More than this is not a cold start's few hundred milliseconds: the words past it are not kept. */
export const HELD_SENDS_LIMIT = 50;
const held: HeldSend[] = [];
let heldCount = 0;
const heldListeners = new Set<() => void>();
function heldChanged() {
  for (const listener of [...heldListeners]) listener();
}

/** The words waiting for a chat, oldest first: the transcript draws each as a message on its way. */
export function heldSends(): readonly HeldSend[] {
  return held;
}

/** `listener` is called each time the held words change. Returns the unsubscribe. */
export function subscribeHeld(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => {
    heldListeners.delete(listener);
  };
}

/**
 * Whether words from the composer go to the live chat: with a backend, always, a chat linked or not yet (they are held until it is); only the sample-data
 * build has pretend words to draw instead, so a send never falls into it while the session is being made again.
 */
export function takesLiveSends(): boolean {
  return linked !== null || !MOCK;
}

/** Links `chat`, `who`'s, with `onChange` to show what changed here (an answer kept on this device). Returns the unlink. */
export function attach(chat: CoreChat, onChange: () => void, who: string): () => void {
  linked = chat;
  account = who;
  memo = newMemo();
  changed = onChange;
  thread = null;
  // another chat's runs are not this one's
  dropAim();
  // a ghost speaks through this chat's connection and goes with it (core/chat/ghost-store.ts)
  bindGhostPort({
    takes: () => chat.takesGhost,
    send: (ghost, id, text, before, memory, uncensored, context) => chat.ghostSend(ghost, id, text, before, memory, uncensored, context),
    sync: (ghost, id) => chat.ghostSync(ghost, id),
    close: (ghost) => chat.ghostClose(ghost),
    listen: (onEvent, onLink) => {
      const stopEvents = chat.onGhost(onEvent);
      const stopLink = chat.onConnection(onLink);
      return () => {
        stopEvents();
        stopLink();
      };
    },
  });
  drainHeld(chat);
  // a message whose pictures went up while no chat could take it goes now (and once its connection opens: ./attachments/link.ts)
  sendLine.poke();
  linkChanged();
  return () => {
    if (linked !== chat) return;
    bindGhostPort(null);
    linked = null;
    changed = () => {};
    linkChanged();
  };
}

/**
 * Signed out: the chat is let go at once, before the stores are cleared. Its connection only closes once the app has re-rendered, and what
 * it said until then would have been mirrored again, and written to the device for the next person to sign in here.
 */
export function endLive() {
  bindGhostPort(null);
  linked = null;
  account = "";
  changed = () => {};
  thread = null;
  // the aim goes with the chat it was set in
  dropAim();
  // and the words that never found a chat: they are this person's, and the next one to sign in here must not send them
  dropHeld();
  sendLine.reset();
  linkChanged();
}

export function liveChat(): { chat: CoreChat; memo: ThreadMemo; thread: string | null; account: string } | null {
  return linked ? { chat: linked, memo, thread, account } : null;
}

/** Puts the main chat (null) or a side chat's thread on screen. */
export function showThread(next: string | null) {
  // a message written in one chat is never aimed at a run through another: the aim stays behind
  if (next !== thread) dropAim();
  thread = next;
  changed();
}

/** A side chat this device has just begun: it is known empty, so it is drawn so at once and not as one still being read (core/chat/store.ts `startedThread`). */
export function beginThread(id: string) {
  linked?.startedThread(id);
}

/** Whether the chat on screen is the live one (a build with a backend, signed in). */
export function isLive(): boolean {
  return linked !== null;
}

/** What a look at words about to be sent from the composer decided: send them, or they were handled (kept), or could not be yet (busy). */
export type Screened = "send" | "kept" | "busy";
let screen: ((text: string) => Screened) | null = null;

/** Registers the look every send from the composer goes through first (the paste check, ./paste/paste-link.ts); returns the unregister. */
export function screenSends(look: (text: string) => Screened): () => void {
  screen = look;
  return () => {
    if (screen === look) screen = null;
  };
}

/** Whether words from the composer are to be sent as a message: a dump of facts is brought in instead, and never becomes one. */
export function screenSend(text: string): Screened {
  return linked && screen ? screen(text) : "send";
}

/** The message a reply answers: its row in the chat, the words the reply quotes of it, and the words selected in it when it answers those alone. */
export type ReplyTarget = { readonly rowId: string; readonly quote: string; readonly selected?: string };

/**
 * The reply as the protocol names it (client protocol, rule 640): the id of the message, for one your Sylo already holds. A row's key is `p:` and the
 * person's own id, or `s:` and your Sylo's. A message still on its way has no seq and is left to its quote lines, as the server refuses an id it
 * does not know.
 */
function replyFor(chat: CoreChat, reply: ReplyTarget | undefined): Pick<Where, "replyTo"> {
  if (!reply || !/^[ps]:./.test(reply.rowId)) return {};
  const row = chat.getSnapshot().items.find((item) => item.key === reply.rowId);
  if (row === undefined || row.kind === "gap" || row.seq === undefined) return {};
  return { replyTo: { messageId: reply.rowId.slice(2), quote: reply.quote, ...(reply.selected === undefined ? null : { selected: reply.selected }) } };
}

/**
 * The message of your Sylo's whose block a tap was on, as the protocol names it (client protocol, rule 1028): a block's key is its message's row key (`s:` and the id your
 * Sylo knows it by) and the block's place in it. A message your Sylo has not kept yet has no id of its own, so a tap on it names a stand-in your Sylo holds no offer under, and
 * its words are read as a tap on a reply it cannot vouch for, never as typed.
 */
export function tappedOn(blockKey: string): string {
  const named = /^s:([A-Za-z0-9_-]{1,64}):\d+$/.exec(blockKey);
  return named?.[1] ?? "unsent";
}

/** A message of the person's as it is sent: its words, the message it answers, and the quick reply it is a tap on. */
type LiveSend = LineMessage & { readonly reply: ReplyTarget | undefined; readonly tapped: string | undefined };

/**
 * The person's messages in order (./send-line.ts): one goes at once unless an earlier one of its chat is still putting its pictures up, and one with pictures goes
 * when they are. The composer never waits on any of it.
 */
export const sendLine = new SendLine<LiveSend>({
  send: (message, ids) => (ids.length === 0 ? sendNow(message) : sendAttachedNow(message, ids)),
  // the row draws each picture from the bytes the person chose, under the id it goes up as, until your Sylo has it
  draw: keepSent,
});

/**
 * Your words to your Sylo: any number, any time (the thread never waits on a reply). A question still open was answered in them. `tapped` is the key of the block whose
 * quick reply the words are (`tappedOn`): the words are then a tap and not typed, and the connection says so where it takes it.
 */
export function sendLive(text: string, reply?: ReplyTarget, tapped?: string) {
  sendLine.add({ clientMessageId: newId(), thread, text, at: Date.now(), reply, tapped });
}

/**
 * The composer's words with the chips it staged, which left it at the tap and may still be going up (`uploading`): drawn at once as a message on its way, and sent
 * once they are up, with no more waiting on the composer.
 */
export function sendStagedLive(text: string, reply: ReplyTarget | undefined, uploading: Uploading) {
  sendLine.add({ clientMessageId: newId(), thread, text, at: Date.now(), reply, tapped: undefined }, uploading);
}

function sendNow(message: LiveSend): boolean {
  const { text, reply, tapped, clientMessageId } = message;
  if (!linked) {
    holdSend(text, reply, tapped, message.thread, clientMessageId);
    return true;
  }
  lastTypingAt = Number.NEGATIVE_INFINITY;
  answeredInWords(linked);
  const where = message.thread === null ? {} : { thread: message.thread };
  // aimed at a background run (./run-aim.ts): this one message goes to it, if it is still going and belongs to the chat it was written in. A tap on a quick reply is
  // the answer to the message it was on and not words to the run, and a steer cannot say it is a tap, so a tap leaves the aim for the next message. The words
  // go to the run carrying the task they are about (./reference.ts `aboutTask`), so the bubble says which task they answered, live and after a reload.
  const aim = tapped === undefined ? takeAim(message.thread, goingRuns(linked)) : null;
  if (aim) linked.steer(aim.runId, aboutTask(text, aim.title), where);
  else linked.send(text, { ...where, ...replyFor(linked, reply), ...(tapped === undefined ? {} : { tapped: tappedOn(tapped) }), clientMessageId });
  // your words are in the chat's snapshot now (a message on its way): drawn in this very turn, so the row is in the commit that empties the field,
  // not a frame after it (the mirror otherwise draws at the next frame)
  changed();
  return true;
}

/** Drops the words that waited for a chat: they are the last person's, or nobody's, and must reach no one else's. */
export function dropHeld(): void {
  if (held.length === 0) return;
  held.length = 0;
  keepEarly([]);
  heldChanged();
}

/** The held words as the device keeps them: each as the message it becomes. The message it answers is named only once a chat can find it (`replyFor`). */
function keptHeld(): KeptSend[] {
  return held.map((each) => ({
    frame: {
      type: "send",
      clientMessageId: each.clientMessageId,
      text: each.text,
      ...(each.thread === null ? {} : { thread: each.thread }),
      ...(each.tapped === undefined ? {} : { tapped: tappedOn(each.tapped) }),
    },
    text: each.text,
    ...(each.thread === null ? {} : { thread: each.thread }),
    at: each.at,
  }));
}

/** Keeps words said while no chat is linked (a cold start's wait for the cache, before the connection is made) for the chat that links. Never signed out: nobody's words wait for another person. */
function holdSend(text: string, reply: ReplyTarget | undefined, tapped: string | undefined, where: string | null, clientMessageId: string) {
  const { loaded, credential } = useSession.getState();
  if (loaded && credential === undefined) return;
  if (held.length >= HELD_SENDS_LIMIT) return;
  heldCount += 1;
  held.push({ id: `held-${heldCount}`, clientMessageId, text, reply, tapped, thread: where, at: Date.now() });
  keepEarly(keptHeld());
  heldChanged();
}

/** Sends what was held, in order, each taken off the queue before the chat has it: a second link finds none, so nothing goes twice (its id carries it on from here). */
function drainHeld(chat: CoreChat) {
  if (held.length === 0) return;
  for (let next = held.shift(); next !== undefined; next = held.shift()) {
    answeredInWords(chat);
    chat.send(next.text, {
      ...(next.thread === null ? {} : { thread: next.thread }),
      ...replyFor(chat, next.reply),
      ...(next.tapped === undefined ? {} : { tapped: tappedOn(next.tapped) }),
      clientMessageId: next.clientMessageId,
    });
  }
  // the chat keeps them now, under the same ids
  keepEarly([]);
  heldChanged();
}

/**
 * Sends again a message of the person's that your Sylo refused, which stayed in the chat as "Not sent" (row id `id`). False when the row is not
 * one, or no chat is linked. It always goes to the chat on screen's thread the message was written in, and the thread never waits on a reply.
 */
export function resendLive(id: string): boolean {
  // a message whose pictures did not all go up: they go up again, and it goes once they are
  if (sendLine.retry(id)) return true;
  if (!linked) return false;
  const sent = linked.resend(id);
  if (sent) changed();
  return sent;
}

/** Deletes a message of the person's that your Sylo refused ("Not sent"), from this device only. False when the row is not one, or no chat is linked. */
export function discardLive(id: string): boolean {
  if (sendLine.dismiss(id)) return true;
  if (!linked) return false;
  const gone = linked.discardRefused(id);
  if (gone) changed();
  return gone;
}

/** A message still on its way: asks the connection to be reached now (open, to find out whether it is still there; closed, to open at once), which sends it again. */
export function reachLive(): void {
  linked?.retryNow();
}

/** The session sends `typing` once a second but builds a snapshot for every call, so the composer's keys reach it once a second too, and at once after a send. */
const TYPING_CALL_MS = 1000;
let lastTypingAt = Number.NEGATIVE_INFINITY;

/** The sample chat (the dev stand-ins) has no Sylo to take the ops: on, its cards offer Undo and Try again so they can be seen, and pressing does nothing. */
let sampleOps = false;
export function standInTaskCardOps(on: boolean): void {
  sampleOps = on;
}
export function sampleTaskCardOps(): boolean {
  return sampleOps && linked === null;
}

/** Whether Try again on a task's card can start it again with no message (capability `task_card_ops`): the card offers the button only then. */
export function canRetryLive(): boolean {
  return linked?.takesTaskCardOps === true || sampleTaskCardOps();
}

/** Starts the run `runId` that failed again as a new task, with no message and no words read (capability `task_card_ops`). False where it can't be sent. */
export function retryLive(runId: string): boolean {
  if (sampleTaskCardOps()) {
    return true;
  }
  return linked?.takesTaskCardOps === true && linked.retryRun(runId);
}

/** The person is typing in the composer: their Sylo waits a little for the rest of what they write (client protocol, rule 32). */
export function typingLive(now = Date.now()) {
  if (!linked || now - lastTypingAt < TYPING_CALL_MS) return;
  lastTypingAt = now;
  linked.typing();
}

/**
 * The questions the chat on screen holds open were answered in the person's own words: those that name this chat (the main chat's name none). The
 * other chats' wait: the server closes a chat's questions alone, by the thread the words go to (client protocol, rule 222), never by where this
 * device happens to draw a card.
 */
function answeredInWords(chat: CoreChat) {
  const now = Date.now();
  for (const card of chat.getSnapshot().cards) {
    if (cardThread(card) !== thread) continue;
    recordAnswer(memo, card, { outcome: "yourself", at: now }, now);
    chat.settleCard(card.cardId);
  }
}

/** Sends a message with the attachments `ids` name, each already kept by your Sylo; false when no chat that takes them is linked now. */
function sendAttachedNow(message: LiveSend, ids: readonly string[]): boolean {
  if (!linked?.takesAttachments) return false;
  answeredInWords(linked);
  // pictures alone have no words to put the task over, and leave the aim for the next message
  const aim = message.text === "" ? null : takeAim(message.thread, goingRuns(linked));
  const words = aim ? aboutTask(message.text, aim.title) : message.text;
  linked.sendAttached(words, ids, {
    ...(message.thread === null ? {} : { thread: message.thread }),
    ...replyFor(linked, message.reply),
    clientMessageId: message.clientMessageId,
  });
  changed();
  return true;
}

/** Calls `done` once the message just sent with these words has been acknowledged (features/things/prefill.ts); false when no chat is linked. */
export function onAcked(text: string, done: () => void): boolean {
  if (!linked) return false;
  whenAcked(linked, text, done);
  return true;
}

function goingRuns(chat: CoreChat): ReadonlySet<string> {
  return new Set(chat.getSnapshot().runs.map((run) => run.runId));
}

/**
 * Aims the composer's next message at run `runId` (Things → Reply to it). Only at a run still going, and only while the chat it belongs to
 * is the one on screen, so what is written goes where the run is. False when it couldn't be aimed.
 */
export function aimLive(runId: string): boolean {
  const run = linked?.getSnapshot().runs.find((each) => each.runId === runId);
  if (!run || (run.thread ?? null) !== thread) return false;
  setAim({ runId: run.runId, title: run.title, thread });
  return true;
}

export function stopLive() {
  linked?.stopTurn();
}

/** Erases a side chat from your Sylo, on every device (client protocol, rules 61 to 65). */
export function eraseLive(thread: string) {
  linked?.eraseThread(thread);
}

/** Whether the connection takes a message's deletion now (client protocol, rule 643): the menu offers Delete only then. */
export function canDeleteLive(): boolean {
  return linked?.canDeleteMessages ?? standIn !== null;
}

/** The sample chat (the dev stand-ins) has no Sylo: what takes a deletion there, so Delete can be seen and used. Null on a real chat. */
let standIn: ((seq: number) => void) | null = null;
export function standInDelete(remove: ((seq: number) => void) | null): void {
  standIn = remove;
}

/** Deletes message `seq`, the person's or your Sylo's, for good, on every device: hidden at once, kept until your Sylo shows it gone (rules 643 to 648). */
export function deleteLive(seq: number) {
  if (linked) linked.deleteMessage(seq);
  else standIn?.(seq);
}

/** A side chat's new name, pin or archive, kept by your Sylo on every device (client protocol, rules 89 to 93). */
export function setThreadLive(thread: string, change: ThreadChange) {
  linked?.setThread(thread, change);
}

/** Your reaction on your Sylo's message `seq` (null takes it back), kept by your Sylo on every device (client protocol, rules 69 to 73). */
export function reactLive(seq: number, reaction: string | null) {
  linked?.react(seq, reaction ?? undefined, thread === null ? {} : { thread });
}

/**
 * An answer on a question's card: the chosen options go to your Sylo; "Not now" closes it here. Either way the store settles the card, the one
 * fact every count of what waits reads, and the memo keeps the receipt drawn under the message.
 */
export function answerLive(cardId: string, outcome: RequestAnswer["outcome"], picked?: string[]) {
  if (!linked) return;
  // the open cards leave out what this device settled, so a card answered already (or turned down) is found no more
  const card = linked.getSnapshot().cards.find((c) => c.cardId === cardId);
  if (!card) return;
  const now = Date.now();
  recordAnswer(memo, card, { outcome, at: now, picked }, now);
  if (outcome === "done" && picked?.length) linked.answer(cardId, picked);
  else linked.settleCard(cardId);
}
