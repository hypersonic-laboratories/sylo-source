/**
 * Your Sylo's real approvals as the designed card shows them: src/core's cards and receipts (`useApprovalCards`) as `Ask`s, and which of them
 * the dock above the composer shows in the thread on screen. Pure: the dock (ApprovalDock) keeps the memo and draws; ./held.ts holds a yes
 * through its Undo window.
 *
 * - Every word about the action is `ApprovalWords`: written on this device from the signed action object (src/core/chat/approval.ts), never
 *   by the model or the server. The title is its `ask`, the line under it its `account`, the rows its `rows` in order, the detail its whole
 *   `body`. This file adds only the words of the card itself: the commit's label, how long the ask stands, what became of it.
 * - The commit is by what the action is: a send, an event, a share and an app's action are a tap; a delete and a purchase can't be taken
 *   back, so they're a hold. There is no wider yes ("Allow for this errand") on a real approval: your Sylo takes one approval for one action.
 * - What became of a card comes from the card's own state (approved, then how carrying it out ended; declined; out of time; withdrawn), and
 *   a yes your Sylo didn't take brings the card back with a plain reason. Codes stay out of the words.
 * - A yes that was pressed and never went is said on the card too: nobody is left believing an approval was sent when none was.
 * - A held yes says what it is a yes to, in the card's own head ("Your yes to send a message goes to Sylo in 6 seconds"), and its first
 *   row beside it when that is short: the Undo window shows which action is about to go.
 * - A card's answers rest before a press on them counts (`restedAnswers`, ../cards/rest.ts): a press on its way to another card, or to
 *   the one this card was a moment ago, answers nothing.
 */

import { t } from "@lingui/core/macro";
import { contactOf } from "@sylo/protocol/client/requests";
import type { ApprovalReceipt, ApprovalView } from "@/core/chat/store";
import { i18n } from "@/i18n";
import { type ApprovalWords, withAllowedLabel } from "../../../core/chat/approval";
import { homeOf } from "../../../core/chat/asks-by-chat";
// by path, not by alias: the tests run this file in Node, where only types may come through '@/'
import { approvalAnswerLine, approvalReceiptLine, noticeLine } from "../../../core/chat/copy";
import { repeatWords } from "../../../core/vault/pay-core";
import type { ReceiptSpec } from "../cards/CardShell";
import type { DrawnCard, PressRest } from "../cards/rest";
import { type Ask, type AskDraft, type AskGlyph, askLabel } from "./ask";
import type { ContactFace } from "./contact";
import { type Dropped, type HeldYes, LONG_WINDOW } from "./held";

/** The receipts a real card can become, by what happened. */
export type LiveOutcome = "held" | "approving" | "declining" | "approved" | "done" | "failed" | "interrupted" | "declined" | "expired" | "closed";

