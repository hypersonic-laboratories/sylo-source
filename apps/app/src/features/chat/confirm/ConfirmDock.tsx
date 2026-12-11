/**
 * ConfirmDock: the confirm cards your Sylo opens at Conservative (client protocol, rules 228 to 231), at the conversation's end beside the
 * approvals and the routines (../asks/ChatAsks.tsx). At Conservative your Sylo asks before each change to what it keeps and before it starts work;
 * the card says what it wants to do, every flag it would do it with, and how long it waits (3 minutes at most), and takes Allow or Not now.
 *
 *   ╭──────────────────────────────────────╮   one quiet card (./ConfirmCard), its words from ./words
 *   │ (clay) Maple wants to save a fact    │
 *   │        Topic  Health                 │
 *   │ Dentist on Friday at 3, the one on … │
 *   │  ◷ Maple waits until 9:44. Unanswered, nothing is done.  │
 *   │ [ Allow ]  Not now                   │
 *   ╰──────────────────────────────────────╯   two or more waiting: one card that lists them (./ConfirmList)
 *   ( Message Maple…                    ↑ )
 *
 * - Why at the end: a confirm card names no message (its turn waits inside a command), so it waits where "now" is, whole and in the
 *   conversation; the jump-to-latest circle brings you back to it from further up. A card belongs to the chat it was asked in and shows there alone (core/chat/asks-by-chat.ts): another chat's is
 *   marked in the list of chats and counted on the Chat tab. One a background task asked says so.
 * - A sticker's celebration waits while a card is on the dock (./hold), and the hold goes with the dock.
 * - One answer per card: a press on a card already answered, or ended, sends nothing.
 * - Allow is a plain yes for this one action: nothing is signed, no key is asked (rule 229), and it is never an approval of a send or a
 *   payment (rule 231). A reaction answers nothing here. Not now is quieter than Allow.
 * - Answered, the card becomes its receipt in place: on its way, then how it ended. A card that ended while on screen stays a few seconds
 *   as its receipt (allowed, not done, out of time, withdrawn); an Allow that came after it had ended says it came too late (rule 229).
 * - A card that came again changed while open offers Not now alone, and says why (rule 228).
 * - The answers rest for half a second after a card shows or the cards move (../cards/rest): a finger on its way lands on nothing.
 * - Screen readers hear a card arrive and what became of it.
 *
 * Dev: /chat?state=confirm-* (../dev/confirms.ts).
 */

