/**
 * Chat state: the transcript as items (your messages, Sylo's turns) reduced from the mock event
 * stream (src/mock/events.ts). Screens read it with selectors; only the row whose turn changed
 * re-renders (settled rows never re-render per token).
 *
 *   useChat.getState().send('Find me a flight…')   // appends your bubble, plays the matching scenario
 *   useChat.getState().stop()                       // cancels the running turn honestly
 *   useChat.getState().unkeep(turnId)                // Undo on a "Remember that …" receipt
 *   playScenario(scenarios.flight(), { seek: 9000, freeze: true })   // dev states
 *
 * The presence store is fed facts from the same events (activity label while a step runs, a 1.4 s
 * pleased flash when a reply lands), so the hedgehog's mood is never guessed.
 */

import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import type { RunApp } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { create } from "zustand";
import { type ApiMessage, api, MOCK } from "@/api";
import { heldElsewhereWord, holderOfHold } from "@/core/browser/holder";
import type { LinkState } from "@/core/chat/link-state";
import { announce } from "@/core/platform/announce";
import { newId } from "@/core/platform/random";
import { useMepedia } from "@/features/mepedia/store";
import { useWays } from "@/features/sylo/ways";
import { dropPrefill, takePrefill } from "@/features/things/prefill";
import { clockNow } from "@/features/things/time";
import { useTodos } from "@/features/things/todo-store";
import type { VoiceInfo } from "@/features/voice/types";
import type { ArtifactState, ChatArtifact, ChatRequest, LiveBrowser, RequestAnswer } from "@/mock/cards/types";
import type { ApprovalRequest, ChatCard, ChatEvent, Scenario, SiteRef, StepKind, StepState } from "@/mock/events";
import { usePresence } from "@/presence";
import { reactionShot } from "@/presence/media/names";
import { playCreatureOneShot } from "@/presence/media/oneshot";
import { useSession } from "@/session/session";
import { keepsAsks } from "./asks";
import type { PictureGallery } from "./attachments/picture-source";
import { carried } from "./attachments/staging";
import { staging } from "./attachments/state";
import { runOfRow } from "./browser/live/items";
import { declineHandover, handBackLive, takeWheelLive } from "./browser/live/live";
import { remakeVaultRows } from "./cards/browser/vault-rows";
import { onVaultChange } from "./cards/browser/vault-step";
import { undoWindowMs } from "./cards/props";
import { draftTappedOn, getDraft, setDraft } from "./draft";
import { itemsFromMessages } from "./fromApi";
import type { ChatHome } from "./home-chat";
import { reactionsTold } from "./legacy-split";
import { type LiveOut, runLiveTurn, type TurnFailure } from "./live";
import { answerLive, isLive, onAcked, reactLive, screenSend, sendLive, sendStagedLive, stopLive, takesLiveSends } from "./live-chat";
import type { DetailReceiptRow } from "./noted/detail-receipts";
import type { PageReceipt } from "./noted/page-receipts";
import type { NotedReceipt } from "./noted/receipt";
import type { TodoReceiptRow } from "./noted/todo-receipts";
import { type OpenAsk, openAsks, turnNeedsYou } from "./open-asks";
import { type Reaction, reactionMood, useReactions } from "./reaction";
import { type Reference, referenceQuote } from "./reference";
import { announcedText, messageIdOf, withReply } from "./reply";
import { dropAim } from "./run-aim";
import { selectingState } from "./select-start";
import { routeCode } from "./signin-code";
import { sampleReaction, syloReacted } from "./sylo-reaction";

/** A finished reply or a reaction, read out, on every platform (`announce`: the web, the desktop app's window too, through a live region). */
function sayAloud(message: string) {
  announce(message);
}

export type UserItem = {
  kind: "user";
  id: string;
  text: string;
  at: number;
  /** Your Sylo's reaction to your words: live, as your Sylo keeps it (client protocol, rules 121 to 124); the sample chat's, pretended here. */
  reaction?: Reaction;
  /** The pictures and files it carries (client protocol, rule 547): your words may be none then. */
  attachments?: readonly AttachmentRef[];
  /** A Remote thread line your Sylo sent, not the person (capability `remote_by_sylo`), and the work that asked when it says. Absent for everything else. */
  bySylo?: { readonly from?: WorkSource };
  /** A live message not yet with your Sylo: on its way, or refused (absent once it has it). */
  delivery?: "sending" | "not_sent";
  /**
   * In a Remote thread, when it is not known whether the words went: `checking` (Sylo is asking the computer, nothing to press) or `manual` (the check cannot tell: look at
   * the session first, then Send again). `host` is the computer's name as the person knows it.
   */
  doubt?: { readonly how: "checking" | "manual" | "late"; readonly host?: string | undefined; readonly since?: number | undefined };
  /** What this device knows became of the message (client protocol, rules 1012 and 1013): `sent` when your Sylo acknowledged it, `delivered` when it reached the conversation, `read` when the model started on it. Shown under the newest message of each state alone (./message-words). */
  receipt?: "sent" | "delivered" | "read";
  /** Its place in the thread, once your Sylo has it (client protocol, rule 18): what a link to the message names. */
  seq?: number;
  /** The message it answers, by id (client protocol, rule 640): a `clientMessageId` of the person's or a `messageId` of your Sylo's. A tap on its quote goes there. */
  replyToId?: string;
  /** A message the person spoke: how long it ran and the clip to play it from (or the take on its way). Its `text` is the transcript. */
  voice?: VoiceInfo;
  /** Your Sylo's own message about a paste, with the import source it made (rule 453): tapping it opens that source. Its text is fixed copy. */
  importSource?: string;
  /**
   * Not a message: the bubble for a dump of facts brought into Mepedia (./paste), whose `text` is counts alone. `canUndo`: "Not facts? Send it as a
   * message" is still offered (this device pasted it and holds the words, for ten minutes).
   */
  pasted?: { phase: "in" | "undoing" | "failed"; canUndo: boolean };
  /** Not a message yet: a paste on its way to your Sylo as a source, or turned away (./paste/import-desk). Gone for your Sylo's message about it, which has the same id. */
  importing?: { importId: string; phase: "sending" | "refused"; received: number; parts: number; code?: string; again: boolean };
};

export type LedgerStep = {
  id: string;
  label: string;
  kind: StepKind;
  site?: SiteRef;
  /** A step done on the person's Mac: the app it was done in (`notes`, `mail`…). */
  app?: string;
  state: StepState;
  actions: { text: string; at: number }[];
  startedAt: number;
  finishedAt: number | null;
};

export type TurnPhase = "waiting" | "working" | "writing" | "done" | "failed" | "stopped";