/** src/core writes its lines with a typewriter's apostrophe; the designed screens set a real one. */
function typeset(line: string): string {
  return line.replace(/'/g, "’");
}

const GLYPH: Record<ApprovalWords["kind"], AskGlyph> = {
  send: "send",
  event: "calendar",
  purchase: "pay",
  delete: "delete",
  share: "share",
  call: "call",
  app: "other",
  code: "other",
};

/** What "Not now" leaves as it was, for its hint and for Undo's. */
function keepsWords(kind: ApprovalWords["kind"]): string {
  switch (kind) {
    case "send":
      return t`Nothing is sent.`;
    case "event":
      return t`Nothing changes.`;
    case "purchase":
      return t`Nothing is paid.`;
    case "delete":
      return t`Nothing is deleted.`;
    case "share":
      return t`Nothing is shared.`;
    case "call":
      return t`No call is made.`;
    case "app":
    case "code":
      return t`Nothing is done.`;
  }
}

/** What "Not now" leaves on a card that names no action: one this device can't read, or one that changed while it waited. */
const nothingDone = () => t`Nothing is done.`;

/** Why a yes that was pressed never went, as the card says it when it comes back. */
function droppedWords(why: Dropped): string {
  return why === "changed"
    ? t`This changed after your yes, so your yes wasn’t sent. Read it again, then answer.`
    : t`Your yes wasn’t sent in time, so nothing was done. Answer again.`;
}

export type CommitWords = { commit: string; hold: boolean; act: string; keeps: string; commitHint?: string };

/** The yes, in the action's own words: a tap for a send, an event or a share; a hold for a delete or a purchase, which can't be taken back. */
export function commitWords(words: ApprovalWords): CommitWords {
  const act = words.ask.charAt(0).toUpperCase() + words.ask.slice(1);
  const keeps = keepsWords(words.kind);
  const holdHint = t`Hold until it fills. You can undo it for a few seconds.`;
  switch (words.kind) {
    case "send":
      return { commit: t`Send`, hold: false, act, keeps };
    case "event":
      return { commit: words.ask.startsWith("add") ? t`Add it` : t`Change it`, hold: false, act, keeps };
    case "share":
      return { commit: t`Share`, hold: false, act, keeps };
    case "delete":
      return { commit: t`Hold to delete`, hold: true, act, keeps, commitHint: holdHint };
    case "purchase":
      return { commit: t`Hold to pay`, hold: true, act, keeps, commitHint: holdHint };
    case "call":
      return { commit: t`Call`, hold: false, act, keeps, commitHint: t`You can undo it for a few seconds, and end the call any time.` };
    case "app":
      return { commit: t`Approve`, hold: false, act, keeps };
    case "code":
      return { commit: t`Allow`, hold: false, act, keeps };
  }
}

/** A moment as the card says it: the time today, the day too on any other. */
export function whenWords(at: number, now: number): string {
  const moment = new Date(at);
  const time = i18n.date(moment, { hour: "numeric", minute: "2-digit" });
  const sameDay = moment.toDateString() === new Date(now).toDateString();
  if (sameDay) return time;
  const day = i18n.date(moment, { month: "short", day: "numeric" });
  return t`${day}, ${time}`;
}

/** How long the ask stands: until your Sylo stops waiting for an answer. */
export function untilWords(name: string, expires: number, now: number): string {
  const when = whenWords(expires, now);
  return t`${name} waits for your answer until ${when}`;
}

const waitedWords = (name: string, when: string) => t`${name} waited for your answer until ${when}`;

/** What became of a card, in one line, as its receipt says it. */
export function receiptWords(receipt: Pick<ApprovalReceipt, "state" | "outcome">): string {
  return typeset(approvalReceiptLine({ cardId: "", words: undefined, ...receipt }));
}

/** What a held yes says: where it goes and when, and which action it is for when that is known. */
function heldWords(name: string, seconds: number, what: string | undefined): string {
  if (seconds <= 1) return what === undefined ? t`Your yes goes to ${name} in a second.` : t`Your yes to ${what} goes to ${name} in a second.`;
  return what === undefined ? t`Your yes goes to ${name} in ${seconds} seconds.` : t`Your yes to ${what} goes to ${name} in ${seconds} seconds.`;
}

/** The longest head, and the longest first row, a held yes repeats: past these the receipt keeps its plain line, or the head alone. */
const HELD_HEAD = 48;
const HELD_ROW = 40;

/**
 * What a held yes is a yes to, in the card's own words and nothing else: its head ("send a message"), and its first row as the card
 * writes it ("To: priya@example.com") when that is one short line. Undefined when the head is too long to repeat in a receipt.
 */
export function yesTo(words: ApprovalWords): string | undefined {
  if (words.ask.length > HELD_HEAD || words.ask.includes("\n")) {
    return undefined;
  }
  const first = words.rows[0];
  const isShortRow = first !== undefined && first.value !== "" && !first.value.includes("\n") && first.label.length + first.value.length <= HELD_ROW;
  return isShortRow ? `${words.ask} (${first.label}: ${first.value})` : words.ask;
}

/**
 * What a real card becomes, for each thing that can happen to it. `seconds` is how long a held yes waits; `undo` is the receipt's Undo while
 * one is held; `now`, given for a long wait, sends the same yes without the rest of it; `what` is what the held yes is a yes to (`yesTo`).
 */
export function liveReceipts(
  name: string,
  keeps: string,
  seconds: number,
  undo: () => void,
  now?: () => void,
  what?: string,
): Record<LiveOutcome, ReceiptSpec> {
  const line = receiptWords;
  const long = now !== undefined && seconds * 1000 > LONG_WINDOW;
  return {
    // nothing is signed or sent until the window closes, and the receipt says so, and which action the yes is for
    held: {
      mark: "neutral",
      text: heldWords(name, seconds, what),
      // it counts down and can be taken back: an ending only once the window closes
      passing: true,
      actions: [
        { label: t`Undo`, hint: t`Takes back your yes. ${keeps}`, onPress: undo },
        ...(long ? [{ label: t`Send now`, hint: t`Sends your yes to ${name} without waiting`, onPress: now }] : []),
      ],
    },
    approving: { mark: "working", text: typeset(approvalAnswerLine({ kind: "sending", decision: "approve" }) ?? "") },
    declining: { mark: "working", text: typeset(approvalAnswerLine({ kind: "sending", decision: "decline" }) ?? "") },
    approved: { mark: "done", text: line({ state: "approved" }) },
    done: { mark: "done", text: line({ state: "approved", outcome: "done" }) },
    failed: { mark: "failed", text: line({ state: "approved", outcome: "failed" }) },
    interrupted: { mark: "failed", text: line({ state: "approved", outcome: "interrupted" }) },
    declined: { mark: "neutral", text: line({ state: "declined" }) },
    expired: { mark: "neutral", text: line({ state: "expired" }) },
    closed: { mark: "neutral", text: line({ state: "closed" }) },
  };
}

/** Which receipt a card shows, or null while it waits for an answer. */
export function liveOutcome(view: ApprovalView | undefined, receipt: ApprovalReceipt | undefined, held: HeldYes | undefined): LiveOutcome | null {
  if (view === undefined) {
    if (receipt === undefined) return null;
    return receipt.state === "approved" ? (receipt.outcome ?? "approved") : receipt.state;
  }
  if (held !== undefined) return "held";
  if (view.answer.kind === "sending") return view.answer.decision === "approve" ? "approving" : "declining";
  return null;
}

/**
 * Whether two lists of open cards read the same. The chat builds its list afresh whenever anything in the conversation changes (each word
 * your Sylo writes), so the dock compares what the cards say, and draws again only when one of them changed.
 */
export function sameViews(a: readonly ApprovalView[], b: readonly ApprovalView[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((view, i) => {
    const other = b[i];
    if (other === undefined) return false;
    const answer = view.answer;
    const sameAnswer =
      answer.kind === other.answer.kind &&
      (answer.kind !== "sending" || (other.answer.kind === "sending" && answer.decision === other.answer.decision)) &&
      (answer.kind !== "refused" || (other.answer.kind === "refused" && answer.code === other.answer.code)) &&
      (answer.kind !== "unconfirmed" || (other.answer.kind === "unconfirmed" && answer.reason === other.answer.reason));
    return (
      view.cardId === other.cardId &&
      view.expires === other.expires &&
      view.thread === other.thread &&
      view.runId === other.runId &&
      view.words === other.words &&
      // a yes carries the reading of the card as drawn: a list kept past a new reading would hand the chat one it no longer takes
      view.reading === other.reading &&
      view.isChanged === other.isChanged &&
      view.root === other.root &&
      view.canRevise === other.canRevise &&
      view.isRevising === other.isRevising &&
      sameAnswer
    );
  });
}

export type LiveCard = {
  cardId: string;
  /** The card that first stood here: a card the person revised keeps its place in the dock under it (`ApprovalView.root`). */
  root?: string;
  /** The card while it's open. */
  view?: ApprovalView;
  /** What became of it, once it isn't. */
  receipt?: ApprovalReceipt;
};

export type LiveAskInput = LiveCard & {
  name: string;
  held?: HeldYes;
  /** This device couldn't sign for it when asked to. */
  notSigned?: boolean;
  /** A yes was pressed for it and never went (./held.ts): the card says why. */
  dropped?: Dropped;
  /** This device's clock is past the ask's time. */
  past?: boolean;
  now: number;
  onApprove: () => unknown;
  onDecline: () => unknown;
  onUndo: () => void;
  /** Sends a held yes at once: offered on its receipt when the wait is a long one. */
  onSendNow?: () => void;
  /** Opens the full editor on the email (client protocol, rule 748: its save is a revision of the card this ask draws). */
  onOpenEditor?: () => void;
  /** Puts an address the card left off on its Cc line, as a revision (client protocol, rule 748). */
  onAddLeftOff?: (address: string) => void;
  /** How long a yes would wait here before it goes (seconds): what the held receipt says before any yes is held, so it's measured as it will read. */
  windowSeconds?: number;
  /** Opens the account's settings at its pre-approval: offered only where the card carries `always` (client protocol, rule 807). */
  onAlways?: () => void;
  /** The label the person's own list holds for a number they allowed (client protocol, rule 919), which a call's card to one names. */
  allowedLabel?: (number: string) => string | undefined;
  /** The contact the card's message goes to, from this device's own list (./contact.ts). */
  contact?: ContactFace;
};

/**
 * A message to a contact, which only asks when the work read something from outside (commands spec, rule 280): who it goes to and why it asks
 * head the card, and its words follow whole. The contact is named by this device's list, and by the signed action until that is read.
 */
function contactAsk(name: string, words: ApprovalWords, connection: string | undefined, contact: ContactFace | undefined) {
  if (words.kind !== "send" || words.contact === undefined) return undefined;
  const who = contact === undefined ? words.contact : contact.name;
  const photo = contact?.photo;
  return {
    title: who === undefined ? t`Send this to someone with no name yet?` : t`Send this to ${who}?`,
    surface: t`${name} read something from outside before writing this.`,
    person: {
      ...(who === undefined ? {} : { name: who }),
      account: contact?.account ?? contactOf(connection) ?? "",
      ...(photo === undefined ? {} : { photo }),
    },
    // kept to be sent when a phone next lets it, so the yes can't say it is done: the message's own card does
    done: { mark: "done", text: t`Approved. Its own card shows whether it was sent.` } satisfies ReceiptSpec,
  };
}

/** One real approval as the card shows it. */
export function liveAsk(input: LiveAskInput): Ask {
  const { name, view, receipt, held } = input;
  const read = view?.words ?? receipt?.words;
  const words = read === undefined || input.allowedLabel === undefined ? read : withAllowedLabel(read, input.allowedLabel);
  const outcome = liveOutcome(view, receipt, held);
  const seconds = held?.seconds ?? input.windowSeconds ?? 1;
  const past = input.past === true && view !== undefined;
  const until = view === undefined ? undefined : past ? waitedWords(name, whenWords(view.expires, input.now)) : untilWords(name, view.expires, input.now);

  if (view?.isChanged) {
    // your Sylo sent the card again with another action while it was open: none of it is shown, and nothing is signed (client protocol, rule 96)
    const title = t`${name}’s request changed while it waited`;
    const wont = t`This device only approves what it showed you. Ask again if you still want it.`;
    // a yes pressed before it changed never went: said first, so nobody is left believing it did
    const problem = input.dropped || input.notSigned ? t`Your yes wasn’t sent. ${wont}` : wont;
    // no yes of any kind, and no "waits for your answer until": the one answer left is the no, which only takes away
    return {
      id: input.cardId,
      title,
      glyph: "other",
      rows: [],
      problem,
      notNow: { keeps: nothingDone(), onDecline: input.onDecline },
      outcome,
      receipts: liveReceipts(name, nothingDone(), seconds, input.onUndo, input.onSendNow),
      label: askLabel({ title, rows: [], problem }),
    };
  }

  if (words === undefined) {
    // a card this device can't read is shown as such, and signed for by none (client protocol, rule 96)
    const title = t`${name} is asking for a yes this device can’t read`;
    const problem = t`Answer it on another of your devices.`;
    return {
      id: input.cardId,
      title,
      glyph: "other",
      rows: [],
      until,
      problem,
      // it can still be turned down from here, so it never sits with nothing to press until its time runs out
      ...(view === undefined ? {} : { notNow: { keeps: nothingDone(), onDecline: input.onDecline } }),
      outcome,
      receipts: liveReceipts(name, nothingDone(), seconds, input.onUndo, input.onSendNow),
      label: askLabel({ title, rows: [], until, problem }),
    };
  }

  const commit = commitWords(words);
  // an email is a draft the person may change: its card says so, where any other ask says what Sylo wants to do
  const toContact = contactAsk(name, words, view?.connection, input.contact);
  const isEmail = words.email !== undefined;
  const title = toContact?.title ?? (isEmail ? t`${name} drafted an email` : t`${name} wants to ${{ ask: words.ask }}`);
  const surface = toContact?.surface ?? words.account;
  // the title says who a message to a contact is for
  const shown = toContact === undefined ? words.rows : [];
  // a send with no text says so where the text would be: an empty box would read as something missing
  const detail = words.body === "" ? undefined : words.body;
  // a purchase that repeats one made in the last day says so, in the same words as the payment request (client protocol, rule 1001)
  const again = words.kind === "purchase" && view?.repeat !== undefined ? repeatWords(view.repeat, input.now) : undefined;
  const reason = again ?? (words.body === "" ? t`The message has no text.` : undefined);
  const answer = view?.answer;
  const problem =
    answer?.kind === "refused" || answer?.kind === "unconfirmed"
      ? typeset(approvalAnswerLine(answer) ?? "")
      : input.notSigned
        ? typeset(noticeLine({ kind: "approval_not_signed" }))
        : past
          ? t`Its time has passed, so it can’t be approved.`
          : input.dropped
            ? droppedWords(input.dropped)
            : undefined;
  const canEdit = isEmail && view !== undefined && view.canRevise && outcome === null && !past && input.onOpenEditor !== undefined;
  const draft: AskDraft | undefined =
    canEdit && words.email !== undefined && input.onOpenEditor !== undefined
      ? {
          from: words.account,
          ...words.email,
          onOpenEditor: input.onOpenEditor,
          ...(view.leftOff === undefined || view.leftOff.length === 0 || input.onAddLeftOff === undefined
            ? {}
            : { leftOff: { addresses: view.leftOff, onAdd: input.onAddLeftOff } }),
        }
      : undefined;
  return {
    id: input.cardId,
    title,
    glyph: isEmail ? "mail" : GLYPH[words.kind],
    surface,
    ...(toContact === undefined ? {} : { person: toContact.person, unfolded: true }),
    reason,
    // a row's `of` is how this device found the file, not something the card shows
    rows: shown.map(({ label, value, note }) => (note === undefined ? { label, value } : { label, value, note })),
    detail,
    ...(words.code === undefined ? {} : { wholeDetail: true }),
    until,
    problem,
    ...(draft === undefined ? {} : { draft }),
    answers:
      view === undefined
        ? undefined
        : {
            commit: commit.commit,
            hold: commit.hold,
            act: commit.act,
            commitHint: commit.commitHint,
            keeps: commit.keeps,
            yesOff: past,
            ...(view.reading === undefined ? {} : { reading: view.reading }),
            onApprove: input.onApprove,
            onDecline: input.onDecline,
            ...(view.always && input.onAlways !== undefined && !past
              ? { always: { hint: t`Opens this account's settings, where you can pre-approve what it sends`, onPress: input.onAlways } }
              : {}),
          },
    outcome,
    receipts: {
      ...liveReceipts(name, commit.keeps, seconds, input.onUndo, input.onSendNow, yesTo(words)),
      ...(toContact === undefined ? {} : { done: toContact.done }),
    },
    label: askLabel({ title, where: surface, reason, rows: shown, detail, until, problem }),
  };
}

/** A waiting card as the dock's rest knows it: its id and the chat's reading of it, or a word for a card that has none. */
export function drawnApproval(view: ApprovalView): DrawnCard {
  return { cardId: view.cardId, reading: view.reading ?? (view.isChanged ? "changed" : "unreadable") };
}

/** The waiting cards of a dock, as its rest knows them: a card that settled has no answers left to rest. */
export function drawnApprovals(here: readonly LiveCard[]): DrawnCard[] {
  return here.flatMap((card) => (card.view === undefined ? [] : [drawnApproval(card.view)]));
}

/**
 * A card's yes and its no, as the dock hands them to the card drawn from `view`: each reaches its answer only once that card has rested,
 * and only while the dock still shows it as it was drawn. So does the lone "Not now" of a card with no yes on it. A press that doesn't
 * reach its answer says `"ignored"`, so a hold that filled for nothing springs home to be held again (./HoldToConfirm.tsx).
 */
export function restedAnswers(
  rest: PressRest,
  view: ApprovalView | undefined,
  clock: () => number,
  answers: { readonly onApprove: () => void; readonly onDecline: () => void },
): { onApprove: () => undefined | "ignored"; onDecline: () => undefined | "ignored" } {
  const drawn = view === undefined ? undefined : drawnApproval(view);
  const rested = (answer: () => void) => (): undefined | "ignored" => {
    if (drawn === undefined || !rest.takes(drawn, clock())) {
      return "ignored";
    }
    answer();
    return undefined;
  };
  return { onApprove: rested(answers.onApprove), onDecline: rested(answers.onDecline) };
}

/** What the dock remembers between snapshots: where each card belongs, and the order they came in. */
export type DockMemo = { seen: Map<string, { thread: string | null; order: number; root: string }>; count: number };

export function newDockMemo(): DockMemo {
  return { seen: new Map(), count: 0 };
}

/** Cards waiting in a chat the person isn't looking at: the one to open first (the oldest's), and how many wait there and beyond. */
export type Elsewhere = { thread: string | null; count: number };

/**
 * The cards the dock shows in `thread` (null: the main chat), oldest first.
 *
 * A card belongs to the thread it names and shows there alone (`homeOf`, the one rule every reader of what waits where shares): another chat's is
 * marked in the list of chats and counted on the Chat tab, never drawn here. One that names a side chat the person can't open (it isn't in their
 * list) shows wherever they are: a card is never left where nobody can reach it. `receipts` are the ones still worth showing (the dock drops each
 * after a few seconds); one for a card this dock never saw open shows wherever the person is.
 */
export function dockCards(
  input: {
    approvals: readonly ApprovalView[];
    receipts: readonly ApprovalReceipt[];
    thread: string | null;
    canOpen: (thread: string) => boolean;
  },
  memo: DockMemo,
): { here: LiveCard[] } {
  const { approvals, receipts, thread, canOpen } = input;
  const isHere = (home: string | null) => homeOf(home, { shown: thread, canOpen }) === thread;
  const here: (LiveCard & { order: number })[] = [];
  const open = new Set<string>();
  for (const view of approvals) {
    open.add(view.cardId);
    const home = view.thread ?? null;
    let known = memo.seen.get(view.cardId);
    if (known === undefined || known.thread !== home) {
      // a revised card takes the place its first card had in the order, as it does on screen
      const root = view.root ?? view.cardId;
      const before = root === view.cardId ? undefined : memo.seen.get(root);
      known = { thread: home, order: known?.order ?? before?.order ?? ++memo.count, root };
      memo.seen.set(view.cardId, known);
    }
    if (isHere(home)) here.push({ cardId: view.cardId, root: known.root, view, order: known.order });
  }
  const settled = new Set<string>();
  for (const receipt of receipts) {
    settled.add(receipt.cardId);
    if (open.has(receipt.cardId)) continue;
    const known = memo.seen.get(receipt.cardId);
    if (known === undefined || isHere(known.thread)) {
      here.push({ cardId: receipt.cardId, root: known?.root ?? receipt.cardId, receipt, order: known?.order ?? Number.MAX_SAFE_INTEGER });
    }
  }
  for (const cardId of [...memo.seen.keys()]) {
    if (!open.has(cardId) && !settled.has(cardId)) memo.seen.delete(cardId);
  }
  here.sort((a, b) => a.order - b.order);
  return { here: here.map(({ order: _order, ...card }) => card) };
}

/** A chat's mark in the key below: the main chat's, or a side chat's by its id. */
const mark = (thread: string | null | undefined) => (thread == null ? "main" : `side:${thread}`);

/**
 * The chats with an ask waiting, as one string: the same while they are the same, however often the chat's snapshot is rebuilt. `asks` is the
 * one list of what waits where (core/chat/asks-by-chat.ts), approvals and questions alike.
 */
export function askThreadsKey(asks: readonly { readonly thread: string | null }[]): string {
  return [...new Set(asks.map((ask) => mark(ask.thread)))].sort().join("\n");
}

/** Whether `key` (from `askThreadsKey`) names `thread`; null asks about the main chat. */
export function asksIn(key: string, thread: string | null): boolean {
  return key !== "" && key.split("\n").includes(mark(thread));
}

/** The line that says a card waits in another chat. */
export function elsewhereWords(name: string, elsewhere: Elsewhere, title: string | undefined): string {
  const where = elsewhere.thread === null ? t`the main chat` : title ? `“${title}”` : t`another chat`;
  const others = elsewhere.count - 1;
  return others > 0 ? t`${name} needs your answer in ${where}, and ${others} more elsewhere` : t`${name} needs your answer in ${where}`;
}

/** What one card reads as right now, for telling a screen reader when it changes. */
export type Said = { outcome: string | null; problem?: string };

/**
 * What a screen reader is told as the dock changes from `before` to `now`: a card arriving ("… Needs your answer."), a reason an answer
 * didn't go through, and what became of a card. An answer on its way isn't told (what it becomes is, a moment later).
 */
export function dockSays(before: ReadonlyMap<string, Said>, now: ReadonlyMap<string, { ask: Ask }>): string[] {
  const lines: string[] = [];
  for (const [cardId, { ask }] of now) {
    const was = before.get(cardId);
    if (ask.outcome === null) {
      if (was === undefined) lines.push(t`${{ title: ask.title }}. Needs your answer.`);
      else if (ask.problem !== undefined && ask.problem !== was.problem) lines.push(ask.problem);
      else if (was.outcome === "held") lines.push(t`Your yes was taken back.`);
      continue;
    }
    if (was?.outcome === ask.outcome || ask.outcome === "approving" || ask.outcome === "declining") continue;
    const receipt = ask.receipts[ask.outcome];
    if (receipt !== undefined) lines.push(ask.outcome === "held" ? t`${{ text: receipt.text }} Undo takes it back.` : receipt.text);
  }
  return lines;
}
