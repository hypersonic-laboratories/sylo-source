/**
 * A run's steps in the order they happened. Pure, so it is tested without a screen.
 */
import type { RunStep } from "./types";

/** Steps in the order they happened, each once. */
export function stepsInOrder(steps: readonly RunStep[]): RunStep[] {
  return [...steps].sort((a, b) => a.at - b.at);
}