export type AssistantItem = {
  kind: "assistant";
  id: string;
  /** The pictures its steps gave back, in order (a Remote thread's tool results that held an image): drawn as tiles over its words, whatever the ledger shows. */
  pictures?: readonly AttachmentRef[];
  /** The files it handed over (`SendUserFile`), a grid for each call with its caption under it: drawn after the tiles above, whatever the ledger shows. */
  galleries?: readonly PictureGallery[];
  /** `answer`: Sylo going on after you answered one of its cards. */
  trigger: "message" | "first-run" | "answer";
  /** When the turn started (ms epoch); the ledger's stopwatch counts from here. */
  startedAt: number;
  /** First step or text event; the typing wave stops here. */
  firstEventAt: number | null;
  steps: LedgerStep[];
  text: string;
  /** When `text` last grew (ms epoch): the streaming renderer snaps instead of fading when it lags. */
  textAt: number;
  textDone: boolean;
  /** The server's id for this reply (a live turn learns it from `turn.started`; a stored one IS it): what a report names. */
  serverId?: string;
  /** Live: the background run that wrote this message (client protocol, rule 172); the caption over a task's message in another chat reads it. */
  runId?: string;
  /** Its place in your Sylo's transcript, live: what a reaction names (client protocol, rule 69). */
  seq?: number;
  /** Sylo's end message of an import: the source id of the import it ends (capability `import_status`), which tells the note under it that the import was forgotten. */
  importSource?: string;
  /** An old reply stored one message per paragraph and shown as one row (./legacy-split): the seq of every message it is made of, so Delete takes them all. */
  seqs?: readonly number[];
  /** The ids of every message that row is made of (the same reply, joined): a turn's receipts are placed by the id of its last message. */
  serverIds?: readonly string[];
  /** The seqs among `seqs` that hold a reaction: taking the reaction back clears each of them. */
  reactedSeqs?: readonly number[];
  /** Counts the times the server's safety pass swapped the whole reply: the renderer remounts on it, so the swap is one frame. */
  replaced?: number;
  /** A newer turn has started since this one was stopped: its "Stopped." line has said its piece and goes. */
  moved?: boolean;
  /** A reply in waiting right under your Sylo's own bubble (its next paragraph, or the end of its turn): its dots wait a beat. */
  afterSylo?: boolean;
  phase: TurnPhase;
  completedAt: number | null;
  /** How long the server says the turn took. `null`: it did not say, so no duration is shown; absent: use the local clock. */
  workedMs?: number | null;
  failure?: TurnFailure;
  // ── cards
  cards?: ChatCard[];
  cardOrder?: string[];
  /** Sylo's pick (from `cards` / `cards.ranked`). */
  pickCardId?: string;
  /** When the cards arrived (ms epoch): a strip younger than this is dealt; older ones just sit there. */
  cardsAt?: number;
  /** The card the person chose (their tap), if any. */
  chosenCardId?: string;
  // ── approvals
  approval?: ApprovalRequest;
  approvalAt?: number;
  /** Your reaction to Sylo's words: live, as your Sylo keeps it (or as set here and not yet shown back); the prototype's, kept here. */
  reaction?: Reaction;
  /** The person's answer; until then the approval is pending. */
  /** `forErrand`: "Allow for this errand" (the same kind of act goes ahead until the errand ends). */
  /** `undoUntil`: a yes that isn't money waits this long with Undo before Sylo acts (the founder: 6 s). */
  decision?: { outcome: "approved" | "declined"; at: number; forErrand?: boolean; undoUntil?: number };
  // ── Memory ("Remember that …") and Your ways ("I like …")
  /**
   * What this turn kept: a line on your Mepedia page (`id` the fact, on `pageId`) or a way in Your
   * ways (`id` the way). `say` shows its receipt (Undo · View); `undone` after Undo.
   */
  kept?: { place: "mepedia" | "ways"; id: string; pageId?: string; text: string; say: boolean; undone?: boolean };
  /**
   * Live: what your Sylo noted, changed or forgot in this reply, in the order it did, each with what can be done about it from here
   * (./noted/live.ts). A row with these and no words of its own stands where a reply would be: the turn wrote nothing in this thread.
   */
  noted?: NotedReceipt[];
  /** Live: the Mepedia pages your Sylo made, wrote or forgot in this reply (./noted/page-receipts.ts), as the notes' receipts are. */
  paged?: PageReceipt[];
  /** Live: what your Sylo kept, said again or removed of the person's details in this reply (./noted/detail-receipts.ts), "Saved to Personal Info · Address". */
  detailed?: DetailReceiptRow[];
  /** Live: what the server saved to the person's to-dos and reminders in this reply, and the list when it was shown (./noted/todo-receipts.ts), "Added to To Do · Buy oat milk". */
  todoed?: TodoReceiptRow[];
  // ── requests and artifacts (mock/cards/types)
  /** What Sylo needs from you, in arrival order; each waits on its card until answered or expired. */
  requests?: { request: ChatRequest; at: number; answer?: RequestAnswer }[];
  /** What Sylo made for you, in arrival order, and what became of each (sent, applied, added…). */
  artifacts?: { artifact: ChatArtifact; at: number; state?: ArtifactState }[];
  /**
   * Live: a background task your Sylo started, drawn as one compact chip where the chat stood when it started (./started.ts): the row has no
   * words of its own. The task's steps are on its detail, which the chip opens.
   */
  started?: { runId: string; title: string; emoji: string; app?: RunApp };
  // ── a phone call
  /** A call your Sylo makes for you (features/call): the row carries its card, which reads the call from the call store and changes with it. */
  phoneCall?: { callId: string };
  // ── the live browser
  /**
   * The pod's browser for this turn: live until `closedAt`. `control` while you hold control;
   * `handedBack` once you've given it back (with your note for Sylo).
   */
  browser?: {
    session: LiveBrowser;
    at: number;
    /** The latest action (the card's live line). */
    action?: string;
    /** Every action in this turn, in order (`url` when it brought a new page): the record's pages. */
    log?: { action: string; url?: string; at: number }[];
    closedAt?: number;
    /** Why it closed, when the card's record says that in place of the pages it used (a browser opened for you that went unused). */
    closedNote?: string;
    /** The task ended without finishing: its record says what failed, never "Used the browser". */
    failed?: true;
    control?: { since: number; by?: string } | null;
    handedBack?: { at: number; note?: string };
    /** A real browser task's run (./browser/live): the card and the full view show its stream, and the wheel is the task's. */
    run?: string;
    /** A real task's own state while it is open (core/browser/tasks.ts): what the full view's header says, never inferred from the chat's turns. */
    runState?: "running" | "waiting";
    /** The task waits in line for a browser (core/browser/tasks.ts `waitingForBrowser`, exactly): it asks nothing of the person, so the card never reads "Needs you". */
    queued?: true;
    /** The host a real task runs on when it is the person's own Chrome: the Computers tab puts its tile on that Chrome's card. */
    hostId?: string;
    /** The browser a real task is in (client protocol, rule 766), as its updates said it; absent while they have not, which the cards word neutrally. */
    place?: "cloud" | "chrome";
  };
};

export { type OpenAsk, openAsks, sourceWords, turnNeedsYou } from "./open-asks";

/** Every open ask in the chat (the Chat badge's count, the presence's). */
export function waitingCount(items: readonly ChatItem[]): number {
  let n = 0;
  for (const it of items) n += asksOf(it);
  return n;
}

/** How many open asks one row holds. */
function asksOf(it: ChatItem): number {
  return it.kind === "assistant" ? openAsks(it).length : 0;
}

export type ChatItem = UserItem | AssistantItem;

