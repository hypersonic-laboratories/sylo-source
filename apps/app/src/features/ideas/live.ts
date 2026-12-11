/**
 * A signed-in build's Ideas: the list your Sylo wrote for the person, as the session holds it (client protocol rules 493 to 503). The screen asks
 * for the list when it shows, which is also what lets your Sylo begin a round when one is due, and lets it go when nothing shows it. An idea taken
 * up or turned down leaves the screen at once and comes back with Undo or when your Sylo refuses the change (./live-store.ts keeps that for the
 * device, since the tab and an open idea both read it). Nothing here is a sample.
 */
import type { IdeasView } from "@sylo/protocol/client/ideas-held";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { newId } from "@/core/platform/random";
import { useFirstFocus, useScreenFocused } from "@/design";
import { useSession } from "@/session/session";
import { useConnectorsSource, useConnectorsState } from "../onboarding/connect/use-connectors";

import { dropKept, noteIdeas, standIn, useKeptIdeas } from "./cached";
import { useLocalIdeas } from "./live-store";
import { ideaOf, lookAgainIn, phaseOfView } from "./model";
import type { Idea, IdeasPhase, IdeasSource } from "./shape";
import { canOffer as canOfferStarter } from "./starter-needs";
import { useStarterState } from "./starter-state";
import { isStarterId, listWithStarters, type StarterNeeds } from "./starters";
import { STARTER_WORDS, WORDS } from "./words";

/** How long an Undo is offered before the line lets go of it. */
const UNDO_MS = 60_000;

type Chat = NonNullable<ReturnType<typeof useSession.getState>["chat"]>;
type Op = { kind: "state"; id: string } | { kind: "rate"; id: string };

/** The ops sent from this device and not yet answered. Module level: the answer may be heard by a screen other than the one that sent it. */
const ops = new Map<string, Op>();

// The list is asked for by the first screen that shows it and let go by the last: the tab and an open idea hold it together.
const holds = new WeakMap<Chat, number>();
function hold(chat: Chat): () => void {
  const n = holds.get(chat) ?? 0;
  holds.set(chat, n + 1);
  if (n === 0) chat.listIdeas();
  return () => {
    const left = (holds.get(chat) ?? 1) - 1;
    holds.set(chat, left);
    if (left === 0) chat.forgetIdeas();
  };
}

function send(chat: Chat, op: Op, run: (opId: string) => void) {
  const opId = newId();
  ops.set(opId, op);
  useLocalIdeas.getState().sent(op);
  run(opId);
}

