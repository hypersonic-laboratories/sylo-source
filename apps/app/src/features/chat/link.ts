/**
 * The live chat on screen: your Sylo's thread from src/core's chat (one conversation, over one connection) mirrored
 * into this app's chat store and presence (features/chat/thread-map.ts says how), so the designed chat screen shows
 * it as it is. What the person does goes back through features/chat/live-chat.ts. What your Sylo noted, changed or forgot in a reply
 * is placed under it each time the mirror draws (features/chat/noted/live.ts), and said aloud as it lands on the chat on screen. What
 * changes draws at most once a frame (./frame-batch.ts), and while a reply streams at most every STREAM_DRAW_MS: a streamed word, a sync's
 * replayed messages and a receipt that moves are each asked for at the speed they come. The end of a sync, and the person's own moves, draw at once.
 *
 *   const unlink = linkChat(chat, account);   // session/SessionBridge.tsx, for as long as the connection lives
 */
import { appPresence } from "@/core/app-presence-platform";
import type { ChatSnapshot, ChatStore as CoreChat } from "@/core/chat/store";
import { announce } from "@/design";
import { linkCalls } from "@/features/call/link";
import { callRows } from "@/features/call/rows";
import { linkLibraryToApp } from "@/features/library/warm";
import { canCarry } from "@/features/sidechats/kept";
import { carryThreads, hydrateSideChats, pendingThreadChanges, syncLive, useSideChats } from "@/features/sidechats/store";
import { useRuns } from "@/features/things/run-link";
import { voiceDesk } from "@/features/voice/link";
import { reactionShot } from "@/presence/media/names";
import { playCreatureOneShot } from "@/presence/media/oneshot";
import { usePresence } from "@/presence/store";
import { RELEASE } from "@/release";
import { asksOwnedBy, openAsksByChat, reachOf } from "../../core/chat/asks-by-chat.ts";
import { linkStateOf } from "../../core/chat/link-state.ts";

import { linkAttachments } from "./attachments/link";
import { browserTaskRows, withBrowserTasks } from "./browser/live/items";
import { linkBrowser, liveBrowser } from "./browser/live/live";
import { useDeletedMessages } from "./deleted-quote";
import { newFirstSyncHold } from "./first-sync-hold";
import { frameBatch } from "./frame-batch";
import { showHistory } from "./history-view";
import { chatHome, sameChatHome } from "./home-chat";
import { attach, heldSends, liveChat, sendLine, showThread, subscribeHeld } from "./live-chat";
import { oldestNeed } from "./need-find";
import { NO_DETAIL_RECEIPTS } from "./noted/detail-receipts";
import { liveDetailReceipts } from "./noted/detail-receipts-link";
import { NOTHING_PLACED } from "./noted/live";
import { liveReceipts } from "./noted/live-link";
import { NO_PAGE_RECEIPTS } from "./noted/page-receipts";
import { livePageReceipts } from "./noted/page-receipts-link";
import { NO_TODO_RECEIPTS } from "./noted/todo-receipts";
import { liveTodoReceipts } from "./noted/todo-receipts-link";
import { newTeller } from "./noted/words";
import { leftScreen, newPacer, type Pacer, pace } from "./pacing";
import { runReadsSource } from "./paste/import-runs";
import { importDesk, importReadings, linkPaste, pasteDesk } from "./paste/paste-link";
import { placeBubbles } from "./paste/place";
import { asEmoji, useReactions } from "./reaction";
import { spokenText } from "./reply";
import { isSignedOut } from "./signed-out";
import { startedRows, unhungPages } from "./started";
import { type ChatItem, useChat } from "./store";
import { syloReacted } from "./sylo-reaction";
import {
  canStopTurn,
  landedWords,
  legacyReactions,
  mainReplySeq,
  newestSeq,
  presenceOf,
  receiptsShown,
  settledPresence,
  shareItems,
  sideThreads,
  tellSyloReaction,
  threadItems,
  writingKeys,
} from "./thread-map";