export type ChatStore = {
  items: ChatItem[];
  /** Every open ask in the chat (`waitingCount`), kept as the items change (./asks.ts): the Chat badge's count. */
  asks: number;
  /** The turn currently running, if any. */
  activeTurnId: string | null;
  /** The server conversation these messages belong to (null until the first message creates it). */
  conversationId: string | null;
  /** Messages typed while Sylo works go out when the turn ends (KyKu queue). */
  queue: string[];
  /** What your next message is about (a message you reply to, a fact, a routine, a post…, ./reference.ts): the composer shows it, and the message goes out carrying it. */
  reference: Reference | null;
  setReference: (reference: Reference | null) => void;
  /** The message whose words are selectable in place (held, then Select); null: none. */
  selecting: string | null;
  /** Where in the bubble you pressed (its own coordinates) when you chose Select: the word there starts selected. */
  selectAt: { x: number; y: number } | null;
  /** The held bubble's top corner when it was held (./select-start.ts `pointNow`). */
  selectFrom: { x: number; y: number } | null;
  /**
   * Replies to the words selected in that message (none: to the message), for the Reply beside Done (./SelectingDone.tsx). A thread whose store does not have
   * this member takes no reply to a part of a message: its Select has Done alone, and a reply there quotes the message (./MessageMenu.tsx `replyTo`).
   */
  selectReply?: ((words: string) => void) | null;
  setSelecting: (
    id: string | null,
    at?: { x: number; y: number } | null,
    from?: { x: number; y: number } | null,
    reply?: ((words: string) => void) | null,
  ) => void;
  /** The live chat has its history (always true in the prototype). */
  synced: boolean;
  /**
   * The last draw of the chat (./link.ts) was of a snapshot whose first sync had come in: what the chat's own readers (the Chat tab's count of waiting decisions,
   * a side chat's unread) draw from is then the person's Sylo's, not what a restored chat held. False before, and while a first sync's draw is held back for the
   * finished tasks read after it. The bar's badges hand over from the last run's to these once it is true (nav/sylonav/shell-facts.ts).
   */
  drewSynced: boolean;
  /** This device is signed out at your Sylo's end: its connection can't open until the person signs in again (./signed-out.ts). Always false in the prototype. */
  signedOut: boolean;
  /**
   * The live chat's connection as a message on its way cares: `open`, `connecting` (an attempt is under way: a message waiting on it is not stuck yet) or
   * `closed` (waiting out a retry, stopped, or refused). Always `open` in the prototype.
   */
  reach: "open" | "connecting" | "closed";
  /**
   * Whether the phone reaches its Sylo, in the one word every screen reads (core/chat/link-state.ts): the bar over the thread and the foot of a
   * message on its way follow it. Always `online` in the prototype.
   */
  link: LinkState;
  /**
   * Where the person's Sylo lives, when their chain names a computer (./home-chat.ts): the header's line, the strip over the composer and
   * the foot of a message the relay holds. Null in the cloud, and always in the prototype but for its `?state=home-*` dev states.
   */
  home: ChatHome | null;
  /**
   * There is a turn for the composer's stop to stop (./thread-map.ts `canStopTurn`). In the live chat a background run alone is none: it
   * shows as work in the thread, and its own Stop is on its page in Things. Always true in the prototype, whose work is always a turn.
   */
  canStop: boolean;
  /** `spoken`: the sample chat's voice message (../voice/pretend.ts), whose bubble `id` was on screen already and now has its words. */
  send: (text?: string, spoken?: { voice: VoiceInfo; id: string; at: number }) => void;
  stop: () => void;
  reset: () => void;
  apply: (e: ChatEvent) => void;
  /** One event from the live stream (the app's own events, plus cancelled and the daily limit). */
  applyLive: (e: LiveOut) => void;
  /** Words that reached a stopped turn after Stop was pressed (the server wrote them before the cancel landed). */
  keepStoppedText: (turnId: string, text: string) => void;
  /** Show a stored conversation (null: a new, empty one). Whatever was running stops. */
  loadConversation: (id: string | null, messages: ApiMessage[]) => void;
  /** The person chose a card: the others step back and its reply goes out as their message. */
  choose: (turnId: string, cardId: string, opts?: { send?: boolean }) => void;
  /**
   * The person answered an approval (after the biometric check, for money); Sylo goes on when the
   * scenario says so. A yes that isn't money waits the Undo window first (6 s, 30 s with VoiceOver):
   * Sylo acts only once it has closed and the yes still stands.
   */
  decide: (turnId: string, outcome: "approved" | "declined", opts?: { forErrand?: boolean }) => void;
  /** Undo on an approval's receipt, inside its window: the yes is taken back and the card waits again, as it was. */
  undecide: (turnId: string) => void;
  /** Undo on a kept line's receipt: it comes off your page (or out of Your ways), and the receipt says so. */
  unkeep: (turnId: string) => void;
  /** You reacted to Sylo's words (`null` takes it back). The presence answers: pleased, or a calm nod for a dislike. */
  react: (turnId: string, reaction: Reaction | null) => void;
  /**
   * You answered a card (a code entered, a card chosen, a step done…): its receipt replaces it in
   * place, and Sylo goes on in a new turn when the scenario says so. Never the secret itself.
   */
  answer: (turnId: string, requestId: string, outcome: RequestAnswer["outcome"], picked?: string[]) => void;
  /**
   * A request that ran out or was answered "send a new one" asks again: Sylo goes on with the
   * `again` outcome (a new code, a new link), and the old card's receipt says you asked.
   */
  reask: (turnId: string, requestId: string) => void;
  /**
   * Something Sylo made changed hands (an email sent, a fix applied, an event added); `null` takes
   * it back (Undo: the card returns, waiting, as it was). With `undoUntil`, Sylo goes on only once
   * that window has closed and the change still stands.
   */
  settle: (turnId: string, artifactId: string, state: Omit<ArtifactState, "at"> | null) => void;
  /** You edited what Sylo made before it went anywhere (an email's subject or body): same id, new content. */
  revise: (turnId: string, artifact: ChatArtifact) => void;
  /** The live browser: you take control (Sylo waits), or hand it back with a note. */
  takeWheel: (turnId: string) => void;
  /** `asked`: the Hand back button on a hold this device never drove (it outlived the app that took it). */
  handBack: (turnId: string, note?: string, asked?: boolean) => void;
};

/** How long the sample chat's Sylo takes to react to your words: long enough to read as its answer, not as part of sending. */
const SAMPLE_REACTS_AFTER = 900;

let seq = 0;
const nextId = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