export function useLiveIdeas(): IdeasSource {
  const chat = useSession((s) => s.chat);
  // started from what the session already holds: an idea opened from the tab must find the list there on its first render, or its sheet would close at once
  const [view, setView] = useState<IdeasView | undefined>(() => chat?.ideas);
  const local = useLocalIdeas();
  // The list kept from the last launch (./cached.ts) stands in for one not held yet, so the tab draws it at once and the list your Sylo tells replaces it.
  const kept = useKeptIdeas((s) => s.kept);
  const shown = useMemo(() => standIn(view, kept, Date.now()), [view, kept]);
  useEffect(() => {
    if (view !== undefined) noteIdeas(view);
  }, [view]);
  // a tab mounted ahead of its first visit (nav/TabScreens) holds no list until it is first seen: asking for one lets your Sylo begin a round
  const seen = useFirstFocus();

  useEffect(() => {
    if (chat === undefined) {
      setView(undefined);
      return;
    }
    if (!seen) return;
    const off = chat.onIdeas((event) => {
      if (event.kind === "idea_result") {
        const op = ops.get(event.opId);
        ops.delete(event.opId);
        if (op !== undefined) {
          // done: the list told just before already shows it. Not taken: the idea is back where it was.
          useLocalIdeas.getState().settle(op);
        }
      }
      setView(chat.ideas);
    });
    const release = hold(chat);
    setView(chat.ideas);
    return () => {
      off();
      release();
    };
  }, [chat, seen]);

  // "I'll look for ideas again in about 7 minutes" is a promise, and the time passes with the tab open: the list held is then an old one, and your Sylo
  // begins a round only when it is asked. So ask again when it said it would, while the tab shows; an ask that moves nothing waits longer for the next.
  const focused = useScreenFocused();
  const nextAt = view?.nextAt;
  const generating = view?.generating === true;
  const asks = useRef(0);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    asks.current = 0;
  }, [nextAt]);
  useEffect(() => {
    if (chat === undefined || !focused) return;
    const wait = lookAgainIn({ nextAt, generating }, Date.now(), asks.current);
    if (wait === undefined) return;
    const timer = setTimeout(() => {
      asks.current += 1;
      chat.listIdeas();
      setAsked((n) => n + 1);
    }, wait);
    return () => clearTimeout(timer);
  }, [chat, focused, nextAt, generating, asked]);

  const starterState = useStarterState();
  const connectors = useConnectorsState(useConnectorsSource());
  const { undo, forgetUndo } = local;
  useEffect(() => {
    if (undo === null) return;
    const t = setTimeout(() => forgetUndo(undo), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo, forgetUndo]);

  const ideas = useMemo<readonly Idea[]>(
    () =>
      (shown?.ideas ?? [])
        .filter((wire) => !local.hidden.includes(wire.id))
        .map(ideaOf)
        .map((idea) => {
          const asked = local.rated[idea.id];
          if (asked === undefined) return idea;
          const { rating: _, ...rest } = idea;
          return asked ? { ...rest, rating: "up" as const } : rest;
        }),
    [shown, local.hidden, local.rated],
  );

  // The starter ideas (./starters.ts) stand under the ones your Sylo wrote, for a list that is read and has few of the person's own. They are the app's:
  // what is done to one stays on this device (./starter-state.ts), and your Sylo is never asked about them.
  // a round going with nothing to show yet is `loading` for the list your Sylo wrote, but a new person's starters need no round: they are there at once
  const told: IdeasPhase = shown === undefined ? "loading" : phaseOfView(shown, ideas);
  const base: IdeasPhase = told === "loading" && shown?.status === "ready" ? "empty" : told;
  // a kept list stands in for one not told yet (./cached.ts), and the person may be offline: starters wait for the list itself to be told
  const read = view?.status === "ready" || view?.status === "unavailable";
  const canOffer = useCallback((needs: StarterNeeds) => canOfferStarter(needs, connectors), [connectors]);
  const listed = useMemo(() => listWithStarters(base, ideas, { ...starterState, read, canOffer }), [base, ideas, starterState, read, canOffer]);
  const withStarters = listed.ideas;

  return useMemo(() => {
    const { phase } = listed;
    const store = useLocalIdeas.getState;
    const starters = useStarterState.getState;
    return {
      phase,
      ideas: withStarters,
      readAt: phase === "offline" ? (shown?.readAt ?? null) : null,
      writing: shown?.generating === true,
      nextAt: shown?.nextAt ?? null,
      undo:
        undo === null
          ? null
          : {
              words: undo.words,
              run: () => {
                for (const id of undo.ids) {
                  if (isStarterId(id)) {
                    starters().bring(id);
                  } else if (chat !== undefined) {
                    store().unhide(id);
                    send(chat, { kind: "state", id }, (opId) => chat.setIdeaState(opId, id, "open"));
                  }
                }
                // Let's do it counts as a thumb up, and so does a thumb the line itself answered: Undo puts the thumb back as it was
                for (const id of undo.thumbs) {
                  if (isStarterId(id)) {
                    starters().like(id, false);
                  } else if (chat !== undefined) {
                    store().rate(id, false);
                    send(chat, { kind: "rate", id }, (opId) => chat.rateIdea(opId, id, "none"));
                  }
                }
                store().setUndo(null);
              },
              dismiss: () => store().setUndo(null),
            },
      like: (id, say = false) => {
        const liked = withStarters.find((idea) => idea.id === id)?.rating === "up";
        if (isStarterId(id)) {
          starters().like(id, !liked);
          store().setUndo(!liked && say ? { words: STARTER_WORDS.liked, ids: [], thumbs: [id] } : null);
          return;
        }
        if (chat === undefined) return;
        // a second tap before your Sylo answered the first changes nothing: two would cross, and the first answer would show the first's thumb a moment
        if (!store().thumb(id, !liked)) return;
        send(chat, { kind: "rate", id }, (opId) => chat.rateIdea(opId, id, liked ? "none" : "up"));
        // A line left from an earlier act ("I'll suggest fewer like this") is not the answer to this thumb: it goes, and a thumb from the hold menu says its own.
        store().setUndo(!liked && say ? { words: WORDS.liked, ids: [], thumbs: [id] } : null);
      },
      dismiss: (id) => {
        if (isStarterId(id)) {
          starters().leave(id);
          store().setUndo({ words: STARTER_WORDS.dismissed, ids: [id], thumbs: [] });
          return;
        }
        if (chat === undefined) return;
        store().hide(id);
        dropKept(id);
        send(chat, { kind: "state", id }, (opId) => chat.setIdeaState(opId, id, "dismissed"));
        store().setUndo({ words: WORDS.dismissed, ids: [id], thumbs: [] });
      },
      take: (id) => {
        if (isStarterId(id)) {
          starters().leave(id);
          store().setUndo({ words: WORDS.took, ids: [id], thumbs: [] });
          return;
        }
        if (chat === undefined) return;
        store().hide(id);
        dropKept(id);
        send(chat, { kind: "state", id }, (opId) => chat.setIdeaState(opId, id, "chatted"));
        store().setUndo({ words: WORDS.took, ids: [id], thumbs: [] });
      },
      retry: () => chat?.listIdeas(),
    };
  }, [chat, shown, listed, withStarters, undo]);
}
