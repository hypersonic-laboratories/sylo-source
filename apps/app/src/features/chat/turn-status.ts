/**
 * What the turn itself says it is doing, for the header's line (./doing.ts weighs it against the chat's tasks). Pure: the chat screen's
 * `useStatus` keeps the two beats of state (the "Done" beat, the last words of work) and asks this for the words.
 *
 *   const { status, lastWork } = turnStatus({ offline, needsYou, active, working, step, turnEnded, lastWork });
 *
 * `working` is the TURN working: the presence is at work and the work is the turn's own (`activity.turn`). Work the presence shows for a
 * background task or a command is not the turn writing; it used to read as "Writing…" under the last words of the reply for as long as a
 * task ran, and the task's own line never showed.
 */
import { t } from "@lingui/core/macro";
import { DONE, NEEDS_YOU, OFFLINE, READY } from "./name-pill";
import type { AssistantItem } from "./store";

/** The words for work with no step to name yet. */
export const WORKING_ON_IT = (): string => t`Working on it…`;

export type TurnFacts = {
  readonly offline: boolean;
  readonly needsYou: boolean;
  /** The reply row that is live (streaming, in waiting, or the one that just landed in its beat), if any. */
  readonly active: AssistantItem | undefined;
  /** The presence is at work and it is the turn's own work. */
  readonly working: boolean;
  /** The presence is at work with no turn behind it (a command still running): the line says so, though no reply row is waiting. */
  readonly elsewhere?: boolean;
  /** The step the turn is on, from the presence. */
  readonly step?: string;
  /** A turn finished a moment ago: the "Done" beat. */
  readonly turnEnded: boolean;
  /** The last words of work, held for the beat the presence keeps working after the turn. */
  readonly lastWork: string;
};

/** Whether the presence is at work and the work is the turn's own (its steps, its words), not a background task's or a command's. */
export function turnWorks(mood: string, activity: { readonly turn?: true } | null): boolean {
  return mood === "working" && activity?.turn === true;
}

/** The turn's status, and the last words of work to keep for the next call. The presence's order: offline, what waits on you, then work. */
export function turnStatus(a: TurnFacts): { readonly status: string; readonly lastWork: string } {
  if (a.offline) return { status: OFFLINE(), lastWork: a.lastWork };
  if (a.needsYou) return { status: NEEDS_YOU(), lastWork: a.lastWork };
  const words = statusWords(a.active, a.working, a.step);
  if (words !== null) return { status: words, lastWork: words };
  if (a.working) return { status: a.lastWork, lastWork: a.lastWork };
  if (a.elsewhere) return { status: WORKING_ON_IT(), lastWork: WORKING_ON_IT() };
  return { status: a.turnEnded ? DONE() : READY(), lastWork: WORKING_ON_IT() };
}

/** The words for a turn that is running, or null when none is. */
export function statusWords(active: AssistantItem | undefined, working: boolean, step?: string): string | null {
  // between two of your Sylo's messages the one that just landed stays active, and the turn is still writing
  if (active?.phase === "done" && working) return t`Writing…`;
  // a turn that has ended (done, stopped, failed) is never "working", whatever still points at it
  if (active && active.phase !== "done" && active.phase !== "stopped" && active.phase !== "failed") {
    if (active.trigger === "first-run") return t`Writing…`;
    // a live turn's steps are not in the thread (features/chat/thread-map.ts): the one it is on comes from the presence (`step`)
    if (active.phase === "waiting") return step ? `${step}…` : active.afterSylo && working ? t`Writing…` : WORKING_ON_IT();
    const running = [...active.steps].reverse().find((s) => s.state === "running");
    if (active.phase === "writing") return t`Writing…`;
    if (running) return `${running.label}…`;
    return WORKING_ON_IT();
  }
  return null;
}
