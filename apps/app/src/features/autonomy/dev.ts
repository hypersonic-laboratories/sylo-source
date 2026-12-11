/**
 * Dev states for the autonomy level (`?state=<name>` on onboarding's step, Settings → Autonomy and Your Sylo): the real holder
 * (./live) linked to a pretend chat (./pretend), so the screens go through their real path without signing in. A signed-in session
 * always wins over it (./use-autonomy).
 *
 *   never        a level never set (Proactive, as your Sylo does until anyone chooses)
 *   conservative · proactive · transcendence     a level set
 *   held         a level set on another device (onboarding's step moves on by itself)
 *   loading      the level not come yet, then it comes
 *   silent       the level never comes: words after a while
 *   offline      not connected: nothing to change
 *   older        an older Sylo, with no level
 *   unavailable  your Sylo can't read its level: it sits on Conservative, and choosing one sets it again
 *   slow         changes are answered late (20 s and more: "Still waiting")
 *   busy · refused · changed · stale · no-answer     each change is turned down that way (a level never set, so onboarding's step shows)
 *   asleep       your Sylo has no keys: a change waits for it to wake
 */
import { useLayoutEffect } from "react";

import { LiveAutonomy } from "./live";
import type { PretendBehaviour } from "./pretend";
import { PretendAutonomyChat, type PretendAutonomyOptions } from "./pretend";
import type { AutonomySource } from "./source";
import { useStandInAutonomy } from "./use-autonomy";

export const AUTONOMY_DEV_STATES = [
  "never",
  "conservative",
  "proactive",
  "transcendence",
  "held",
  "loading",
  "silent",
  "offline",
  "older",
  "unavailable",
  "slow",
  "busy",
  "refused",
  "changed",
  "stale",
  "no-answer",
  "asleep",
] as const;
export type AutonomyDevState = (typeof AUTONOMY_DEV_STATES)[number];

export function isAutonomyDevState(state: string | undefined): state is AutonomyDevState {
  return (AUTONOMY_DEV_STATES as readonly string[]).includes(state ?? "");
}

const SET = Date.UTC(2026, 9, 1, 9, 0);

function setup(state: AutonomyDevState): { options: PretendAutonomyOptions; behaviour?: PretendBehaviour; answerIn?: number | undefined } {
  switch (state) {
    case "never":
      return { options: { level: "proactive" } };
    case "conservative":
    case "proactive":
    case "transcendence":
      return { options: { level: state, at: SET } };
    case "held":
      return { options: { level: "conservative", at: SET } };
    case "loading":
    case "silent":
      return { options: { state: "waiting" } };
    case "offline":
      return { options: { state: "offline" } };
    case "older":
      return { options: { state: "unsupported" } };
    case "unavailable":
      return { options: { state: "unavailable", version: 3 } };
    case "slow":
      return { options: { level: "proactive" }, answerIn: 24_000 };
    case "busy":
    case "refused":
    case "changed":
    case "stale":
      return { options: { level: "proactive" }, behaviour: state };
    case "no-answer":
      return { options: { level: "proactive" }, behaviour: "never" };
    case "asleep":
      return { options: { level: "proactive" }, behaviour: "no_keys" };
  }
}

/** Puts up the stand-in for `state`, or takes it down with undefined. Returns the pretend chat, for a dev state's script. */
export function standInAutonomy(state: AutonomyDevState | undefined): PretendAutonomyChat | undefined {
  if (state === undefined) {
    useStandInAutonomy.setState({ source: undefined });
    return undefined;
  }
  const { options, behaviour, answerIn } = setup(state);
  const chat = new PretendAutonomyChat(options);
  chat.answerIn = answerIn ?? 900;
  if (behaviour) chat.behaviour = behaviour;
  let ops = 0;
  const live = new LiveAutonomy({ newId: () => `dev-op-${++ops}` });
  live.link(chat);
  // the level comes a moment after the page opens
  if (state === "loading") setTimeout(() => chat.arrive({ level: "proactive" }), 1500);
  useStandInAutonomy.setState({ source: live as AutonomySource });
  return chat;
}

/** Dev: puts up the stand-in for `state` while the screen that asks is open (Settings → Autonomy, the dial above Approvals). */
export function useAutonomyStandIn(state: string | undefined) {
  useLayoutEffect(() => {
    if (!__DEV__ || !isAutonomyDevState(state)) return;
    standInAutonomy(state);
    return () => void standInAutonomy(undefined);
  }, [state]);
}