/** Which of your Sylo's messages are held back a beat, and when each shows (./pacing). */
let pacer: Pacer = newPacer();
/** Your Sylo's messages being written at the last mirror: one that lands whole after it is read out. */
let writing = new Set<string>();
/** Your Sylo's reactions at the last mirror, once this connection had caught up: one that lands after it is told. Null until then. */
let reacted: ReadonlyMap<string, string> | null = null;
/**
 * What has been said aloud of the receipts on the chat on screen: one that lands after a look is told, and so is what becomes of one;
 * the receipts already there when a chat comes on screen are not read out. It remembers how each stood and no word of a note, and
 * forgets with the chat.
 */
const teller = newTeller(say);
/** Whether "Remembered" showed at the last mirror (the person's setting): the receipts it brings back are not read out as new. */
let saidRemembered = true;
/** The mirror again once a beat the mapping holds is over, if nothing changes before. */
let recheck: ReturnType<typeof setTimeout> | undefined;
/** How far apart the mirror draws while a reply is being written: a dozen a second, as a person reads, and frames to spare between them. */
const STREAM_DRAW_MS = 80;
/** The mirror at the next frame, once for every change until then, and STREAM_DRAW_MS apart while a reply streams. */
const drawing = frameBatch(mirrorNow, undefined, { gapMs: () => (writing.size > 0 ? STREAM_DRAW_MS : 0) });
/** A device's first sync is drawn once, when it ends (./first-sync-hold.ts). */
const firstSync = newFirstSyncHold();
let heldTimer: ReturnType<typeof setTimeout> | undefined;
/** Whether the chat had its history, and had caught up, at the last draw: either changing draws at once. */
let drewSynced: { has: boolean; is: boolean } | null = null;
/** The reactions earlier builds kept on this device have gone up since this connection's sync was over. */
let carried = false;
/** So have side chats' names, pins and archives, once that sync had said what your Sylo keeps of them. */
let carriedThreads = false;

/**
 * Words said before a chat was linked (./live-chat.ts `heldSends`, a cold start's wait for the cache) are drawn as messages on their way, the row a send the
 * connection has not taken shows. Once a chat is linked the mirror draws everything, those words as the chat's own messages by then.
 */
subscribeHeld(() => {
  if (liveChat() !== null) return;
  const rows = heldSends().map((held): ChatItem => ({ kind: "user", id: held.id, text: held.text, at: held.at, delivery: "sending" }));
  useChat.setState((state) => ({ items: [...state.items.filter((it) => !it.id.startsWith("held-")), ...rows] }));
});

