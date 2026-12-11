/**
 * What the autonomy control shows, worked out from a source's state (./source): where the thumb sits, whether the track takes a press,
 * and the one line under it. Plain functions, so every state and every sentence can be read here and checked without a screen. The
 * onboarding step, Settings → Autonomy and the dial above Approvals all draw from this.
 *
 *   const view = autonomyView(state, name);
 *   view.level · view.empty · view.disabled · view.note · view.busy
 *   autonomySays(said, name)    what a screen reader is told when a change lands, or one arrives from another device
 *
 * WHAT THESE WORDS MAY SAY (the autonomy pull request's list): the level is the same on every device; at Conservative your Sylo asks
 * before each change to what it keeps and before it starts work; a payment needs the person's yes at every level, and a send at all but
 * Transcendence, which acts first and tells the person after (a Vault fill or reveal still asks; a store build's sends still ask). They never say Transcendence asks before
 * a send, that a confirm is an approval, or that the level can never revert. One short line each.
 */
import { t } from "@lingui/core/macro";

import type { Autonomy } from "@/state/onboarding";

import { LEVEL } from "../onboarding/autonomy/copy";
import type { AutonomyHeld, AutonomySaid, AutonomyState, AutonomyStatus, AutonomyWhy } from "./source";

export type AutonomyView = {
  /** Where the thumb sits: the change on its way, else the level held. Undefined where there is none to show. */
  level: Autonomy | undefined;
  /** No thumb: no level to show. */
  empty: boolean;
  /** The track takes no press now. */
  disabled: boolean;
  /** A change is on its way. */
  busy: boolean;
  /** The one line under the level's meaning: why it can't be changed, what is on its way, or what became of the last change. */
  note: string | undefined;
  /** The note says something went wrong (drawn in the danger tone). */
  problem: boolean;
};

/** The level as a word, sentence-cased name and all. */
const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** Why there is no level to change, by status; undefined where there is nothing to say. */
export function statusLine(status: AutonomyStatus, name: string): string | undefined {
  const Name = capital(name);
  switch (status) {
    case "loading":
    case "ready":
      return undefined;
    case "offline":
      return t`Not connected. It shows once you are.`;
    case "locked":
      return t`${Name} is asleep. It shows once ${Name} wakes.`;
    case "older":
      return t`${Name} needs an update before you can change this.`;
    case "silent":
      return t`${Name} hasn’t sent it yet. Try again later.`;
    case "unavailable":
      return t`${Name} can’t read it, so it asks first for now. Choose one to set it again.`;
    case "browser":
      return t`Change this on your phone. A browser can show it, not change it.`;
  }
}

/** Said once under Transcendence chosen under the older wording: what it means now, and that choosing it again turns that on (not a permission prompt). */
export function actsFirstLine(name: string): string {
  const Name = capital(name);
  return t`Transcendence now means ${Name} acts first and tells you after. Only payments and Vault changes ask. Choose it again to turn that on; until then ${Name} asks first.`;
}

/** What became of a change that wasn't made, in one line. */
export function whyLine(why: AutonomyWhy, name: string): string {
  const Name = capital(name);
  switch (why) {
    case "offline":
      return t`Not connected, so nothing changed.`;
    case "busy":
      return t`Too many changes just now. Try again in a moment.`;
    case "changed":
      return t`It was changed on another device. This is how it is now.`;
    case "reread":
      return t`${Name} read it again. This is how it is now.`;
    case "unknown":
      return t`${Name} didn’t answer. Try again.`;
    case "device":
      return t`Change this on your phone. A browser can show it, not change it.`;
    case "refused":
      return t`${Name} didn’t take that. Try again.`;
  }
}

/** Why a change on its way hasn't landed yet, in one line: it is still kept, and still goes. */
export function heldLine(held: AutonomyHeld, name: string): string {
  const Name = capital(name);
  switch (held) {
    case "offline":
      return t`Not connected. It goes once you are.`;
    case "locked":
      return t`${Name} is asleep. It goes once ${Name} wakes.`;
    case "slow":
      return t`Still waiting for ${Name}…`;
  }
}

export function autonomyView(state: AutonomyState, name: string): AutonomyView {
  const doing = state.doing;
  const shown = state.shown;
  // a level your Sylo can't read asks first, as at Conservative: the thumb sits there, and the line says why
  const held = shown?.level ?? (state.status === "unavailable" ? "conservative" : undefined);
  const level = doing?.level ?? held;
  const changeable = state.status === "ready" || state.status === "unavailable";
  let note: string | undefined;
  let problem = false;
  if (doing !== undefined) {
    note = doing.held === undefined ? undefined : heldLine(doing.held, name);
  } else if (state.failed !== undefined) {
    note = whyLine(state.failed.why, name);
    problem = true;
  } else {
    note = statusLine(state.status, name) ?? (shown?.level === "transcendence" && shown.actsFirst === false ? actsFirstLine(name) : undefined);
    // a browser that can't change it is no fault: the line says where to
    problem = state.status !== "loading" && state.status !== "ready" && state.status !== "browser";
  }
  return { level, empty: level === undefined, disabled: !changeable || doing !== undefined, busy: doing !== undefined, note, problem };
}

/** What a screen reader is told once: a change from here that landed, or the level read otherwise, from another device. */
export function autonomySays(said: AutonomySaid, level: Autonomy | undefined): string | undefined {
  if (said.kind === "done") {
    const title = LEVEL[said.level].title;
    return t`${title} is set.`;
  }
  if (level === undefined) return undefined;
  const title = LEVEL[level].title;
  return t`Changed on another device: ${title}.`;
}
