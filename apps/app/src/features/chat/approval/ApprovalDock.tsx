/**
 * ApprovalDock: your Sylo's real approvals, on the designed card, docked above the composer in the thread they belong to.
 *
 *   <Transcript composer={<><ApprovalDock name={name} /><Composer … /></>} />
 *
 *   ╭ card ────────────────────────────────╮   each waiting card of this thread, oldest first: the designed card (ActionApprovalCard)
 *   ╰──────────────────────────────────────╯
 *   ╭ composer ────────────────────────────╮
 *
 * - Why docked, not a row in the transcript: a card names its thread and (for a background run) its run, never the message that asked, so
 *   there is no honest turn to hang it on; your Sylo's turn goes on after asking, and so can you, so a row in the transcript would scroll
 *   away while it waits. Here it's at the end of the conversation, stays put above the composer however far you scroll, and comes back
 *   when the app reopens or the thread is opened, for as long as it's open.
 * - A card belongs to the chat it was asked in and shows there alone (core/chat/asks-by-chat.ts, the one rule the dock, the header, the badge and
 *   the dots share): another chat's is marked in the list of chats and counted on the Chat tab, never drawn here. One naming a side chat that
 *   isn't in your list shows here, so a card is never left where it can't be reached.
 * - A yes is only ever a press on the card's own button (a tap, or a hold for what can't be taken back). It waits out the Undo window
 *   (./held.ts) before this device signs and sends it, and the receipt says so. "Not now" declines at once. Nothing here answers a card for
 *   you: no swipe, no default, no remembered answer.
 * - A card's answers rest for half a second after what it says first shows or changes, and after the cards move (../cards/rest.ts): a
 *   press already on its way to another card, or to what this card said a moment ago, answers nothing. The press plays; nothing is held,
 *   signed or declined. A card that has been on screen longer than that answers at once.
 * - Answered, a card becomes its receipt in place and leaves a few seconds later; your Sylo says in the conversation what came of it. Receipts
 *   that were already there when the dock appeared are history (Your Sylo → Approvals keeps the latest), and aren't shown again.
 * - Screen readers hear a card arrive, why an answer didn't go through, and what became of it (iOS and Android by announcement; the web by
 *   a live region).
 */
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";
import Animated from "react-native-reanimated";