export function linkChat(chat: CoreChat, account: string): () => void {
  writing = new Set();
  pacer = newPacer();
  reacted = null;
  teller.forget();
  carried = false;
  carriedThreads = false;
  drewSynced = null;
  if (useChat.getState().drewSynced) useChat.setState({ drewSynced: false });
  firstSync.reset();
  // the sidebar's list as it last showed, if the sign-in's own load has not put it there (a browser under the switch signs in later): before the first sync, not at it
  hydrateSideChats(account);
  // changes to side chats your Sylo hadn't shown back when the app closed: the chat holds them again, and sends them once it can (before
  // the first mirror, which writes down what the chat holds)
  for (const [thread, change] of pendingThreadChanges(account)) chat.setThread(thread, change);
  // the person's own moves (another chat put on screen, a card answered) draw at once
  const detach = attach(chat, mirrorNow, account);
  const unsubscribe = chat.subscribe(mirror);
  // what arrives while the app is out of sight is history when it is back, not a live arrival (./pacing)
  const unwatch = appPresence.subscribe((event) => {
    if (event === "hidden" || event === "away") leftScreen(pacer);
    // back in front with the connection kept, nothing else need change the snapshot: draw now, so the return takes the mark before anything new arrives
    else mirror();
  });
  // a receipt lands, changes and runs out of time without the chat's own snapshot changing: the holder says when to draw again
  const unhear = liveReceipts.subscribe(mirror);
  // and so do the pages your Sylo wrote in a reply (./noted/page-receipts.ts)
  const unhearPages = livePageReceipts.subscribe(mirror);
  // and the details it kept (./noted/detail-receipts.ts)
  const unhearDetails = liveDetailReceipts.subscribe(mirror);
  // and the to-dos and reminders the server saved (./noted/todo-receipts.ts)
  const unhearTodos = liveTodoReceipts.subscribe(mirror);
  // and a task's chip: it is drawn from the run book, which the chat's own snapshot may change a moment before or after
  const unhearRuns = useRuns.subscribe((now, was) => {
    if (now.book !== was.book || now.readingBack !== was.readingBack) mirror();
  });
  // and the strip over the composer and the import bubbles (./paste)
  const unlinkPaste = linkPaste(chat);
  // and the browser tasks' cards (./browser/live)
  const unlinkBrowser = linkBrowser(chat, mirror);
  // and the phone calls' cards and screens (../call)
  const unlinkCalls = linkCalls(chat, mirror);
  // and the attachments' uploads and pictures (./attachments)
  const unlinkAttachments = linkAttachments(chat);
  // and the Library, read before it is opened (../library/link.ts)
  const unlinkLibrary = linkLibraryToApp(chat);
  const unhearPaste = pasteDesk.subscribe(mirror);
  const unhearImports = importDesk.subscribe(mirror);
  // and the voice messages on their way to your Sylo (../voice)
  const unhearVoice = voiceDesk.subscribe(mirror);
  // and the messages waiting for their pictures to go up (./send-line.ts)
  const unhearLine = sendLine.subscribe(mirror);
  // the chat that was on screen before the connection was made again stays there
  showThread(useSideChats.getState().current);
  return () => {
    clearTimeout(recheck);
    clearTimeout(heldTimer);
    heldTimer = undefined;
    drawing.cancel();
    unsubscribe();
    unwatch();
    unhear();
    unhearPages();
    unhearDetails();
    unhearTodos();
    unhearRuns();
    unhearPaste();
    unhearImports();
    unhearVoice();
    unhearLine();
    unlinkPaste();
    unlinkBrowser();
    unlinkCalls();
    unlinkAttachments();
    unlinkLibrary();
    detach();
    teller.forget();
  };
}

/** Asks for the mirror: at the next frame, or at once when the chat was let go or its sync just ended or began again. */
function mirror() {
  const snapshot = liveChat()?.chat.getSnapshot();
  if (snapshot !== undefined && drewSynced !== null && firstSync.holds(snapshot.hasSynced || snapshot.isRestored, Date.now(), useRuns.getState().readingBack)) {
    heldTimer ??= setTimeout(mirrorNow, (firstSync.dueAt() ?? 0) - Date.now());
  } else if (snapshot === undefined || drewSynced === null || snapshot.hasSynced !== drewSynced.has || snapshot.isSynced !== drewSynced.is) {
    drawing.now();
  } else drawing.soon();
}

