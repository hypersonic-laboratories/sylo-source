// The call of the instruction writer (`packages/loop/src/instruction-writer.ts`): one short call to the background model, with no thinking, through `quickAnswer`: the account's day is asked
// before it leaves, its cost is booked after. It runs only inside a person's own message turn; no model, a spent cap, a refusing guard, a timeout
// or an empty answer is no answer, and nothing is written.
import { INSTRUCTION_WRITER_INSTRUCTION, WRITER_MAX_TOKENS, type WriterInput, writerRequest } from "@sylo/loop/instruction-writer";
import type { ModelEnv } from "./config.ts";
import { quickAnswer } from "./press-judge.ts";
import type { SpendGuard } from "./spend.ts";
import type { ModelCallReport } from "./stream-fn.ts";

/** The most the call waits for the model: a short answer of at most `WRITER_MAX_TOKENS`, started within the quick attempt's own limits. */
export const INSTRUCTION_WRITER_MS = 4_000;

/** The writer's raw answer to what it reads, or undefined when it gave none. */
export type InstructionWriter = (input: WriterInput, signal: AbortSignal) => Promise<string | undefined>;

/** The writer over `ask`, or undefined with no `ask`. */
export function instructionWriterOf(
  ask: ((instruction: string, text: string, signal: AbortSignal) => Promise<string | undefined>) | undefined,
): InstructionWriter | undefined {
  if (ask === undefined) {
    return undefined;
  }
  const call = ask;
  return async (input, signal) => {
    const text = (await call(INSTRUCTION_WRITER_INSTRUCTION, writerRequest(input), signal))?.trim();
    return text === undefined || text === "" ? undefined : text;
  };
}

/** The writer, or undefined where the background model isn't configured (then no instruction is kept). */
export function instructionWriterFromEnv(
  env: ModelEnv,
  onCall: ((report: ModelCallReport) => void) | undefined,
  guard: SpendGuard | undefined,
  now: () => number = Date.now,
): InstructionWriter | undefined {
  return instructionWriterOf(quickAnswer(env, onCall, guard, now, "instruction-writer", INSTRUCTION_WRITER_MS, false, WRITER_MAX_TOKENS));
}
