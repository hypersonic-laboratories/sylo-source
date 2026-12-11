/**
 * The Ideas this device keeps for its next launch (core/cache): the list your Sylo last told, as the tab draws it. A launch draws it at once,
 * before the connection opens, in place of the bones; your Sylo's list then replaces it the way any new list does, so nothing is redrawn that
 * did not change. One slot, `ideas`: the first `KEEP_IDEAS` ideas, about 1 KB each, so about 30 KB sealed. Nothing of a sample build is ever kept:
 * only a list your Sylo has told (./live.ts `noteIdeas`) is.
 *
 * What is kept is the list as told, not what this device did to it since (an idea taken up and waiting for the answer): that is ./live-store.ts's,
 * is not kept, and hides the idea from the kept list too. An idea past its time (`expiresAt`) is not drawn from the kept list.
 */

import { type IdeaWire, ideaWireSchema } from "@sylo/protocol/client/ideas";
import type { IdeasView } from "@sylo/protocol/client/ideas-held";
import { create } from "zustand";

import { keepInCache } from "../../core/cache/cache";
import { onSessionEnd } from "./live-store";

export const IDEAS_SLOT = "ideas";
export const IDEAS_VERSION = 1;
/** The most ideas kept: a round writes a handful, so this is every one of a list. */
export const KEEP_IDEAS = 30;

/** What is kept: the list as your Sylo last told it, and when this device first held that list, in ms. */
export interface IdeasSlot {
  readonly v: typeof IDEAS_VERSION;
  readonly savedAt: number;
  readonly ideas: readonly IdeaWire[];
}

/** Whether a value read back is a kept list of this version: its ideas must each be an idea the protocol's schema takes. */
export function isIdeasSlot(value: unknown): value is IdeasSlot {
  if (typeof value !== "object" || value === null || Reflect.get(value, "v") !== IDEAS_VERSION) return false;
  const savedAt: unknown = Reflect.get(value, "savedAt");
  const ideas: unknown = Reflect.get(value, "ideas");
  return (
    typeof savedAt === "number" &&
    Number.isFinite(savedAt) &&
    Array.isArray(ideas) &&
    ideas.length <= KEEP_IDEAS &&
    ideas.every((idea) => ideaWireSchema.safeParse(idea).success)
  );
}

type KeptIdeas = {
  /** What the cache holds, or will: null before anything is known. */
  kept: IdeasSlot | null;
  /** Your Sylo has told a list in this run: what the cache holds is no longer to be put back. */
  live: boolean;
};

export const useKeptIdeas = create<KeptIdeas>()(() => ({ kept: null, live: false }));

/** The list kept goes from memory (the session ended): the next person to sign in never sees it. */
export function forgetKeptIdeas(): void {
  useKeptIdeas.setState({ kept: null, live: false });
}

/** An idea turned down or taken up leaves the kept list at once, so a launch before your Sylo has answered never draws it again. */
export function dropKept(id: string): void {
  const { kept } = useKeptIdeas.getState();
  if (kept === null || !kept.ideas.some((idea) => idea.id === id)) return;
  useKeptIdeas.setState({ kept: { ...kept, ideas: kept.ideas.filter((idea) => idea.id !== id) } });
}

const sameIdeas = (a: readonly IdeaWire[], b: readonly IdeaWire[]): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The Ideas tab holds `view`. A list your Sylo says is current is kept (and one that is current and empty clears what was kept: the person took up
 * or turned down all of it); a list still on its way, an offline one and a sample are never written over what was kept.
 */
export function noteIdeas(view: Pick<IdeasView, "status" | "ideas">, now: number = Date.now()): void {
  if (view.status !== "ready") return;
  const ideas = view.ideas.slice(0, KEEP_IDEAS);
  const { kept } = useKeptIdeas.getState();
  if (kept !== null && sameIdeas(kept.ideas, ideas)) {
    if (!useKeptIdeas.getState().live) useKeptIdeas.setState({ live: true });
    return;
  }
  useKeptIdeas.setState({ kept: { v: IDEAS_VERSION, savedAt: now, ideas }, live: true });
}

/**
 * What the tab draws: the list held, or, while that has nothing to draw yet (not asked for, on its way, or the connection down), the list kept.
 * A list that is current, or has ideas, or whose Sylo has none to give, is the list held. An offline or refused one stands in as it is, with the
 * kept ideas under it and the time they were told. Ideas past their time are left out.
 */
export function standIn(view: IdeasView | undefined, kept: IdeasSlot | null, now: number): IdeasView | undefined {
  if (kept === null) return view;
  if (view !== undefined && (view.ideas.length > 0 || view.status === "ready" || view.status === "unavailable")) return view;
  const ideas = kept.ideas.filter((idea) => idea.expiresAt > now);
  if (ideas.length === 0) return view;
  const down = view?.status === "offline" || view?.status === "busy";
  return {
    status: down ? view.status : "ready",
    ideas,
    generating: view?.generating ?? false,
    nextAt: view?.nextAt,
    readAt: view?.readAt ?? kept.savedAt,
    ops: view?.ops ?? new Set(),
  };
}

onSessionEnd(forgetKeptIdeas);

keepInCache<KeptIdeas, IdeasSlot | null>(useKeptIdeas, IDEAS_SLOT, {
  pick: (s) => s.kept,
  isValue: (value): value is IdeasSlot | null => isIdeasSlot(value),
  hasLive: (s) => s.live || s.kept !== null,
  worth: (kept) => kept !== null,
  restore: (kept) => useKeptIdeas.setState({ kept }),
});
