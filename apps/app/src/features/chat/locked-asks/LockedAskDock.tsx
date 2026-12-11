/**
 * LockedAskDock: your Sylo's two requests about Locked, at the conversation's end beside the approvals (../asks/ChatAsks.tsx): "Let your Sylo look in Locked?" for one
 * request, and "Move into Locked?" naming the items. The words are the app's (./words.ts), never the model's.
 *
 * - Yes asks the platform's check through the Locked world's `LockDevice` (Face ID, Touch ID, the passcode, Windows Hello) in the call that signs: an opening sends `lock_open`
 *   with the keys it releases, a move sends the move with its `lock-put`. Not now sends `lock_open_declined`, or, for a move, nothing at all (nothing waits on it).
 * - A check that is cancelled or fails leaves the card open and says so; the server's refusal ends it with the server's words.
 * - A browser (or a device with no check) shows the card read-only, "Answer on your phone or computer": it holds no key to open Locked and signs nothing for it here.
 * - A card ends by itself when its time passes, or the items of a move have left the Drive (another device answered) (./shelf.ts).
 * - The answers rest for half a second after a card shows (../cards/rest). Screen readers hear a card arrive and what became of it.
 *
 * Dev: /chat?state=locked-* (../dev/locked-asks.ts).
 */
import { useEffect, useReducer, useRef, useState } from "react";

import Animated from "react-native-reanimated";
import { announce, distance, useReducedMotion } from "@/design";
import { lockedWorld } from "@/features/library/locked/locked-store";

import { swapExit } from "@/ui/swap";
import { ActionApprovalCard } from "../approval/ActionApprovalCard";
import { AskColumn } from "../asks/AskColumn";
import { newPressRest } from "../cards/rest";
import { settle } from "./settle";
import type { LockedAsk } from "./shelf";
import { lockedAskShelf, lockedAsksChanged, useLockedAsksVersion } from "./source";
import { lockedAsk } from "./words";

export type LockedAskDockProps = {
  name: string;
  onGrow?: () => void;
};

export function LockedAskDock({ name, onGrow }: LockedAskDockProps) {
  const version = useLockedAsksVersion();
  const reduced = useReducedMotion();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [rest] = useState(newPressRest);
  const shelf = lockedAskShelf();
  const now = Date.now();
  const cards = shelf.list(now);
  const world = lockedWorld();
  const canAnswer = world.platform() !== "web" && world.hasCheck();

  // a card's time passing, or a receipt leaving, redraws without the chat saying anything
  const nextAt = shelf.nextAt(now);
  useEffect(() => {
    if (nextAt === undefined) return;
    const timer = setTimeout(redraw, Math.max(0, nextAt - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [nextAt, version]);

  const waiting = cards.filter((card) => card.outcome === undefined).map((card) => ({ cardId: card.request, reading: canAnswer ? "answer" : "read" }));
  const reads = waiting.map((card) => `${card.cardId} ${card.reading}`).join("|");
  useEffect(() => {
    rest.drew(waiting, Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rest, reads]);

  const answer = (card: LockedAsk, yes: boolean) => () => {
    const at = Date.now();
    if (!shelf.answerable(card.request, at) || !rest.takes({ cardId: card.request, reading: "answer" }, at)) return;
    shelf.answering(card.request, yes);
    redraw();
    void settle(shelf, card, yes, world).finally(() => {
      lockedAsksChanged();
    });
  };

  const said = useSaid(cards, name);
  if (cards.length === 0) return null;
  const lit = cards.find((card) => card.outcome === undefined)?.request;
  return (
    <AskColumn onGrow={onGrow} onSize={() => rest.moved(Date.now())} spoken={said}>
      {cards.map((card) => (
        <Animated.View key={card.request} collapsable={false} exiting={swapExit(reduced ? 0 : distance.micro)}>
          <ActionApprovalCard
            ask={lockedAsk({ card, name, checkName: world.checkName(), canAnswer, onYes: answer(card, true), onNotNow: answer(card, false) })}
            fresh={card.fresh}
            light={card.request === lit ? "moving" : "still"}
            glass
            keep={`locked:${card.request}`}
            // the items' names and your words stay in Locked: its receipt keeps only what was asked
            keeps="head"
          />
        </Animated.View>
      ))}
    </AskColumn>
  );
}

/** What a screen reader hears: a card that arrived, and what became of each. */
function useSaid(cards: readonly LockedAsk[], name: string): string {
  const known = useRef(new Map<string, string>());
  const [said, setSaid] = useState("");
  const key = cards.map((card) => `${card.request}:${card.outcome ?? ""}`).join("|");
  useEffect(() => {
    const lines: string[] = [];
    const next = new Map<string, string>();
    for (const card of cards) {
      const ask = lockedAsk({ card, name, checkName: "", canAnswer: false, onYes: noop, onNotNow: noop });
      const state = card.outcome ?? "";
      next.set(card.request, state);
      const before = known.current.get(card.request);
      if (before === undefined && card.outcome === undefined) lines.push(`${ask.title}`);
      else if (card.outcome !== undefined && card.outcome !== before) lines.push(ask.receipts[card.outcome].text);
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