import { useApprovalCards } from "@/core/chat/approval-cards";
import type { ApprovalReceipt, ApprovalView } from "@/core/chat/store";
import { announce, distance, useReducedMotion } from "@/design";
import { useCalls } from "@/features/calls/store";
import { openPreapproval, useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { shownSettings } from "@/features/settings/phone-settings";
import { useCurrentSideChat } from "@/features/sidechats/store";
import { swapExit } from "@/ui/swap";
import { AskColumn } from "../asks/AskColumn";
import { undoWindowMs } from "../cards/props";
import { newPressRest } from "../cards/rest";
import { ActionApprovalCard } from "./ActionApprovalCard";
import { contactFor, newContactMemo } from "./contact";
import { openDraftEditor } from "./draftEditor";
import {
  type ApprovalPort,
  chatPort,
  declineNow,
  heldFor,
  holdYes,
  keepOnlyAsPressed,
  keepOnlyOpen,
  sendHeldNow,
  sendHeldOnLeaving,
  undoYes,
  useHeld,
} from "./held";
import { dockCards, dockSays, drawnApprovals, type LiveCard, liveAsk, newDockMemo, restedAnswers, type Said, sameViews } from "./live";
import { useApprovalsChat, useOpenThreads } from "./source";
import { useSendContacts } from "./use-contacts";

/** How long a receipt stays where its card was. */
const RECEIPT_MS = 6000;
// Why here, once, and not in the dock: a yes can be held while the dock is off screen (./held.ts keeps its timer), and on a phone a timer
// may not run again once the app is in the background. So a yes held when the app leaves goes then, as its receipt's "Send now" would send
// it. The web keeps its timers while a tab is hidden, and switching tabs shouldn't cost anyone their Undo.
if (Platform.OS !== "web") {
  AppState.addEventListener("change", (state) => {
    if (state === "background") sendHeldOnLeaving();
  });
}

export type ApprovalDockProps = {
  name: string;
  /** The dock grew (a card arrived, or opened to show all of itself): the chat keeps the conversation's end in view above it. */
  onGrow?: () => void;
};

export function ApprovalDock({ name, onGrow }: ApprovalDockProps) {
  const chat = useApprovalsChat();
  const cards = useApprovalCards(chat);
  const receipts = cards.receipts;
  // the chat lists its cards afresh with every change to the conversation: the dock keeps the list it has until a card in it changes
  const [approvals, setApprovals] = useState(cards.approvals);
  if (!sameViews(approvals, cards.approvals)) setApprovals(cards.approvals);
  const port = chat ? chatPort(chat) : null;
  // a yes held in a chat that's gone (signed out) never goes
  useEffect(() => heldFor(port), [port]);
  // nor one for a card that's no longer open, or that no longer reads as it did when the yes was pressed
  useEffect(() => {
    keepOnlyOpen(new Set(approvals.map((approval) => approval.cardId)));
    if (port) keepOnlyAsPressed(port);
  }, [approvals, port]);

  const thread = useCurrentSideChat()?.id ?? null;
  const shown = useFreshReceipts(receipts);
  const [memo] = useState(newDockMemo);
  // which chats can be opened is the chat's own fact, the same as the dots, the badge and "Needs you" read
  const open = useOpenThreads(chat);
  const { here } = dockCards({ approvals, receipts: shown, thread, canOpen: (id) => open.has(id) }, memo);
  if (!port || here.length === 0) return null;
  return <Cards key={thread ?? "main"} name={name} port={port} here={here} onGrow={onGrow} />;
}

/**
 * The receipts worth showing: each for RECEIPT_MS after it lands or changes (approved, then how it ended). The ones already there when
 * the dock mounts are history. Read in the render that brings them, so a card and its receipt are never both missing for a frame.
 */
function useFreshReceipts(receipts: readonly ApprovalReceipt[]): readonly ApprovalReceipt[] {
  const [history] = useState(() => new Set(receipts));
  const [gone, setGone] = useState<ReadonlySet<ApprovalReceipt>>(() => new Set());
  const timers = useRef(new Map<ApprovalReceipt, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = new Set(receipts);
    for (const receipt of receipts) {
      if (history.has(receipt) || timers.current.has(receipt)) continue;
      timers.current.set(
        receipt,
        setTimeout(() => setGone((was) => new Set(was).add(receipt)), RECEIPT_MS),
      );
    }
    // a receipt the chat has replaced or let go needs neither its timer nor its mark
    for (const [receipt, timer] of timers.current) {
      if (live.has(receipt)) continue;
      clearTimeout(timer);
      timers.current.delete(receipt);
    }
    setGone((was) => ([...was].every((receipt) => live.has(receipt)) ? was : new Set([...was].filter((receipt) => live.has(receipt)))));
  }, [receipts, history]);
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  return receipts.filter((receipt) => !history.has(receipt) && !gone.has(receipt));
}

/** The cards whose time has passed on this device's clock: read when they change, then again as each one's time comes. */
function usePast(views: readonly (ApprovalView | undefined)[]): ReadonlySet<string> {
  const key = views.map((view) => (view ? `${view.cardId}:${view.expires}` : "")).join("|");
  const [past, setPast] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const open = views.filter((view): view is ApprovalView => view !== undefined);
    const read = () => {
      const now = Date.now();
      const next = new Set(open.filter((view) => view.expires <= now).map((view) => view.cardId));
      setPast((was) => (was.size === next.size && [...next].every((id) => was.has(id)) ? was : next));
      return now;
    };
    const now = read();
    const upcoming = open.map((view) => view.expires - now).filter((left) => left > 0);
    if (upcoming.length === 0) return;
    const timer = setTimeout(read, Math.min(...upcoming) + 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, past]);
  return past;
}

/** Read out politely, after whatever is being read; the web hears the dock's live region instead. */
function say(message: string) {
  if (Platform.OS === "android") AccessibilityInfo.announceForAccessibility(message);
  else announce(message, { shownIn: "live-region" });
}

