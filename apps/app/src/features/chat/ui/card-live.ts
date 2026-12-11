/**
 * Which cards in the thread are worth drawing live. A card that moves (the brief's sky) or holds a native view (the map) costs the phone every frame it is
 * mounted, and the thread keeps every message mounted that the list has not recycled, so a card draws live only while its message is on screen, and a sky
 * moves only for the newest brief on screen; an older one is one still frame.
 *
 * The list publishes the ids of the messages it shows (`publishVisibleMessages`, from its viewability callback), top to bottom. Where nothing publishes (a card
 * drawn outside the thread: a preview, the lab) `visible` is null and every card is live.
 */
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

type Live = {
  /** The ids of the messages on screen, top to bottom; null when no list tracks them. */
  visible: readonly string[] | null;
  /** The block keys of the mounted briefs. */
  briefs: readonly string[];
};

export const useCardLive = create<Live>(() => ({ visible: null, briefs: [] }));

/** The list says which messages it shows now (null when it goes away). A same set in the same order changes nothing. */
export function publishVisibleMessages(ids: readonly string[] | null): void {
  const was = useCardLive.getState().visible;
  if (was === ids || (was !== null && ids !== null && was.length === ids.length && was.every((id, i) => id === ids[i]))) return;
  useCardLive.setState({ visible: ids });
}

/** Where a block's message sits in what is on screen (a block key is its message's id, a colon and the block's place), or -1. */
export function rowOf(visible: readonly string[], blockKey: string): number {
  return visible.findIndex((id) => blockKey.startsWith(`${id}:`));
}

export function onScreen(visible: readonly string[] | null, blockKey: string): boolean {
  return visible === null || rowOf(visible, blockKey) >= 0;
}

/** The newest brief on screen is the one lowest in the thread. */
export function isNewestBrief(state: Live, blockKey: string): boolean {
  if (state.visible === null) return true;
  const mine = rowOf(state.visible, blockKey);
  if (mine < 0) return false;
  return !state.briefs.some((other) => other !== blockKey && rowOf(state.visible as readonly string[], other) > mine);
}

/** The card's message is on screen. */
export function useOnScreen(blockKey: string): boolean {
  return useCardLive((s) => onScreen(s.visible, blockKey));
}

/**
 * The brief is the newest on screen: only its sky moves. It registers while mounted, so the briefs of the thread know each other.
 * Two briefs of one message (the same row) both count as newest: the sky is drawn per card, and a row holds few.
 */
export function useNewestBrief(blockKey: string): boolean {
  useEffect(() => {
    useCardLive.setState((s) => ({ briefs: s.briefs.includes(blockKey) ? s.briefs : [...s.briefs, blockKey] }));
    return () => useCardLive.setState((s) => ({ briefs: s.briefs.filter((each) => each !== blockKey) }));
  }, [blockKey]);
  return useCardLive((s) => isNewestBrief(s, blockKey));
}

/** True while `on`, and for `ms` after it goes false: a card flicked off screen and back keeps its native view instead of building it again. */
export function useLingering(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(timer.current);
    if (on) setHeld(true);
    else timer.current = setTimeout(() => setHeld(false), ms);
    return () => clearTimeout(timer.current);
  }, [on, ms]);
  return on || held;
}
