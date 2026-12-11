/**
 * The window of a move back to the cloud, on the computer that leaves (./MovingToCloud.tsx), built as the move in's window is
 * (features/onboarding/where/ThisComputer.tsx `Moving`): its title, what it asks of the person, each step with where it stands, a line under them
 * where the move waits on something it can't do by itself, its buttons, and when it goes by itself. Pure, so each state is tested (to-cloud.test.ts):
 *
 *   toCloudPage(move, "this Mac")      { title, lede: "This takes a minute. Leave this window open.", steps: [...], footer: "none" }
 *   toCloudExit({ move, declined })    { to: "pod" | "app", afterMs } | undefined
 */

import { backStepWords, backStuckLine, leaveRefusedLine } from "../../../core/home/copy.ts";
import { MOVING, TO_CLOUD } from "../../onboarding/where/words.ts";
import { BACK_STEPS, type MoveBack, moveBackDetail, pastHead } from "./move-back.ts";

/** The window's address, opened in Settings' place by the press on Pod's move back (as Pod's move in opens its own). */
export const TO_CLOUD_HREF = "/moving-to-cloud";

/** How long the last tick stands once the cloud has it all, before the window goes back to the app. */
export const DONE_BREATH_MS = 1_500;

/** The move as the press leaves it, the computer's own sheet asking: what the window shows before anything else is read. */
export const PRESSED: MoveBack = { now: "keys", done: [], whole: false };

/** A step's mark, as the move in's step list draws it (features/onboarding/where/parts.tsx `StepState`). */
export type ToCloudStepState = "done" | "now" | "next";

export interface ToCloudPage {
  readonly title: string;
  readonly lede?: string;
  readonly steps: readonly { readonly line: string; readonly state: ToCloudStepState; readonly sub?: string }[];
  /** Under the steps: what holds the move where it can't go on by itself, and that nothing is lost. */
  readonly note?: string;
  /**
   * Its buttons: Try again and Stay after a stop before the hand-over, when nothing moved; Close once the computer is no longer needed; none
   * while the computer still has its part to do, or once the cloud has it all.
   */
  readonly footer: "retry" | "close" | "none";
}

/** The window for `move`, naming the computer as its own window does (`computer`: "this Mac", "this PC"). */
export function toCloudPage(move: MoveBack, computer: string): ToCloudPage {
  const words = backStepWords(computer);
  const failed = move.failed !== undefined;
  // A step under way spins; one that waits on what it can't do itself (an earlier copy taken, a record it can't read) doesn't, nor one that stopped.
  const spins = !failed && !move.whole && (move.stuck === undefined || move.stuck === "aside");
  const detail = failed ? undefined : moveBackDetail(move);
  const steps = BACK_STEPS.map((step) => {
    const done = move.done.includes(step);
    const now = step === move.now && !done;
    const state: ToCloudStepState = done ? "done" : now && spins ? "now" : "next";
    return { line: words[step][done ? 1 : 0], state, ...(now && detail !== undefined ? { sub: detail } : {}) };
  });
  if (failed) {
    return { title: leaveRefusedLine(move.failed) ?? TO_CLOUD.title, steps, footer: "retry" };
  }
  const note = move.stuck === undefined ? {} : { note: backStuckLine(move.stuck, computer) };
  if (move.whole) {
    return { title: TO_CLOUD.title, steps, footer: "none" };
  }
  if (!pastHead(move)) {
    return { title: TO_CLOUD.title, lede: MOVING.lede, steps, footer: "none" };
  }
  // Past the hand-over the cloud goes on by itself; where something holds it, the line under the steps says so in place of the lede.
  return { title: TO_CLOUD.title, ...(move.stuck === undefined ? { lede: TO_CLOUD.canClose } : note), steps, footer: "close" };
}

/** Where the window goes when it goes by itself, and how long after: back to Pod, where the press was, or back to the app, which the move goes on under. */
export interface ToCloudExit {
  readonly to: "pod" | "app";
  readonly afterMs: number;
}

/**
 * Whether the window goes by itself: back to Pod at once at the person's own no on the computer's sheet (nothing moved, and nothing says so), back to
 * the app a breath after the last tick once the cloud has it all, as the move in's window settles, and at once where there is no move to show (an
 * address opened with none under way). `loaded`: this computer's status was read.
 */
export function toCloudExit(input: {
  readonly move: MoveBack | undefined;
  readonly declined: boolean;
  readonly busy: boolean;
  readonly loaded: boolean;
}): ToCloudExit | undefined {
  if (input.declined) {
    return { to: "pod", afterMs: 0 };
  }
  if (input.move === undefined) {
    return input.loaded && !input.busy ? { to: "app", afterMs: 0 } : undefined;
  }
  return input.move.whole ? { to: "app", afterMs: DONE_BREATH_MS } : undefined;
}