function mirrorNow() {
  clearTimeout(recheck);
  clearTimeout(heldTimer);
  heldTimer = undefined;
  drawing.cancel();
  const live = liveChat();
  if (!live) {
    // signed out: the chat was let go before this link was (./live-chat.ts `endLive`), and what was told of it goes with it
    teller.forget();
    return;
  }
  const whole = live.chat.getSnapshot();
  drewSynced = { has: whole.hasSynced, is: whole.isSynced };
  const now = Date.now();
  // consecutive whole messages of your Sylo's that arrive live (connected, caught up, the app in front) show a beat apart (./pacing); what a sync,
  // a reconnect or a return to the app brings shows at once, however many. A held one is not in the snapshot the rest of
  // this draw reads, so it is neither shown, nor read out, nor given receipts before its time
  const paced = pace(pacer, whole.items, whole.isSynced, now, !(appPresence.isHidden() || appPresence.isAway()));
  const snapshot: ChatSnapshot = paced.items === whole.items ? whole : { ...whole, items: paced.items };
  const name = usePresence.getState().snapshot.agentName;
  // the messages deleted on any device: a reply that quotes one says so (./deleted-quote)
  useDeletedMessages.getState().hear(snapshot.deletedMessages);
  for (const words of landedWords(snapshot, writing, live.thread)) say(`${name}: ${spokenText(words).slice(0, 160)}`);
  // a held message read out as it shows, as one that was written is: it was never being written here
  for (const it of paced.released)
    if (it.kind === "sylo" && !it.isStreaming && it.text && (it.thread ?? null) === live.thread) say(`${name}: ${spokenText(it.text).slice(0, 160)}`);
  writing = writingKeys(snapshot);
  // what a sync brings is history, as the words it replays are: only a reaction that lands on a chat already caught up is told
  const telling = tellSyloReaction(snapshot, reacted, live.thread);
  if (RELEASE.chat.reactions && telling.told) {
    say(syloReacted(usePresence.getState().snapshot.agentName, asEmoji(telling.told)));
    // your Sylo's own reaction, landing now: the filmed creature plays it once (the person's own reactions play nothing)
    playCreatureOneShot(reactionShot(asEmoji(telling.told)));
  }
  reacted = telling.reacted;
  // only the receipts of this very chat: the holder is linked beside the mirror (session/SessionBridge.tsx), a moment after it
  const placed = RELEASE.chat.memoryReceipts && liveReceipts.isLinkedTo(live.chat) ? liveReceipts.place(snapshot, now) : NOTHING_PLACED;
  const paged = RELEASE.chat.memoryReceipts && livePageReceipts.isLinkedTo(live.chat) ? livePageReceipts.place(snapshot) : NO_PAGE_RECEIPTS;
  // the card for a detail kept is how the chat says it was: it shows whether or not the memory receipts do
  const detailed = liveDetailReceipts.isLinkedTo(live.chat) ? liveDetailReceipts.place(snapshot) : NO_DETAIL_RECEIPTS;
  // the card for a to-do or reminder the server saved says so whatever the reply says: it shows whether or not the memory receipts do
  const todoed = liveTodoReceipts.isLinkedTo(live.chat) ? liveTodoReceipts.place(snapshot) : NO_TODO_RECEIPTS;
  // the side chats that can be opened are the conversation's own fact, read from the whole snapshot (pacing holds back only what shows): a question
  // in any other shows in the chat on screen (core/chat/asks-by-chat.ts). Never the sidebar's list, which `syncLive` fills further down this pass.
  const chats = reachOf(whole, live.thread);
  const built = threadItems(snapshot, live.memo, now, live.thread, placed, paged, paced.heldThreads.has(live.thread), detailed, todoed, chats);
  const { activeTurnId, recheckAt } = built;
  // the imports of pasted facts, drawn on the person's side of this chat from the batch (./paste): quiet here, the mirror draws what it brings
  // a run named for an import source is the server's reading of a paste (client protocol, rule 456), drawn from the message about it, not from the run
  const imported = new Set(snapshot.items.flatMap((it) => (it.kind === "person" && it.importSource !== undefined ? [it.importSource] : [])));
  pasteDesk.seeRuns(snapshot.runs, (runId) => runReadsSource(runId, [...imported, ...importReadings.sources()]));
  importDesk.settle(new Set(built.items.map((each) => each.id)));
  voiceDesk.settle(new Set(built.items.map((each) => each.id)));
  const placedItems = placeBubbles(
    built.items,
    pasteDesk.bubblesIn(live.thread),
    now,
    importDesk.inChat(live.thread),
    voiceDesk.inChat(live.thread),
    sendLine.inChat(live.thread),
  );
  const items = shareItems(
    useChat.getState().items,
    withBrowserTasks(placedItems, [
      ...browserTaskRows(liveBrowser()?.tasks.tasks ?? [], live.thread, liveBrowser()?.signins(), liveBrowser()?.pays(), useRuns.getState().book),
      // each phone call is one card where the chat stood when it was proposed, changing with the call (../call)
      ...callRows(live.chat.calls.values(), live.thread),
      // a task your Sylo started is one chip where the chat stood (./started.ts), never its steps
      // with its page's card under it while no message shown carries the page (a lab page job: client protocol, rule 444)
      ...startedRows(useRuns.getState().book, live.thread, unhungPages(snapshot.documents, snapshot.items, whole.items)),
    ]),
  );
  // receipts the person's setting had hidden and now shows were there all along: like the ones a chat has when it opens, none is read out
  if (liveReceipts.saysRemembered !== saidRemembered) {
    saidRemembered = liveReceipts.saysRemembered;
    teller.forget();
  }
  // told once each: a receipt as it lands on the chat on screen, and what becomes of it; never the ones a chat already had when opened
  teller.look(live.thread, receiptsShown(items), usePresence.getState().snapshot.agentName);
  // only on a change, so the thread's own update below stays the one write per mirror
  const signedOut = isSignedOut(snapshot);
  if (useChat.getState().signedOut !== signedOut) {
    useChat.setState({ signedOut });
  }
  const reach = snapshot.isOpen ? "open" : snapshot.status.kind === "connecting" ? "connecting" : "closed";
  if (useChat.getState().reach !== reach) {
    useChat.setState({ reach });
  }
  // the one word for whether the phone reaches its Sylo: the bar and the feet of messages on their way read it
  const link = linkStateOf(snapshot);
  if (useChat.getState().link !== link) {
    useChat.setState({ link });
  }
  // where the Sylo lives, when the chain names a computer: the header's line, the strip and the held messages' feet (./home-chat.ts)
  const home = chatHome(snapshot.home, snapshot.isCompanion === true);
  if (!sameChatHome(useChat.getState().home, home)) {
    useChat.setState({ home });
  }
  useChat.setState({ items, activeTurnId, conversationId: null, queue: [], synced: snapshot.hasSynced || snapshot.isRestored, canStop: canStopTurn(snapshot) });
  // after the items (and so the count of waiting decisions drawn from them): the bar's badges hand over to the live ones once this is true (nav/sylonav/shell-facts.ts)
  if (useChat.getState().drewSynced !== snapshot.hasSynced) useChat.setState({ drewSynced: snapshot.hasSynced });
  showHistory(snapshot.history, live.thread);
  // "Needs you" is this chat's own: the asks that belong to it (the one list every reader places by), or a need its rows hold
  const needs = { asks: asksOwnedBy(openAsksByChat(whole, chats), live.thread).length, rows: oldestNeed(items) !== null };
  const settled = settledPresence(usePresence.getState().snapshot, presenceOf(snapshot, needs), live.memo, now);
  usePresence.getState().setSnapshot(settled.presence);
  const due = Math.min(recheckAt ?? Infinity, settled.recheckAt ?? Infinity, paced.recheckAt ?? Infinity);
  if (due !== Infinity) recheck = setTimeout(mirrorNow, due - now);
  const summaries = sideThreads(snapshot, live.memo, now);
  const keeping = { kept: snapshot.threads, changes: snapshot.threadChanges };
  const erasing = { erasing: snapshot.erasing, erased: snapshot.erased };
  syncLive(summaries, mainReplySeq(snapshot), erasing, keeping, { hasSynced: snapshot.hasSynced, newest: newestSeq(snapshot) });
  // last: each reaction or change sent mirrors again from within, so this one must have nothing left to write over what that one wrote
  if (!snapshot.isSynced) {
    carried = false;
    carriedThreads = false;
    return;
  }
  if (!carried) {
    carried = true;
    carryReactions(live.chat, snapshot);
  }
  // only to a Sylo that keeps them, and only once it has said what it keeps: a sealed one without keys says nothing yet, and what this
  // device kept would go over newer names, pins and archives from the others. Until then they stay here, and show as they did
  if (!carriedThreads && canCarry(snapshot)) {
    carriedThreads = true;
    const firstWords = new Map(summaries.map((s) => [s.id, s.firstText]));
    carryThreads((thread, change) => live.chat.setThread(thread, change), keeping, firstWords, erasing);
  }
}

/**
 * The reactions earlier builds kept on this device only go to your Sylo once, then live there, on every device: each is let go here first,
 * then sent, unless your Sylo already shows one on that message.
 */
function carryReactions(chat: CoreChat, snapshot: ChatSnapshot) {
  const kept = useReactions.getState().byMessage;
  if (Object.keys(kept).length === 0) return;
  for (const { key, seq, emoji, thread, send } of legacyReactions(snapshot, kept)) {
    useReactions.getState().set(key, null);
    if (send) chat.react(seq, asEmoji(emoji), thread === undefined ? {} : { thread });
  }
}

/** Read out politely, after whatever is being read, so a reply's paragraphs are heard in order; on the web (the desktop window too) in a live region. */
function say(message: string) {
  announce(message);
}
