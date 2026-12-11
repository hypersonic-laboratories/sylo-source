/**
 * RoutineDock: the routine cards that wait on you, at the conversation's end with the other asks (../chat/asks/ChatAsks.tsx). A routine card belongs to
 * the chat it was asked in (client protocol, rule 111) and shows there alone, like every ask (core/chat/asks-by-chat.ts); it names no message, and it can
 * wait up to a day, so it waits where "now" is, whole: every row of what it signs shows, nothing scrolls inside it.
 *
 *   ┌ transcript ────────────────────────────┐
 *   │ …the newest reply                      │
 *   │ ╭ iPhone below ¥80,000 ──────────────╮ │  oldest first, each whole
 *   │ │ …          [ Not now ] [ Set it up ] │ │
 *   │ ╰────────────────────────────────────╯ │
 *   │ ( Message Sylo…                     ↑ ) │
 *   └────────────────────────────────────────┘
 *
 *   <RoutineDock name={name} />
 *
 * - A card that arrives while you watch Appears and is announced; one already waiting when Chat opens sits still.
 * - Answered, expired or withdrawn, it becomes its receipt in place (CardShell), which is announced, stays a few seconds (30 with a
 *   screen reader), then stays in the conversation as its kept copy (../chat/asks/kept.ts). Signed, the receipt offers View: Tasks' Routines.
 * - A press on a waiting request in Tasks' Routines asks for its card (./show-card.ts): the chat keeps its end, where the card is, in view once.
 * - Nothing here answers a card: the buttons on the card do. Scrolling or touching it answers nothing.
 * - When the cards move (one arrives, becomes its receipt or leaves), Sign and Not now rest for half a second: a finger already on its
 *   way lands on nothing, never on a button that slid under it (model's REST_MS). A card's own answers rest the same way after what it
 *   says first shows or changes, whether or not anything moved: a routine asked again under its id is never signed by a press that was on
 *   its way to the one before. The press plays as any press does; it answers nothing.
 * - Sign carries the reading of the card as it is drawn here, and the routines core signs that card or nothing: a card your Sylo sends
 *   again changed while it waits says so (it is announced), keeps none of the routine's words, and takes "Not now" alone.
 * - The cards come from ./source.ts (the routines core for a signed-in person); this file never asks which build it is in.
 */