import { useEffect, useReducer, useRef, useState } from "react";
import { Platform, StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { homeOf } from "@/core/chat/asks-by-chat";
import { announce, distance, useReducedMotion } from "@/design";
import { useReach } from "@/features/chat/approval/source";
import { useCurrentSideChat, useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { swapExit } from "@/ui/swap";

import { AskColumn } from "../asks/AskColumn";
import { newPressRest } from "../cards/rest";
import { confirmArt, confirmArtName } from "./art";
import { ConfirmCard } from "./ConfirmCard";
import { ConfirmList } from "./ConfirmList";
import { useConfirmHold } from "./hold";
import { confirmShelf, type ShelfCard } from "./shelf";
import { type ConfirmChat, useConfirmChat } from "./source";
import { confirmAsk, confirmOutcome, confirmWhere } from "./words";

export type ConfirmDockProps = {
  name: string;
  /** The dock grew (a card arrived): the chat keeps the conversation's end in view above it. */
  onGrow?: () => void;
};

export function ConfirmDock({ name, onGrow }: ConfirmDockProps) {
  const chat = useConfirmChat();
  if (chat === undefined) return null;
  return <Cards key={chatKey(chat)} chat={chat} name={name} onGrow={onGrow} />;
}

/** A dock per chat: another session's cards never show under this one's. */
const keys = new WeakMap<ConfirmChat, string>();
let chats = 0;
function chatKey(chat: ConfirmChat): string {
  let key = keys.get(chat);
  if (key === undefined) {
    chats += 1;
    key = `chat-${chats}`;
    keys.set(chat, key);
  }
  return key;
}

/** The card's reading, for the press rest: a card that came to be changed reads otherwise, and its answers rest again. */
const readingOf = (entry: ShelfCard) => (entry.changed ? "changed" : "open");

function Cards({ chat, name, onGrow }: { chat: ConfirmChat; name: string; onGrow: (() => void) | undefined }) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  // the chat's own shelf, kept past this screen: mounted again, every answer and receipt is where it was (./shelf)
  const [shelf] = useState(() => confirmShelf(chat, chat.confirmCards, chat.changedConfirmCards));
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  // what your Sylo says of its cards, as it says it; and the chat's own changes (a connection starting over) checked against the shelf
  useEffect(() => {
    const unhear = chat.onAutonomy((event) => {
      if (event.kind !== "confirm_card") return;
      shelf.heard(event.card, Date.now(), chat.changedConfirmCards.has(event.card.cardId));
      shelf.sync(chat.confirmCards, chat.changedConfirmCards);
      redraw();
    });
    const unwatch = chat.subscribe(() => {
      if (shelf.sync(chat.confirmCards, chat.changedConfirmCards)) redraw();
    });
    return () => {
      unhear();
      unwatch();
    };
  }, [chat, shelf]);

  const now = Date.now();
  // a confirm card belongs to the chat it was asked in and shows there alone (core/chat/asks-by-chat.ts), its receipt too
  const reach = useReach();
  const entries = shelf.list(now).filter((entry) => homeOf(entry.card.thread, reach) === reach.shown);
  // a receipt leaves when its time is up; a card's time passing on this device's clock turns Allow off
  const leaving = shelf.nextLeaving();
  const expiring = entries.filter((e) => e.card.state === "open" && e.card.expires > now).map((e) => e.card.expires);
  const nextAt = Math.min(leaving ?? Number.POSITIVE_INFINITY, ...expiring);
  useEffect(() => {
    if (!Number.isFinite(nextAt)) return;
    const timer = setTimeout(redraw, Math.max(0, nextAt - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [nextAt]);

  // the rest a card's answers take
  const [rest] = useState(newPressRest);
  const waiting = entries.filter((e) => e.card.state === "open" && e.answered === undefined).map((e) => ({ cardId: e.card.cardId, reading: readingOf(e) }));
  const reads = waiting.map((card) => `${card.cardId} ${card.reading}`).join("|");
  useEffect(() => {
    rest.drew(waiting, Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, reads]);

  const answer = (entry: ShelfCard, yes: boolean) => () => {
    // one answer per card: a second press (a double tap, before this draw is replaced) finds it answered and sends nothing
    if (!shelf.answerable(entry.card.cardId)) return;
    if (!rest.takes({ cardId: entry.card.cardId, reading: readingOf(entry) }, Date.now())) return;
    // a yes is never sent under a card that changed (the session refuses it too); a no always may be
    if (yes && entry.changed) return;
    if (!chat.confirm(entry.card.cardId, yes)) return;
    shelf.answered(entry.card.cardId, yes);
    redraw();
  };

  const said = useSaid(entries, name);
  // a sticker's celebration never covers a card: not while it waits, is answered, or shows how it ended (./hold)
  useConfirmHold(entries);
  // which chat each card is from, where it isn't the one on screen: every open card shows on every chat
  const here = useCurrentSideChat()?.id ?? null;
  const threads = useSideChats((s) => s.threads);
  const titleOf = (id: string) => threads.find((t) => t.id === id)?.title;
  if (entries.length === 0) return null;
  const lit = entries.find((e) => e.card.state === "open" && e.answered === undefined)?.card.cardId;
  const askOf = (entry: ShelfCard) =>
    confirmAsk({
      card: entry.card,
      changed: entry.changed,
      ...(entry.answered === undefined ? {} : { answered: entry.answered }),
      past: entry.card.state === "open" && entry.card.expires <= now,
      name,
      now,
      onAllow: answer(entry, true),
      onNotNow: answer(entry, false),
      where: confirmWhere(entry.card, here, titleOf),
    });
  // two or more waiting share one card (./ConfirmList); an answered or ended one is its own receipt under it
  const waitingNow = entries.filter((e) => e.card.state === "open" && e.answered === undefined);
  const listed = waitingNow.length >= 2 ? waitingNow : [];
  const alone = entries.filter((e) => !listed.includes(e));

  return (
    <AskColumn onGrow={onGrow} onSize={() => rest.moved(Date.now())}>
      {listed.length > 0 ? (
        <Animated.View key="list" collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
          <ConfirmList
            items={listed.map((entry) => ({ key: entry.card.cardId, ask: askOf(entry), art: confirmArt(entry.card), expires: entry.card.expires }))}
            fresh={listed.some((entry) => entry.fresh)}
            light="moving"
          />
        </Animated.View>
      ) : null}
      {alone.map((entry) => (
        <Animated.View key={entry.card.cardId} collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
          <ConfirmCard
            ask={askOf(entry)}
            art={confirmArt(entry.card)}
            fresh={entry.fresh}
            light={entry.card.cardId === lit ? "moving" : "still"}
            keep={`confirm:${entry.card.cardId}`}
            artName={confirmArtName(entry.card)}
          />
        </Animated.View>
      ))}
      {/* Android and the web read this as it changes; iOS is told (useSaid) */}
      {Platform.OS === "ios" ? null : (
        <Text accessibilityLiveRegion="polite" aria-live="polite" style={styles.said}>
          {said}
        </Text>
      )}
    </AskColumn>
  );
}

/** What a screen reader hears: a card that arrived while the dock was up, and what became of each. */
function useSaid(entries: readonly ShelfCard[], name: string): string {
  const known = useRef(new Map<string, string | null>());
  const [said, setSaid] = useState("");
  const key = entries.map((e) => `${e.card.cardId}:${e.card.state}:${e.answered ?? ""}`).join("|");
  useEffect(() => {
    const lines: string[] = [];
    const next = new Map<string, string | null>();
    for (const entry of entries) {
      const outcome = confirmOutcome(entry.card, entry.answered);
      next.set(entry.card.cardId, outcome);
      const before = known.current.get(entry.card.cardId);
      const ask = confirmAsk({ card: entry.card, changed: entry.changed, past: false, name, now: Date.now(), onAllow: noop, onNotNow: noop });
      if (before === undefined && entry.fresh && outcome === null) lines.push(`${ask.title}.`);
      else if (outcome !== null && outcome !== before) lines.push(ask.receipts[outcome].text);
    }
    known.current = next;
    if (lines.length === 0) return;
    const line = lines.join(" ");
    setSaid(line);
    announce(line, { shownIn: "live-region" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, name]);
  return said;
}

const noop = () => undefined;

const styles = StyleSheet.create({
  said: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
