/**
 * What the accessory is when no turn, approval, news or undo is in play (pure, so a test can hold it). A pod that is sealed or offline is
 * something the person must know about, so it shows; otherwise the accessory is idle and nothing is drawn: it used to read "Ask Sylo…",
 * a second way into Chat's composer that said nothing the composer doesn't.
 */
import { t } from "@lingui/core/macro";

import type { Mood } from "@/presence";

import type { AppId } from "../tabs";

import type { AccessoryView } from "./store";

export function restingView(name: string, mood: Mood): AccessoryView {
  const base = { undo: null, trailing: null, mood } as const;
  if (mood === "sealed")
    // a tap unlocks right here (the device's check, then the quick unseal: presence/pod.ts)
    return {
      ...base,
      kind: "presence",
      variant: "sealed",
      line: t`${name} is sealed · Unlock`,
      short: t`Sealed`,
      a11yLabel: t`${name} is sealed`,
      a11yHint: t`Unlocks your pod`,
    };
  if (mood === "offline")
    return { ...base, kind: "presence", variant: "offline", line: t`Offline`, short: t`Offline`, a11yLabel: t`${name} is offline`, a11yHint: t`Opens Chat` };
  return { ...base, kind: "idle", variant: "default", line: "", short: "", a11yLabel: "", a11yHint: "" };
}

/** Whether the accessory draws anything: not while idle. Every host (iOS bottom accessory, Android pill, web pill and status) hides on this. */
export function accessoryShown(view: AccessoryView): boolean {
  return view.kind !== "idle";
}

/** What a fading capsule keeps: the last view that showed, and the name it spoke with. */
export type Held = { readonly view: AccessoryView; readonly name: string };

/**
 * What to keep after this render: a view that shows replaces it; an idle one leaves it, unless your Sylo was renamed since, when the words
 * it holds (and speaks to a screen reader) would name the old one: then the idle view, which says nothing, stands.
 */
export function heldView(held: Held, view: AccessoryView, name: string): Held {
  if (accessoryShown(view) || held.name !== name) return { view, name };
  return held;
}

/**
 * The rule for what floats over a tab's list. Tasks is where everything that is going is already drawn (its Now rows, the badge on its icon) and
 * Chat, where a reply lands, is one tap away on the bar beside it with its own dot, so on Tasks the capsule shows only what asks for you or can be
 * taken back (Undo, Needs you, Sealed, Offline), never "Writing…" or "Done: a new reply in Chat" over the rows. News also lets go by itself after
 * `NEWS_MS` on every tab: a reply you were not looking at is told once, not left pinned until you open Chat.
 */
const TASKS_QUIET: ReadonlySet<AppId> = new Set<AppId>(["things"]);

/** Whether the capsule leaves Working and News to the tab in front. */
export function quietOn(tab: AppId | null | undefined): boolean {
  return tab != null && TASKS_QUIET.has(tab);
}

/** How long News stays up before it lets go (the Chat tab keeps its dot). */
export const NEWS_MS = 8000;
/** The same with a screen reader on, which needs longer to reach the capsule (as Undo's). */
export const NEWS_MS_VO = 30_000;