const timers = new Set<ReturnType<typeof setTimeout>>();
let pleasedTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * A playing turn's events still to come, so Sylo waits while you hold its browser's wheel: takeWheel
 * pauses them where they are, handBack resumes them with the same spacing (the live browser: "Sylo waits while
 * you drive" is true, never a line over a script that keeps running).
 */
type Upcoming = { event: ChatEvent; left: number; due: number; timer: ReturnType<typeof setTimeout> | null };
const upcoming = new Map<string, Set<Upcoming>>();

function clearTimers() {
  timers.forEach(clearTimeout);
  timers.clear();
  upcoming.clear();
}

function arm(turnId: string, u: Upcoming) {
  u.due = Date.now() + u.left;
  const t = setTimeout(() => {
    timers.delete(t);
    upcoming.get(turnId)?.delete(u);
    useChat.getState().apply(u.event);
  }, u.left);
  u.timer = t;
  timers.add(t);
}

function later(turnId: string, event: ChatEvent, delay: number) {
  const list = upcoming.get(turnId) ?? new Set<Upcoming>();
  upcoming.set(turnId, list);
  const u: Upcoming = { event, left: delay, due: 0, timer: null };
  list.add(u);
  arm(turnId, u);
}

function pauseTurn(turnId: string) {
  for (const u of upcoming.get(turnId) ?? []) {
    if (!u.timer) continue;
    clearTimeout(u.timer);
    timers.delete(u.timer);
    u.timer = null;
    u.left = Math.max(0, u.due - Date.now());
  }
}

function resumeTurn(turnId: string) {
  for (const u of upcoming.get(turnId) ?? []) if (!u.timer) arm(turnId, u);
}

function updateTurn(items: ChatItem[], id: string, fn: (t: AssistantItem) => AssistantItem): ChatItem[] {
  return items.map((it) => (it.kind === "assistant" && it.id === id ? fn(it) : it));
}

const presence = () => usePresence.getState();

// ── the live turn: the one running, and how a message becomes one ───────────────────────────────────
let live: { ctl: AbortController; turnId: string } | null = null;
/**
 * Turns that were stopped but whose connection is still open for a moment (liveStop). The server keeps
 * writing until the cancel lands and persists everything it sent, so the words that arrive in that
 * window are still the turn's: they are added to what is on screen (never dropped), and the turn stays
 * stopped. Without this the screen showed less than the server kept: after a reload the person read
 * sentences they had never seen.
 */
const draining = new Set<string>();

const clientId = () => `m-${newId()}`;

/** The conversation this chat writes into: made on the first message, so an untouched new chat is never stored. */
async function ensureConversation(): Promise<string> {
  const have = useChat.getState().conversationId;
  if (have) return have;
  const created = await api.createConversation();
  // a New chat pressed while this was in flight wins: this one is simply an empty conversation
  useChat.setState({ conversationId: created.id });
  return created.id;
}

function liveStart(text: string) {
  const turnId = nextId("t");
  const ctl = new AbortController();
  live = { ctl, turnId };
  // the bubble is there at once: the server's own turn.started is dropped (features/chat/live.ts)
  useChat.getState().apply({ type: "turn.started", turnId, trigger: "message" });
  void runLiveTurn({
    turnId,
    text,
    clientMessageId: clientId(),
    signal: ctl.signal,
    conversationId: ensureConversation,
    emit: (e) => {
      if (draining.has(turnId)) {
        // stopped: words still in flight are kept, the end of the stream closes the window
        if (e.type === "text.delta") useChat.getState().keepStoppedText(turnId, e.text);
        if (e.type === "text.replaced") useChat.getState().applyLive(e);
        if (e.type === "turn.message") useChat.getState().applyLive(e);
        if (e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.cancelled") {
          draining.delete(turnId);
          // the reply finished before Stop landed: this turn is over whichever way it ended, so nothing
          // may still call it the running one (the header read "Working on it…" until the chat was reopened)
          if (useChat.getState().activeTurnId === turnId) useChat.setState({ activeTurnId: null });
        }
        return;
      }
      if (live?.turnId !== turnId) return; // replaced or reset: nothing more from this run
      if (e.type === "turn.completed" || e.type === "turn.failed" || e.type === "turn.cancelled") live = null;
      useChat.getState().applyLive(e);
    },
  });
}

/** Stop the live run: tell the server, then drop the connection once it has had a moment to hear it. */
function liveStop() {
  const run = live;
  const conversationId = useChat.getState().conversationId;
  live = null;
  if (!run) return;
  if (!conversationId) {
    // nothing exists on the server yet: dropping the request is the whole of Stop
    run.ctl.abort();
    return;
  }
  draining.add(run.turnId);
  void api.cancel(conversationId).catch(() => undefined);
  // the turn may only just have been created: say it again as the connection goes, so a message that was
  // still on its way when you pressed Stop does not run
  setTimeout(() => {
    void api.cancel(conversationId).catch(() => undefined);
    run.ctl.abort();
    draining.delete(run.turnId);
  }, 1500);
}

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const scripted = __DEV__ && MOCK ? (require("@/mock/scenarios") as typeof import("@/mock/scenarios")) : undefined;

/** A message goes out: the prototype's canned scenario (dev, behind EXPO_PUBLIC_SYLO_MOCK=1), or the real turn. */
function startTurn(text: string) {
  if (scripted) playScenario(scripted.scenarioForPrompt(text));
  else liveStart(text);
}

/** What follows once you answer a card, by card id (registered as a scenario plays: Scenario.continues). */
const continuations = new Map<string, (outcome: string, picked?: string[]) => Scenario | null>();
/** Turns waiting to start once the running one ends (an answer given while Sylo still works). */
const pendingNext: Scenario[] = [];

/** Go on after an answer: now if Sylo is free, else when the running turn ends. */
function goOn(cardId: string, outcome: string, picked?: string[]) {
  const next = continuations.get(cardId)?.(outcome, picked);
  if (!next) return;
  if (useChat.getState().activeTurnId) {
    pendingNext.push(next);
    return;
  }
  // why a beat: the card has morphed into its receipt before Sylo's next words begin (cause, then effect)
  const t = setTimeout(() => {
    timers.delete(t);
    playScenario(next);
  }, 650);
  timers.add(t);
}

/**
 * The presence follows what waits on you: how many asks are open, the
 * pose they set (money or sending: guard; anything else: needs you), and a takeover (a step only
 * you can do, or the wheel in your hands).
 */
function syncNeedsYou() {
  let count = 0;
  let kind: OpenAsk["pose"] | undefined;
  let takeover: { reason: string } | null = null;
  for (const it of useChat.getState().items) {
    if (it.kind !== "assistant") continue;
    for (const ask of openAsks(it)) {
      count++;
      // money outranks sending outranks the rest: the pose answers the weightiest open ask
      if (ask.pose === "money" || (ask.pose === "send" && kind !== "money") || !kind) kind = ask.pose;
      if (ask.takeover) takeover = { reason: ask.takeover };
    }
    if (it.browser?.control && !it.browser.closedAt)
      takeover ??= { reason: holderOfHold(it.browser.control) === "other" ? heldElsewhereWord() : t`You have control` };
  }
  presence().setSnapshot({ pendingApprovals: count, approvalKind: count ? kind : undefined, takeover, lastReplyNeedsApproval: count > 0 });
}

/** A turn ends as stopped: what you pressed Stop on, or what the server says it cancelled. */
function settleStopped(id: string) {
  clearTimers();
  useChat.setState((s) => ({
    activeTurnId: null,
    queue: [],
    items: updateTurn(s.items, id, (t) => ({
      ...t,
      phase: "stopped",
      textDone: true,
      completedAt: Date.now(),
      // honest: a step cut short reads as stopped, never as done
      steps: t.steps.map((st) => (st.state === "running" ? { ...st, state: "declined" as const, finishedAt: Date.now() } : st)),
      // its browser closes with it (Sylo stops where it is)
      browser: t.browser && !t.browser.closedAt ? { ...t.browser, closedAt: Date.now(), control: null } : t.browser,
    })),
  }));
  pendingNext.length = 0;
  presence().setSnapshot({ activity: null, podState: "awake" });
  syncNeedsYou();
}

export const useChat = create<ChatStore>()(
  keepsAsks(asksOf, (set, get) => ({
    items: [],
    asks: 0,
    activeTurnId: null,
    conversationId: null,
    queue: [],
    reference: null,
    selecting: null,
    selectAt: null,
    selectFrom: null,
    selectReply: null,
    synced: MOCK,
    drewSynced: false,
    signedOut: false,
    reach: "open" as const,
    link: "online" as const,
    home: null,
    canStop: true,

    setReference: (reference) => set({ reference }),
    setSelecting: (id, at, from, reply) => set({ ...selectingState(id, at, from), selectReply: id === null ? null : (reply ?? null) }),
    send: (raw, spoken) => {
      const typed = (raw ?? getDraft()).trim();
      // the composer's own send also takes the attachments staged on it (./attachments); a chip's or a card's words never do
      // (a failed chip is set aside, never sent: it stays on the composer with its reason)
      const staged = raw === undefined && isLive() && carried(staging.getSnapshot()).length > 0;
      if (!typed && !staged) return;
      // a code, and nothing else, typed while a sign-in waits for one goes to that sign-in and never to the chat, a reply's quote included; one the
      // card cannot take is dropped, not sent and not kept to be sent again (./signin-code.ts)
      const code = routeCode({ signins: useSession.getState().signins, typed, raw, staged, live: isLive() }, sayAloud);
      if (code !== "message") {
        setDraft("");
        if (get().reference) set({ reference: null });
        presence().setUI({ listening: false });
        return;
      }
      // a to-do's button put these words in the composer: sending them from there (not a chip's or a card's words) completes it once they are
      // acknowledged (features/things/prefill.ts)
      const todo = raw === undefined ? takePrefill() : null;
      // a message goes out carrying what it is about (./reference.ts): the words a reply answers, or the thing it is about, quoted above yours
      const reference = typed ? get().reference : null;
      const text = reference ? withReply(typed, referenceQuote(reference)) : typed;
      if (reference) set({ reference: null });
      if (get().selecting) get().setSelecting(null);
      if (takesLiveSends()) {
        // words typed or pasted here (not a chip's or a card's, nor a reply's) may be a dump of facts from another app: brought in, or asked
        // about, and never a message unless the person says so (./paste)
        if (raw === undefined && !reference && !staged) {
          const screened = screenSend(typed);
          if (screened === "busy") return;
          if (screened === "kept") {
            setDraft("");
            presence().setUI({ listening: false });
            return;
          }
        }
        // an unedited draft that a quick reply offered is a tap and goes out marked (./draft.ts); read before the field empties
        const offeredOn = raw === undefined && !reference ? draftTappedOn() : undefined;
        // the live thread is your Sylo's (features/chat/link.ts): your words show once its chat has them
        setDraft("");
        presence().setUI({ listening: false });
        // watching starts before the send, so the message's own first appearance is seen as new
        if (todo) onAcked(text, () => useTodos.getState().set(todo, true, "chat"));
        const selected = reference?.selected === undefined ? null : { selected: reference.selected };
        const reply =
          reference?.kind === "reply" && reference.messageId ? { rowId: reference.messageId, quote: referenceQuote(reference), ...selected } : undefined;
        // the chips leave the composer with the message at the tap, still going up if they are: it is drawn at once and goes once they are up (./send-line.ts)
        const uploading = staged ? staging.detach() : undefined;
        if (uploading) sendStagedLive(text, reply, uploading);
        else sendLive(text, reply, offeredOn);
        return;
      }
      // an aim is one send's, and only a live chat has runs to aim at
      dropAim();
      const user: UserItem = { kind: "user", id: spoken?.id ?? nextId("u"), text, at: spoken?.at ?? Date.now(), ...(spoken ? { voice: spoken.voice } : null) };
      // why: the composer clears instantly on send; a question still open
      // on its chips was answered in your own words instead (typing always stays open)
      const yourself = { outcome: "yourself" as const, at: user.at };
      set((s) => ({
        items: [
          ...s.items
            .filter((it) => it.id !== user.id)
            .map((it) =>
              it.kind === "assistant" && it.requests?.some((r) => r.request.kind === "choice" && !r.answer)
                ? { ...it, requests: it.requests.map((r) => (r.request.kind === "choice" && !r.answer ? { ...r, answer: yourself } : r)) }
                : it,
            ),
          user,
        ],
      }));
      setDraft("");
      syncNeedsYou();
      presence().setUI({ listening: false });
      // the sample chat has nothing to wait for: its words are taken at once
      if (todo) useTodos.getState().set(todo, true, "chat");
      // the sample chat's Sylo answers a short thanks or "ok" with a reaction and no words, a beat after yours land (./sylo-reaction.ts)
      const reaction = MOCK ? sampleReaction(typed) : null;
      if (reaction) {
        const t = setTimeout(() => {
          timers.delete(t);
          set((st) => ({ items: st.items.map((it) => (it.id === user.id && it.kind === "user" ? { ...it, reaction } : it)) }));
          // told only while your words still end the chat, as the live chat tells it
          if (get().items.findLast((it) => it.kind === "user")?.id === user.id) {
            sayAloud(syloReacted(presence().snapshot.agentName, reaction));
          }
          playCreatureOneShot(reactionShot(reaction));
        }, SAMPLE_REACTS_AFTER);
        timers.add(t);
        return;
      }
      if (get().activeTurnId) {
        set((s) => ({ queue: [...s.queue, text] }));
        return;
      }
      startTurn(text);
    },

    stop: () => {
      const id = get().activeTurnId;
      if (!id) return;
      if (isLive()) {
        stopLive();
        return;
      }
      liveStop();
      settleStopped(id);
    },

    reset: () => {
      clearTimers();
      live?.ctl.abort();
      live = null;
      draining.clear();
      if (pleasedTimer) clearTimeout(pleasedTimer);
      pendingNext.length = 0;
      dropPrefill();
      setDraft("");
      set({
        items: [],
        activeTurnId: null,
        conversationId: null,
        queue: [],
        reference: null,
        selecting: null,
        selectAt: null,
        selectFrom: null,
        selectReply: null,
        signedOut: false,
        reach: "open",
        link: "online",
        home: null,
        canStop: true,
      });
      presence().setSnapshot({
        activity: null,
        podState: "awake",
        pendingApprovals: 0,
        approvalKind: undefined,
        takeover: null,
        lastReplyNeedsApproval: false,
      });
      presence().setUI({ pleasedFlash: false, listening: false });
    },

    choose: (turnId, cardId, { send = true } = {}) => {
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      if (!turn || turn.chosenCardId) return;
      set((s) => ({ items: updateTurn(s.items, turnId, (t) => ({ ...t, chosenCardId: cardId })) }));
      const reply = turn.cards?.find((c) => c.id === cardId)?.reply;
      if (!send || !reply) return;
      // why 420 ms: the others step back first (settle), then your words go out; cause before effect
      const t = setTimeout(() => {
        timers.delete(t);
        get().send(reply);
      }, 420);
      timers.add(t);
    },

    decide: (turnId, outcome, { forErrand } = {}) => {
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      if (!turn?.approval || turn.decision) return;
      const approvalId = turn.approval.id;
      // a yes that isn't money waits with Undo (money had its slide and Face ID; a no changes nothing)
      const undoUntil = outcome === "approved" && turn.approval.kind !== "money" ? Date.now() + undoWindowMs() : undefined;
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) =>
          t.decision ? t : { ...t, decision: { outcome, at: Date.now(), forErrand: forErrand || undefined, undoUntil } },
        ),
      }));
      syncNeedsYou();
      const result = forErrand && outcome === "approved" ? "errand" : outcome;
      if (!undoUntil) goOn(approvalId, result);
      else {
        const t = setTimeout(
          () => {
            timers.delete(t);
            const now = (get().items.find((it) => it.id === turnId) as AssistantItem | undefined)?.decision;
            // still yes (not taken back in the window): the act would go now, and Sylo goes on
            if (now?.undoUntil === undoUntil) goOn(approvalId, result);
          },
          Math.max(0, undoUntil - Date.now()),
        );
        timers.add(t);
      }
      if (outcome === "approved") {
        // the header hedgehog's milestone beat, <= 600 ms (the approval's Done)
        if (pleasedTimer) clearTimeout(pleasedTimer);
        presence().setUI({ pleasedFlash: true });
        pleasedTimer = setTimeout(() => presence().setUI({ pleasedFlash: false }), 600);
      } else {
        // a calm nod after a no; never a sad face
        presence().play("nod");
      }
    },

    undecide: (turnId) => {
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      const until = turn?.decision?.undoUntil;
      if (!until || Date.now() > until) return;
      set((s) => ({ items: updateTurn(s.items, turnId, (t) => ({ ...t, decision: undefined })) }));
      syncNeedsYou();
    },

    react: (turnId, reaction) => {
      const turn = get().items.find((it) => it.id === turnId);
      if (isLive()) {
        if (turn?.kind !== "assistant" || turn.seq === undefined) return;
        // your Sylo keeps it from now on, over any an earlier build kept on this device; the mirror shows it at once (./link.ts)
        if (turn.serverId && useReactions.getState().byMessage[turn.serverId]) useReactions.getState().set(turn.serverId, null);
        for (const [seq, each] of reactionsTold({ seq: turn.seq, reactedSeqs: turn.reactedSeqs }, reaction)) reactLive(seq, each);
      } else {
        set((st) => ({ items: updateTurn(st.items, turnId, (t) => ({ ...t, reaction: reaction ?? undefined })) }));
        // kept on this device by the message's id, so a chat redrawn from the server still shows it (./reaction.ts)
        if (turn?.kind === "assistant") useReactions.getState().set(messageIdOf(turn), reaction);
      }
      const mood = reaction ? reactionMood(reaction) : null;
      if (!mood) return;
      if (mood === "heard") {
        // heard, calmly: a nod, never a sad face
        presence().play("nod");
        return;
      }
      if (pleasedTimer) clearTimeout(pleasedTimer);
      presence().setUI({ pleasedFlash: true });
      pleasedTimer = setTimeout(() => presence().setUI({ pleasedFlash: false }), 600);
    },

    unkeep: (turnId) => {
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      if (!turn?.kept || turn.kept.undone) return;
      if (turn.kept.place === "ways") useWays.getState().drop(turn.kept.id);
      else if (turn.kept.pageId) useMepedia.getState().unremember(turn.kept.pageId, turn.kept.id);
      set((s) => ({ items: updateTurn(s.items, turnId, (t) => (t.kept ? { ...t, kept: { ...t.kept, undone: true } } : t)) }));
    },

    answer: (turnId, requestId, outcome, picked) => {
      if (isLive()) {
        // a real browser task's hand-over: "Not now" stops the task; taking the wheel answers it on its own
        const run = runOfRow(turnId);
        if (run !== undefined) {
          if (outcome === "declined") declineHandover(run, requestId);
          return;
        }
        answerLive(requestId, outcome, picked);
        return;
      }
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      const r = turn?.requests?.find((x) => x.request.id === requestId);
      if (!r || r.answer) return;
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) => ({
          ...t,
          requests: t.requests?.map((x) => (x.request.id === requestId ? { ...x, answer: { outcome, at: Date.now(), picked } } : x)),
        })),
      }));
      syncNeedsYou();
      if (outcome !== "expired") goOn(requestId, outcome, picked);
    },

    reask: (turnId, requestId) => {
      const turn = get().items.find((it) => it.id === turnId) as AssistantItem | undefined;
      const r = turn?.requests?.find((x) => x.request.id === requestId);
      // only an ask that ran out (or that you turned down) can be asked again; once
      if (!r?.answer || (r.answer.outcome !== "expired" && r.answer.outcome !== "declined")) return;
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) => ({
          ...t,
          requests: t.requests?.map((x) => (x.request.id === requestId ? { ...x, answer: { outcome: "again" as const, at: Date.now() } } : x)),
        })),
      }));
      goOn(requestId, "again");
    },

    settle: (turnId, artifactId, state) => {
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) => ({
          ...t,
          artifacts: t.artifacts?.map((a) => (a.artifact.id === artifactId ? { ...a, state: state ? { ...state, at: Date.now() } : undefined } : a)),
        })),
      }));
      syncNeedsYou();
      // an Undo isn't an outcome Sylo goes on from; a send, an apply or an add is, once it stands
      if (!state || state.status === "undone") return;
      if (!state.undoUntil) {
        goOn(artifactId, state.status);
        return;
      }
      const t = setTimeout(
        () => {
          timers.delete(t);
          const now = (get().items.find((it) => it.id === turnId) as AssistantItem | undefined)?.artifacts?.find((a) => a.artifact.id === artifactId)?.state;
          // still sent (not taken back in the window): the server effect would go now, and Sylo goes on
          if (now?.status === state.status && now.undoUntil === state.undoUntil) goOn(artifactId, state.status);
        },
        Math.max(0, state.undoUntil - Date.now()),
      );
      timers.add(t);
    },

    revise: (turnId, artifact) => {
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) => ({
          ...t,
          // only while it's still yours to change (nothing sent, applied or added yet)
          artifacts: t.artifacts?.map((a) => (a.artifact.id === artifact.id && !a.state ? { ...a, artifact } : a)),
        })),
      }));
    },

    takeWheel: (turnId) => {
      const run = isLive() ? runOfRow(turnId) : undefined;
      if (run !== undefined) {
        takeWheelLive(run);
        return;
      }
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) => (t.browser && !t.browser.closedAt ? { ...t, browser: { ...t.browser, control: { since: Date.now() } } } : t)),
      }));
      syncNeedsYou();
      // Sylo waits while you drive: the rest of this turn holds until you hand it back (only when the
      // wheel was really taken: a closed browser can't be, and nothing would resume it)
      const held = get().items.find((it) => it.id === turnId);
      if (held?.kind === "assistant" && held.browser?.control) pauseTurn(turnId);
    },

    handBack: (turnId, note, asked = false) => {
      const run = isLive() ? runOfRow(turnId) : undefined;
      if (run !== undefined) {
        handBackLive(run, note, asked);
        return;
      }
      set((s) => ({
        items: updateTurn(s.items, turnId, (t) =>
          t.browser ? { ...t, browser: { ...t.browser, control: null, handedBack: { at: Date.now(), note: note?.trim() || undefined } } } : t,
        ),
      }));
      syncNeedsYou();
      resumeTurn(turnId);
    },

    loadConversation: (id, messages) => {
      clearTimers();
      live?.ctl.abort();
      live = null;
      pendingNext.length = 0;
      set({ items: itemsFromMessages(messages), conversationId: id, activeTurnId: null, queue: [] });
      presence().setSnapshot({
        activity: null,
        podState: "awake",
        pendingApprovals: 0,
        approvalKind: undefined,
        takeover: null,
        lastReplyNeedsApproval: false,
      });
    },

    keepStoppedText: (turnId, text) => {
      set((s) => ({ items: updateTurn(s.items, turnId, (t) => (t.phase === "stopped" ? { ...t, text: t.text + text, textAt: Date.now() } : t)) }));
    },

    applyLive: (e) => {
      if (e.type === "turn.message") {
        set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, serverId: e.messageId })) }));
        return;
      }
      if (e.type === "text.replaced") {
        // the whole reply, in place: no new turn, no fade (the renderer remounts on `replaced`, already settled)
        set((s) => ({
          items: updateTurn(s.items, e.turnId, (t) => ({
            ...t,
            text: e.text,
            textAt: Date.now(),
            replaced: (t.replaced ?? 0) + 1,
            firstEventAt: t.firstEventAt ?? Date.now(),
          })),
        }));
        return;
      }
      if (e.type === "turn.cancelled") {
        // the server cancelled it (Stop from another device, or after yours landed): the same end as pressing Stop
        if (get().activeTurnId === e.turnId) settleStopped(e.turnId);
        return;
      }
      if (e.type === "turn.failed" && e.failure === "daily_limit") {
        get().apply({ type: "turn.failed", turnId: e.turnId, failure: "general" });
        set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, failure: "daily_limit" as const })) }));
        return;
      }
      get().apply(e as ChatEvent);
      // the server's clock, not this device's receipt times, says how long the turn took
      if ((e.type === "turn.completed" || e.type === "turn.failed") && e.workedMs !== undefined) {
        const workedMs = e.workedMs;
        set((st) => ({ items: updateTurn(st.items, e.turnId, (t) => ({ ...t, workedMs })) }));
      }
    },

    apply: (e) => {
      const now = Date.now();
      switch (e.type) {
        case "turn.started": {
          const turn: AssistantItem = {
            kind: "assistant",
            id: e.turnId,
            trigger: e.trigger,
            startedAt: now,
            firstEventAt: null,
            steps: [],
            text: "",
            textAt: now,
            textDone: false,
            phase: "waiting",
            completedAt: null,
          };
          set((s) => ({
            items: [...s.items.map((it) => (it.kind === "assistant" && it.phase === "stopped" && !it.moved ? { ...it, moved: true } : it)), turn],
            activeTurnId: e.turnId,
          }));
          if (e.trigger === "first-run") {
            // the first message after onboarding: the `making` milestone beat, once
            presence().setUI({ pleasedFlash: true });
            if (pleasedTimer) clearTimeout(pleasedTimer);
            pleasedTimer = setTimeout(() => presence().setUI({ pleasedFlash: false }), 2600);
            return;
          }
          // nothing runs yet: Sylo thinks (the avatar's paw at its chin), then works once a step starts
          presence().setSnapshot({ activity: { label: t`Working on it`, reading: false, thinking: true, turn: true }, podState: "working" });
          return;
        }
        case "step.started": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              firstEventAt: t.firstEventAt ?? now,
              phase: "working",
              steps: [
                ...t.steps,
                {
                  id: e.stepId,
                  label: e.label,
                  kind: e.kind,
                  site: e.site,
                  ...(e.app ? { app: e.app } : null),
                  state: "running",
                  actions: [],
                  startedAt: now,
                  finishedAt: null,
                },
              ],
            })),
          }));
          presence().setSnapshot({ activity: { label: e.label, reading: e.kind === "browser" || e.kind === "search", turn: true } });
          return;
        }
        case "step.progress": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              steps: t.steps.map((st) => (st.id === e.stepId ? { ...st, actions: [...st.actions, { text: e.action, at: now }] } : st)),
            })),
          }));
          return;
        }
        case "step.finished": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              // the server may name the sites a step read when it finishes (additive to the prototype's event)
              steps: t.steps.map((st) =>
                st.id === e.stepId ? { ...st, state: e.state, finishedAt: now, site: st.site ?? (e as { sites?: SiteRef[] }).sites?.[0] } : st,
              ),
            })),
          }));
          return;
        }
        case "text.delta": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              firstEventAt: t.firstEventAt ?? now,
              phase: "writing",
              text: t.text + e.text,
              textAt: now,
            })),
          }));
          const label = presence().snapshot.activity?.label;
          // a greeting isn't work: the hedgehog stays as it is (never claims more than is happening)
          const greeting = get().items.find((it) => it.id === e.turnId && it.kind === "assistant" && it.trigger === "first-run");
          if (!greeting && label !== "Writing") presence().setSnapshot({ activity: { label: "Writing", reading: false, turn: true } });
          return;
        }
        case "text.completed": {
          set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, textDone: true })) }));
          return;
        }
        case "turn.completed":
        case "turn.failed": {
          const failed = e.type === "turn.failed";
          let finished: AssistantItem | null = null;
          set((s) => ({
            activeTurnId: s.activeTurnId === e.turnId ? null : s.activeTurnId,
            items: updateTurn(s.items, e.turnId, (t) => {
              finished = { ...t, phase: failed ? "failed" : "done", textDone: true, completedAt: now, failure: failed ? e.failure : undefined };
              return finished;
            }),
          }));
          const wasGreeting = (finished as AssistantItem | null)?.trigger === "first-run";
          // a reply that waits on you (an approval, a request, a draft to send) goes
          // straight to its pose, no pleased flash
          const ended = finished as AssistantItem | null;
          const asks = !!ended && turnNeedsYou(ended);
          // a successful reply hands the hedgehog over after the fold (below); anything else, at once
          if (failed || wasGreeting || asks) presence().setSnapshot({ activity: null, podState: "awake" });
          if (!failed && !wasGreeting && !asks) {
            // "pleased" for 1.4 s when a reply lands (skipped when it needs approval).
            // why 600 ms late: the ledger's fold owns that moment; the hedgehog's clip swap (a video
            // decoder spinning up) waits until the receipt has landed, so the two never share a frame
            if (pleasedTimer) clearTimeout(pleasedTimer);
            pleasedTimer = setTimeout(() => {
              presence().setSnapshot({ activity: null, podState: "awake" });
              presence().setUI({ pleasedFlash: true });
              pleasedTimer = setTimeout(() => presence().setUI({ pleasedFlash: false }), 1400);
            }, 600);
          }
          // one announcement per finished reply
          const done = finished as AssistantItem | null;
          if (done && done.text) {
            const name = presence().snapshot.agentName;
            sayAloud(`${name} replied: ${announcedText(done.text).slice(0, 160)}`);
          }
          // queued follow-ups go next: your typed messages first, then what an answer set going
          const [nextUp, ...rest] = get().queue;
          if (nextUp) {
            set({ queue: rest });
            const t = setTimeout(() => startTurn(nextUp), 400);
            timers.add(t);
          } else if (pendingNext.length) {
            const next = pendingNext.shift()!;
            const t = setTimeout(() => playScenario(next), 650);
            timers.add(t);
          }
          return;
        }
        // ── cards, approvals
        case "cards": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              cards: e.cards,
              cardOrder: e.order ?? t.cardOrder,
              pickCardId: e.pickCardId ?? t.pickCardId,
              cardsAt: now,
            })),
          }));
          return;
        }
        case "cards.ranked": {
          set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, cardOrder: e.order, pickCardId: e.pickCardId })) }));
          return;
        }
        case "approval.requested": {
          set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, approval: e.approval, approvalAt: now })) }));
          syncNeedsYou();
          return;
        }
        // ── requests and artifacts, the live browser
        case "request": {
          set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, requests: [...(t.requests ?? []), { request: e.request, at: now }] })) }));
          syncNeedsYou();
          return;
        }
        case "request.expired": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) => ({
              ...t,
              requests: t.requests?.map((r) => (r.request.id === e.requestId && !r.answer ? { ...r, answer: { outcome: "expired" as const, at: now } } : r)),
            })),
          }));
          syncNeedsYou();
          return;
        }
        case "artifact": {
          // an artifact the turn already shows is that card, as it is now (a picture that was being made, made): it keeps its place and its moment
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) =>
              t.artifacts?.some((a) => a.artifact.id === e.artifact.id)
                ? { ...t, artifacts: t.artifacts.map((a) => (a.artifact.id === e.artifact.id ? { ...a, artifact: e.artifact } : a)) }
                : { ...t, artifacts: [...(t.artifacts ?? []), { artifact: e.artifact, at: now }] },
            ),
          }));
          syncNeedsYou();
          return;
        }
        case "browser.opened": {
          // one live card per browser: the same session going on in a new turn (after you answered)
          // leaves the earlier card as its record
          set((s) => ({
            items: s.items.map((it) => {
              if (it.kind !== "assistant") return it;
              if (it.id === e.turnId) return { ...it, browser: { session: e.browser, at: now } };
              if (it.browser?.session.id === e.browser.id && !it.browser.closedAt) return { ...it, browser: { ...it.browser, closedAt: now, control: null } };
              return it;
            }),
          }));
          syncNeedsYou();
          return;
        }
        case "browser.action": {
          set((s) => ({
            items: updateTurn(s.items, e.turnId, (t) =>
              t.browser
                ? {
                    ...t,
                    browser: {
                      ...t.browser,
                      action: e.action,
                      log: [...(t.browser.log ?? []), { action: e.action, url: e.url, at: now }],
                      session: { ...t.browser.session, url: e.url ?? t.browser.session.url, title: e.title ?? t.browser.session.title },
                    },
                  }
                : t,
            ),
          }));
          return;
        }
        case "browser.closed": {
          // with `id`: that session closes wherever it's live (an errand stopped after an answer);
          // without: this turn's browser
          const closes = (t: AssistantItem) => !!t.browser && !t.browser.closedAt && (e.id ? t.browser.session.id === e.id : t.id === e.turnId);
          set((s) => ({
            items: s.items.map((it) => (it.kind === "assistant" && closes(it) ? { ...it, browser: { ...it.browser!, closedAt: now, control: null } } : it)),
          }));
          syncNeedsYou();
          return;
        }
        case "memory.kept": {
          if (e.way) {
            const id = useWays.getState().add(e.way, e.fact, { kind: "chat", at: clockNow(), quote: e.quote });
            if (id) set((s) => ({ items: updateTurn(s.items, e.turnId, (t) => ({ ...t, kept: { place: "ways", id, text: e.fact, say: e.say } })) }));
            return;
          }
          const kept = useMepedia.getState().remember({ text: e.fact, quote: e.quote, mark: e.mark, reply: e.reply });
          if (kept)
            set((s) => ({
              items: updateTurn(s.items, e.turnId, (t) => ({
                ...t,
                kept: { place: "mepedia", id: kept.factId, pageId: kept.pageId, text: e.fact, say: e.say },
              })),
            }));
          return;
        }
      }
    },
  })),
);

