/**
 * What the person's motion choice and the system's Reduce Motion make of each other: pure, no React, no React Native (node tests load it by relative path).
 *
 * The system flag says what the device asks for; the Look setting `motion` (Settings, Appearance) is the person's own word in this app and wins either way:
 * `reduce` holds everything calm on a device that asks for nothing, `full` keeps everything moving on one that asks for reduced motion, `system` follows the device.
 * design/useReducedMotion.ts is the one place that reads both, and every loop on every platform reads it from there.
 *
 * Two kinds of motion ask two different questions. SCENERY (the sky, the stars, the glow behind a page, the globe, a loading shimmer) is what a device's
 * Reduce Motion is for, so it follows `motionLevel` above. LIVING motion is the sign that Sylo is here and at work: its face and its ring, the typing
 * dots, the ring round a card that waits on you, a task's spinner. A device's Reduce Motion does not freeze that, as the system's own spinners and
 * typing indicators keep going under it (a Mac with Reduce Motion on, which most people never chose, showed a Sylo that looked dead); only the person's
 * own `reduce` does (`livingLevel`).
 */

/** The person's choice, as the Look store holds it. */
export type MotionChoice = "system" | "reduce" | "full";

export const MOTION_CHOICES: readonly MotionChoice[] = ["system", "reduce", "full"];

/** `full`: everything moves. `calm`: loops and videos hold still; only a soft fade of what the person needs to see (the typing indicator) is allowed. */
export type MotionLevel = "full" | "calm";

/** How the typing indicator draws: the travelling wave, a calm opacity pulse, or still beads (its screen is out of sight). */
export type TypingMotion = "wave" | "pulse" | "still";

/** A stored or typed value as a choice: anything unknown follows the system. */
export function motionChoiceOf(raw: unknown): MotionChoice {
  return raw === "reduce" || raw === "full" ? raw : "system";
}

/** The level the app moves at: the person's choice, else what the system asks. */
export function motionLevel(systemReduce: boolean, choice: MotionChoice): MotionLevel {
  if (choice === "full") return "full";
  if (choice === "reduce") return "calm";
  return systemReduce ? "calm" : "full";
}

/** The level of living motion (Sylo's face, the typing dots, the rings and spinners that say something is working): the device's Reduce Motion is not asked, only the person's own word. */
export function livingLevel(choice: MotionChoice): MotionLevel {
  return choice === "reduce" ? "calm" : "full";
}

/** The typing indicator's motion at `level` (a `livingLevel`); `onScreen` is false while the app is in the background or its screen is not the one in front. */
export function typingMotion(level: MotionLevel, onScreen: boolean): TypingMotion {
  if (!onScreen) return "still";
  return level === "full" ? "wave" : "pulse";
}
