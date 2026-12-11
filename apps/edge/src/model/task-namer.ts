// The name of a task the person's own turn starts (lab's `namesTasks`, `RunsHost.nameTask`): one short call to the background model, before the task exists, over
// what `taskNamerText` quotes (`@sylo/loop/task-naming`, where its instruction and the reading of its answer live beside the checks). A failure, a spent cap or no
// model at all leaves the start to its own name or the fallback.
import { type NamingAsk, nameOfAnswer, TASK_NAMER_INSTRUCTION, taskNamerText, type WrittenName } from "@sylo/loop/task-naming";
import { type ModelEnv, readQuickConfig } from "./config.ts";
import { quickAnswer } from "./press-judge.ts";
import type { SpendGuard } from "./spend.ts";
import type { ModelCallReport } from "./stream-fn.ts";

/** The writer: undefined when it could not answer. */
export type TaskNamer = (ask: NamingAsk, signal: AbortSignal) => Promise<WrittenName | undefined>;

/** How long the model layer has for the answer: under the runs' own deadline, so a slow answer is cut there and not after. */
const NAMER_MS = 7_500;

/**
 * The namer, or undefined where the background model isn't configured. Each call is booked to the person's tasks (`guard`). `allowed`
 * is false for a person on their own model, whose words go to no provider of Sylo's: their tasks keep the start's own name or the fallback.
 */
export function taskNamerFromEnv(
  env: ModelEnv,
  onCall: ((report: ModelCallReport) => void) | undefined,
  guard: () => SpendGuard | undefined,
  allowed: () => boolean,
  now: () => number = Date.now,
): TaskNamer | undefined {
  try {
    readQuickConfig(env, false);
  } catch {
    return undefined;
  }
  return async (ask, signal) => {
    if (!allowed()) {
      return undefined;
    }
    // It thinks (low): with thinking off the model misread its own language rule and wrote the brief of a short English ask in French or Italian
    // (live, 0 of 20 in English for "I accidentally stopped that. You can resume" and 20 of 20 at low; Korean and Spanish asks held either way).
    const call = quickAnswer(env, onCall, guard(), now, "task-namer", NAMER_MS, true);
    const answer = await call?.(TASK_NAMER_INSTRUCTION, taskNamerText(ask), signal);
    return answer === undefined ? undefined : nameOfAnswer(answer);
  };
}