export type PlayOptions = {
  /** Speed multiplier (2 = twice as fast). */
  pace?: number;
  /** Apply every event up to this many ms instantly (dev states land mid-scenario). */
  seek?: number;
  /** After seeking, stop there (a still frame of a running ledger). */
  freeze?: boolean;
};

/**
 * A hand-over that waits on the Vault is quiet for 90 s at Transcendence (./cards/browser/vault-step.ts), so the count of asks, the presence and the
 * rows' own cards depend on the level and the clock, not only on the items. When either moves, the rows that hold one are made anew (a row's count is kept
 * with the row object: ./asks.ts) and read again.
 */
onVaultChange(() => {
  const items = remakeVaultRows(useChat.getState().items);
  if (items === undefined) return;
  useChat.setState({ items });
  syncNeedsYou();
});

/** Play a scenario's events into the store. Returns the turn id. */
/** Dev: default pace for every scenario played from now on (`?pace=2` speeds up headless runs). */
let devPace = 1;
export function setDevPace(p: number) {
  if (__DEV__ && p > 0) devPace = p;
}

export function playScenario(scenario: Scenario, { pace = devPace, seek = 0, freeze = false }: PlayOptions = {}): string {
  const turnId = nextId("t");
  // what follows each of this scenario's cards, once you answer it
  for (const [id, next] of Object.entries(scenario.continues ?? {})) continuations.set(id, next);
  const apply = useChat.getState().apply;
  const backdated = Date.now() - seek;
  for (const { at, event } of scenario.events) {
    const full = { ...event, turnId } as ChatEvent;
    if (at <= seek) {
      apply(full);
      continue;
    }
    if (freeze) continue;
    later(turnId, full, (at - seek) / pace);
  }
  if (seek > 0) {
    // seeked turns keep honest clocks: the stopwatch and step times read as if it really ran
    useChat.setState((s) => ({
      items: updateTurn(s.items, turnId, (t) => ({
        ...t,
        startedAt: backdated,
        steps: t.steps.map((st) => ({
          ...st,
          startedAt: backdated + eventAt(scenario, "step.started", st.id),
          finishedAt: st.finishedAt ? backdated + eventAt(scenario, "step.finished", st.id) : null,
          actions: st.actions.map((a) => ({ ...a, at: 0 })),
        })),
        completedAt: t.completedAt ? backdated + Math.min(seek, scenarioEnd(scenario)) : null,
        cardsAt: t.cardsAt ? backdated + typeAt(scenario, "cards") : undefined,
        approvalAt: t.approvalAt ? backdated + typeAt(scenario, "approval.requested") : undefined,
        requests: t.requests?.map((r) => ({ ...r, at: backdated + cardAt(scenario, r.request.id) })),
        artifacts: t.artifacts?.map((a) => ({ ...a, at: backdated + cardAt(scenario, a.artifact.id) })),
        browser: t.browser
          ? {
              ...t.browser,
              at: backdated + typeAt(scenario, "browser.opened"),
              closedAt: t.browser.closedAt ? backdated + typeAt(scenario, "browser.closed") : undefined,
            }
          : undefined,
        textAt: 0,
      })),
    }));
  }
  return turnId;
}

function eventAt(s: Scenario, type: "step.started" | "step.finished", stepId: string) {
  return s.events.find((x) => x.event.type === type && "stepId" in x.event && x.event.stepId === stepId)?.at ?? 0;
}

function typeAt(s: Scenario, type: ChatEvent["type"]) {
  return s.events.find((x) => x.event.type === type)?.at ?? 0;
}

/** When a request or artifact arrived in a scenario (by its id). */
function cardAt(s: Scenario, id: string) {
  return (
    s.events.find((x) => (x.event.type === "request" && x.event.request.id === id) || (x.event.type === "artifact" && x.event.artifact.id === id))?.at ?? 0
  );
}

function scenarioEnd(s: Scenario) {
  return s.events.reduce((m, e) => Math.max(m, e.at), 0);
}

/** Dev: put a finished exchange into the transcript instantly. */
export function seedExchange(scenario: Scenario) {
  if (scenario.prompt) {
    useChat.setState((s) => ({
      items: [...s.items, { kind: "user", id: nextId("u"), text: scenario.prompt!, at: Date.now() - scenarioEnd(scenario) - 1000 }],
    }));
  }
  return playScenario(scenario, { seek: scenarioEnd(scenario) });
}