function Cards({ name, port, here, onGrow }: { name: string; port: ApprovalPort; here: readonly LiveCard[]; onGrow: (() => void) | undefined }) {
  const reduced = useReducedMotion();
  const held = useHeld((s) => s.held);
  const notSigned = useHeld((s) => s.notSigned);
  const dropped = useHeld((s) => s.dropped);
  const past = usePast(here.map((card) => card.view));
  // what was already here when this thread came on screen simply sits; what arrives after Appears
  const [initial] = useState(() => new Set(here.map((card) => card.root ?? card.cardId)));
  // why an initializer: the one clock read a render may make. It only tells an ask that ends today (the time) from one that ends later (the day too)
  const [now] = useState(() => Date.now());
  // the rest a card's answers take: after what it says first shows or changes, and after the cards move. A press inside it answers nothing
  const [rest] = useState(newPressRest);
  const waiting = drawnApprovals(here);
  const reads = waiting.map((card) => `${card.cardId} ${card.reading}`).join("|");
  useEffect(() => {
    rest.drew(waiting, Date.now());
    // by what the waiting cards read as (`reads`), not by the list, which is made again on every draw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, reads]);

  // Always approve opens the settings of the connector the card's account is of, which this device's read of the accounts says
  const connectors = useConnectorsState(useConnectorsSource());
  const providerOf = (connection: string | undefined) => connectors.accounts.find((account) => account.id === connection)?.provider;
  // a call to a number the person allowed is named by the label their own list holds for it (client protocol, rule 919)
  const allowed = useCalls((s) => shownSettings(s.settings).allowed);
  const allowedLabel = (number: string) => allowed?.find((each) => each.number === number)?.label;
  // a message to a contact is headed by who it goes to, from the person's own list
  const contacts = useSendContacts(here.some((card) => card.view?.words?.kind === "send"));
  const [contactMemo] = useState(newContactMemo);
  const asks = here.map((card) => ({
    card,
    ask: liveAsk({
      ...card,
      name,
      contact: contactFor(contactMemo, card, contacts),
      held: held[card.cardId],
      notSigned: notSigned[card.cardId] === true,
      dropped: dropped[card.cardId],
      past: past.has(card.cardId),
      now,
      // for the card as it is drawn here, once it has rested: a press that lands on one that changed underneath it, or that only just
      // came to say what it says, is no answer
      ...restedAnswers(rest, card.view, Date.now, {
        onApprove: () => holdYes(port, card.cardId, undoWindowMs(), card.view),
        onDecline: () => declineNow(port, card.cardId),
      }),
      // an email's changes are made on the full editor, which saves them as a revision (client protocol, rule 748)
      onOpenEditor: () => openDraftEditor(card.cardId),
      // one tap puts an address the card left off on its Cc line: a revision, as the editor's save is, and the card that takes its place says the rest
      onAddLeftOff: (address) => {
        const email = card.view?.words?.email;
        if (email === undefined || port.revise === undefined) return;
        void port.revise(card.cardId, { ...email, cc: [...email.cc, address] });
      },
      onUndo: () => undoYes(card.cardId),
      onSendNow: () => sendHeldNow(port, card.cardId),
      windowSeconds: Math.round(undoWindowMs() / 1000),
      allowedLabel,
      ...alwaysFor(providerOf(card.view?.connection)),
    }),
  }));
  const moving = asks.find(({ ask }) => ask.outcome === null && ask.answers !== undefined)?.card.cardId;

  // told as it changes: a card arriving, why an answer didn't go through, and what became of it
  const said = useRef<ReadonlyMap<string, Said>>(new Map());
  const [spoken, setSpoken] = useState("");
  const reading = asks.map(({ card, ask }) => `${card.cardId}:${ask.outcome ?? ""}:${ask.problem ?? ""}`).join("|");
  useEffect(() => {
    const current = new Map(asks.map(({ card, ask }) => [card.cardId, { ask }]));
    const lines = dockSays(said.current, current);
    said.current = new Map(asks.map(({ card, ask }) => [card.cardId, { outcome: ask.outcome, problem: ask.problem }]));
    if (lines.length === 0) return;
    for (const line of lines) say(line);
    setSpoken(lines.join(" "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading]);

  return (
    <AskColumn
      onGrow={onGrow}
      onSize={() => {
        rest.moved(Date.now());
      }}
      spoken={spoken}
    >
      {asks.map(({ card, ask }) => (
        <Animated.View
          // a card the person revised keeps its place: its first card's key, so the card that took its place neither re-enters nor flickers
          key={card.root ?? card.cardId}
          collapsable={false}
          exiting={swapExit(reduced ? 0 : distance.micro)}
        >
          <ActionApprovalCard
            ask={ask}
            fresh={!initial.has(card.root ?? card.cardId)}
            light={card.cardId === moving ? "moving" : "still"}
            glass
            keep={`approval:${card.root ?? card.cardId}`}
          />
        </Animated.View>
      ))}
    </AskColumn>
  );
}

/** Always approve's way to the account's pre-approval, where the card's connector is one this device knows. */
function alwaysFor(provider: string | undefined): { onAlways?: () => void } {
  return provider === undefined ? {} : { onAlways: () => openPreapproval(provider) };
}
