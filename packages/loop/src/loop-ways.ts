// How the loop runs the object's turns and tasks: the options `Turns` and `Runs` take, the model's output ceiling and the tool each place gets.
import { BACKGROUND_RUN_LIMITS, BROWSER_RUN_LIMITS, FRONT_TURN_LIMITS, type StreamFn } from "./agent-run.ts";
import type { RunsOptions } from "./runs.ts";
import type { SyloTool } from "./sylo-tool.ts";
import type { MessageTurnWay, TurnsOptions } from "./turns.ts";

/** What a chat turn that is held up by a command still running is told to do next: go on with the job in the same reply. */
const HELD_CALL_HINT =
  "Answer anything new they wrote. Unless it replaced or stopped the job, go on with it in this reply, running a read again. Waiting on their device (a Vault or payment check)? Say they finish it there.";

/** Room for high thinking and a long reply after it: the loop's own ceiling is 16,384 tokens, thinking included. */
const OUTPUT_TOKENS = 65_536;

export const MESSAGE_WAY: MessageTurnWay = Object.freeze({
  thinking: "medium",
  firstLineMs: 2_500,
  silenceMs: 3_000,
  heldCallHint: HELD_CALL_HINT,
  speculateFirst: true,
});

/** The turns' options: the limits and the ways of a chat turn. */
export const LOOP_TURNS_OPTIONS: TurnsOptions = Object.freeze({ limits: FRONT_TURN_LIMITS, message: MESSAGE_WAY, keepsWork: true, intake: true });

/** `options` as they run where the first call is not made ahead of the intake plan. */
export function withoutSpeculation(options: TurnsOptions): TurnsOptions {
  const { speculateFirst: _ahead, ...message } = options.message ?? {};
  return { ...options, message };
}

/** The runs' options with the loop's limits and thinking laid over `options`. */
export function loopRunsOptions(options: RunsOptions): RunsOptions {
  return {
    ...options,
    limits: BACKGROUND_RUN_LIMITS,
    browserLimits: BROWSER_RUN_LIMITS,
    thinking: "high",
    browserThinking: "medium",
    hardThinking: "max",
  };
}

/** `tool` with its commands run without their manual read first, and the steps of a task spoken to the person. */
export function loopTool<C>(tool: SyloTool<C>): SyloTool<C> {
  return { ...tool, commandLine: tool.commandLine.withoutManualGate(), stepVoice: "you" as const };
}

/** A model with the loop's output ceiling on each call where the loop names none. */
export function loopModel(stream: StreamFn): StreamFn {
  return (model, context, options) => stream(model, context, { ...options, ...(options?.maxTokens !== undefined ? {} : { maxTokens: OUTPUT_TOKENS }) });
}