import { type Href, router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { ownedHere } from "@/core/chat/asks-by-chat";
import { announce, distance, duration, ms, useReducedMotion } from "@/design";
import { isScreenReaderOn } from "@/design/useReducedMotion";
import { useReach } from "@/features/chat/approval/source";
import { AskColumn } from "@/features/chat/asks/AskColumn";
import { newPressRest } from "@/features/chat/cards/rest";
import { CARD_MAX } from "@/features/chat/cards/size";
import { RELEASE } from "@/release";
import { Text } from "@/ui";
import { swapExit } from "@/ui/swap";
import type { RoutineCardsSource } from "./live";
import {
  cardFace,
  type DockEntry,
  dockEntries,
  dockSays,
  drawnRoutine,
  drawnRoutines,
  nextLeaving,
  restedAnswer,
  type Said,
  saidOf,
  shownEntries,
} from "./model";
import { RoutineCard } from "./RoutineCard";
import { useWantedCard } from "./show-card";
import { useRoutineCardsSource } from "./source";

/** How long what became of a card stays (a screen reader gets longer to reach View). */
const RECEIPT_MS = 6000;
const RECEIPT_SR_MS = 30_000;

export type RoutineDockProps = {
  name: string;
  /** The dock grew (a card arrived): a chat that keeps its end in view above the dock follows it. */
  onGrow?: () => void;
};

export function RoutineDock({ name, onGrow }: RoutineDockProps) {
  const source = useRoutineCardsSource();
  const reach = useReach();
  // a card belongs to the chat it was asked in and shows there alone (core/chat/asks-by-chat.ts): its receipt too
  const cards = useMemo(() => ownedHere(source.cards, reach), [source.cards, reach]);
  const receipts = useMemo(() => ownedHere(source.receipts, reach), [source.receipts, reach]);
  const here = useMemo(() => ({ ...source, cards, receipts }), [source, cards, receipts]);
  // A browser companion can see a pending request under Routines, but cannot act on it. Do not pin it over Chat.
  return source.canAnswer ? <RoutineCardsDock source={here} name={name} onGrow={onGrow} /> : null;
}

export function RoutineCardsDock({ source, name, onGrow }: RoutineDockProps & { source: RoutineCardsSource }) {
  const { cards, receipts, canAnswer, sign, decline } = source;
  const reduced = useReducedMotion();
  const leave = ms(duration.quick);
  const [life] = useState(() => (isScreenReaderOn() ? RECEIPT_SR_MS : RECEIPT_MS));
  const [entries, setEntries] = useState<readonly DockEntry[]>(() => dockEntries(null, cards, receipts, Date.now()));
  // the real clock, read when a receipt's time is up
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    // nothing waiting and nothing shown: the chat's other changes cost the dock nothing
    setEntries((before) => (before.length === 0 && cards.length === 0 ? before : dockEntries(before, cards, receipts, Date.now())));
  }, [cards, receipts]);
  useEffect(() => {
    const at = nextLeaving(entries, life);
    if (at === undefined) return;
    // twice: the receipt starts to leave when its time is up, and is gone once it has left
    const now = Date.now();
    const next = now < at ? at : at + leave;
    const timer = setTimeout(
      () => {
        setClock(Date.now());
        setEntries((before) => shownEntries(before, Date.now(), life + leave));
      },
      Math.max(0, next - now) + 20,
    );
    return () => clearTimeout(timer);
  }, [entries, life, leave, clock]);

  // the rest Sign and Not now take: after the cards move, and after what a card says first shows or changes. A press inside it answers
  // nothing (the button under the finger may not be the one it aimed at, or may say what nobody has had time to read)
  const [rest] = useState(newPressRest);
  const waiting = drawnRoutines(entries);
  const reads = waiting.map((card) => `${card.cardId} ${card.reading}`).join("|");
  useEffect(() => {
    rest.drew(waiting, Date.now());
    // by what the waiting cards read as (`reads`), not by the list, which is made again on every draw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, reads]);
  const said = useSaid(entries, name, canAnswer);
  useWanted(entries, onGrow);
  if (entries.length === 0) return null;
  // Tasks' Routines is where a signed routine is: View only where this build has it
  const view = RELEASE.yourSylo.routines ? () => router.push("/things" as Href) : undefined;

  const oldest = entries.find((entry) => entry.outcome === null);

  return (
    <AskColumn onGrow={onGrow} onSize={() => rest.moved(Date.now())}>
      {entries.map((entry) => {
        // a receipt whose time is up goes, and its kept copy takes its place in the conversation in the same frame (CardShell's `keep`)
        if (entry.settledAt !== undefined && clock - entry.settledAt >= life) return null;
        // the card as it is drawn here: its answers count only for this reading of it, once it has rested
        const drawn = drawnRoutine(entry.card);
        return (
          <Animated.View key={entry.card.cardId} style={styles.slot} collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
            <RoutineCard
              face={cardFace(entry.card, name, canAnswer, entry.outcome)}
              fresh={entry.isFresh}
              lit={entry === oldest}
              onSign={restedAnswer(rest, drawn, Date.now, sign)}
              onDecline={restedAnswer(rest, drawn, Date.now, decline)}
              onView={view}
              glass
              keep={`routine:${entry.card.cardId}`}
            />
          </Animated.View>
        );
      })}
      {/* Android and the web read this as it changes. iOS is told instead (useSaid), and gets no unseen element to land on. */}
      {Platform.OS === "ios" ? null : (
        <Text accessibilityLiveRegion="polite" aria-live="polite" style={styles.said}>
          {said}
        </Text>
      )}
    </AskColumn>
  );
}

/**
 * A press on a waiting request in Tasks' Routines asked for its card (./show-card.ts): it is at the conversation's end, where Chat opens, so the
 * chat keeps its end in view once, when the card is here.
 */
function useWanted(entries: readonly DockEntry[], onGrow: (() => void) | undefined) {
  const wanted = useWantedCard((s) => s.cardId);
  const shown = useWantedCard((s) => s.shown);
  const here = wanted !== null && entries.some((entry) => entry.card.cardId === wanted);
  useEffect(() => {
    if (!here || wanted === null) return;
    shown(wanted);
    onGrow?.();
  }, [here, wanted, shown, onGrow]);
}

/**
 * What a screen reader hears (model's `dockSays`): a card that arrived while the dock was up, what became of one, and a waiting card that
 * changed. iOS is told at once (it reads no live region); the words also sit in the dock's live region for Android and the web.
 */
function useSaid(entries: readonly DockEntry[], name: string, canAnswer: boolean): string {
  const known = useRef<ReadonlyMap<string, Said>>(new Map());
  const [said, setSaid] = useState("");
  useEffect(() => {
    const lines = dockSays(known.current, entries, name, canAnswer);
    known.current = saidOf(entries);
    if (lines.length === 0) return;
    const line = lines.join(" ");
    setSaid(line);
    announce(line, { shownIn: "live-region" });
  }, [entries, name, canAnswer]);
  return said;
}

const styles = StyleSheet.create({
  // a card is as wide as the column up to its own largest, and sits in the middle of it where the column is wider (a desktop window)
  slot: { width: "100%", maxWidth: CARD_MAX, alignSelf: "center" },
  said: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
