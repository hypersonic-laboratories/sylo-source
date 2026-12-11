/**
 * A picture your Sylo is making, before it exists: the place a turn's picture step holds in the chat (client protocol, rule 58's `picture-step`), drawn by PictureCard
 * in its `making` state, and the picture that takes that place once a message carries it. Pure, so it is tested without the app.
 *
 *   makingPictures(steps)          // one PictureArtifact (`state: "making"`) for each picture step that is running or done, in the shape the step names
 *   makingPictures(steps, true)    // the running ones alone (a task's, whose finished picture hangs under its opener, not in this place)
 *   makesPicture(steps)            // some step of these is making a picture, or made one
 *   makingShare(elapsedMs, made)   // how far along it likely is, 0 to 100: an estimate from the time it has taken, never more than 95 until it is made
 *
 * The maker sends no progress (one request, one answer: apps/edge/src/model/picture-make.ts), so the percent is the time it has taken against the time a picture
 * usually takes (about 25 s), eased so it slows as it nears the end and never claims to be done before it is.
 */
import { type PictureStepShape, pictureStepShape } from "@sylo/protocol/client/frames";
// relative: the app's tests run this without the bundler's `@/` paths
import type { PictureArtifact } from "../../../../mock/cards/types";

/** The proportions a picture of each shape is drawn in (the maker's aspect ratios: 1:1, 16:9, 9:16). */
export const SHAPE_SIZES: Readonly<Record<PictureStepShape, { readonly width: number; readonly height: number }>> = {
  square: { width: 1, height: 1 },
  wide: { width: 16, height: 9 },
  tall: { width: 9, height: 16 },
};

/** The id of the place a picture step holds: never a library id (those are 22 characters of base64url), so no picture is ever taken for it. */
export const makingId = (stepId: string): string => `making:${stepId}`;
export const isMakingId = (id: string): boolean => id.startsWith("making:");

/** A step as a turn (core/chat/thread.ts `StepView`) or a run (rule 280, `RunStep`, whose kind may be absent and whose start is `at`) holds it. */
export type MakingStep = { readonly stepId: string; readonly state: string; readonly kind?: string | undefined; readonly label: string } & (
  | { readonly startedAt: number }
  | { readonly at: number }
);

const shapeOf = (step: MakingStep) => (step.kind === undefined ? undefined : pictureStepShape({ kind: step.kind, label: step.label }));

/** Some step of these is making a picture, or made one (a failed one made nothing). */
export const makesPicture = (steps: readonly MakingStep[]): boolean => steps.some((step) => step.state !== "failed" && shapeOf(step) !== undefined);

/** The time constant of the estimate, ms: 63% at 12 s, 88% at 25 s (a picture's usual time), held at 95 from about 36 s. */
const EASE_MS = 12_000;
const CEILING = 95;

export function makingShare(elapsedMs: number, made: boolean): number {
  if (made) return 100;
  const t = Math.max(0, elapsedMs);
  return Math.min(CEILING, Math.floor(100 * (1 - Math.exp(-t / EASE_MS))));
}

/**
 * The places the turn's picture steps hold, oldest first: one for each that is running, or done and waiting for the message that carries its picture. A step that
 * failed made nothing, so it holds no place. Each is the same object for the same step, so a row that holds it is the row it was.
 */
export function makingPictures(steps: readonly MakingStep[], runningOnly = false): { readonly artifact: PictureArtifact; readonly at: number }[] {
  const out: { artifact: PictureArtifact; at: number }[] = [];
  for (const step of steps) {
    const shape = step.state === "failed" || (runningOnly && step.state !== "running") ? undefined : shapeOf(step);
    if (shape === undefined) continue;
    const { width, height } = SHAPE_SIZES[shape];
    out.push({
      artifact: { id: makingId(step.stepId), kind: "picture", title: "", width, height, state: "making", ...(step.state === "done" ? { made: true } : null) },
      at: "startedAt" in step ? step.startedAt : step.at,
    });
  }
  return out;
}
