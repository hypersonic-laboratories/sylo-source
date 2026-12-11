// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a measurement script, read top to bottom.
// One question put to the conversation's model the way a turn of the person's own is: the product's own run (`startAgentRun`, the loop every turn of the
// edge goes through) with the front turn's limits, its notes (the hand-off, the wrap-up, the nudge for a promise) and its commands, and the edge's own model
// stream (`createModelStreamFn`: the request, the routing, the retries) on OpenRouter. What the rig adds is only what a Durable Object holds in the product:
// the made-up chat as the turn's history (`historyMessages`, the newest 40), the recall block after the person's words, and the stores of `stores.ts` behind
// the command handlers. The loop, the prompt, the notes and the wire are not copies, so a change to any of them shows in the run without a change here.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { CommandLine } from "@sylo/cli/command-line";
import type { SyloContext } from "@sylo/cli/context";
import { FRONT_TURN_LIMITS, newModelEventStream, type RunState, startAgentRun } from "@sylo/loop/agent-run";
import { historyMessages } from "@sylo/loop/history";
import { loopModel } from "@sylo/loop/loop-ways";
import { systemPrompt } from "@sylo/loop/prompt";
import { recallBlock, recallIndex } from "@sylo/loop/recall";
import type { Committed, PersonRecord } from "@sylo/loop/store";
import { startsPlainHelper } from "@sylo/loop/turns";
import type { Endpoint } from "../ingest-eval/model.ts";
import { modelModules } from "./edge.ts";
import type { Rig } from "./stores.ts";
import { NOW, ZONE } from "./world.ts";

/** The person's day at `NOW`, for the recall index. */
const TODAY = "2026-11-04";

export interface CommandRun {
  readonly command: string;
  readonly error: string | undefined;
  /** What the command handed the model. */
  readonly out: string;
}

export interface Turn {
  /** What the person would have read of the reply: every message the turn wrote, in order. */
  readonly answer: string;
  readonly commands: readonly CommandRun[];
  readonly modelCalls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: number;
  readonly ms: number;
  /**
   * `replied`: it answered. `cap`: its steps ran out and the wrap-up call answered. `handoff`: it started a helper, which ends a front turn (it answers
   * nothing yet, and the helper's work is not part of this measure). `error`: the model or the run failed.
   */
  readonly ended: "replied" | "cap" | "handoff" | "error";
  readonly error?: string;
  /** Notes recall put after the words, for the record. */
  readonly recalled: number;
}

export interface TurnOptions {
  readonly endpoint: Endpoint;
  readonly model: string;
  readonly effort: "none" | "low" | "medium";
  /** Called before every paid call; throws to stop the run at its cap. */
  readonly reserve: () => void;
  /** Called with every cost the turn adds (the model's). */
  readonly spent: (usd: number) => void;
}

/** The command line a turn of the conversation reaches: every namespace, and Remote added, as it is for a person who added it. */
export function conversationLine(): CommandLine<SyloContext> {
  return syloCommandLine({ testActions: false, apps: ["remote"] });
}

/** What follows the person's words in a turn: the notes recall brings to mind, by their words and their meaning. */
async function recalled(rig: Rig, ask: string): Promise<{ readonly text: string | undefined; readonly count: number }> {
  const index = recallIndex({ notes: rig.notes, now: NOW, today: TODAY, leaveOut: [] });
  const meaning = await rig.memory.noteMeaning(ask);
  const block = recallBlock({ index, message: ask, now: NOW, meaning });
  return { text: block?.text, count: block?.count ?? 0 };
}

/** The chat as the store holds it: the made-up fortnight's messages with their seqs, a task's or routine's post marked as its run's. */
function committed(rig: Rig): Committed[] {
  return rig.messages.map(
    (message): Committed =>
      message.from === "person"
        ? personRecord({ from: "person", text: message.text, clientMessageId: `c${message.seq}`, seq: message.seq, at: message.at })
        : {
            from: "sylo",
            text: message.text,
            messageId: `m${message.seq}`,
            seq: message.seq,
            at: message.at,
            ...(message.runId === undefined ? {} : { runId: message.runId }),
          },
  );
}

/** The commands the run made and what each handed the model, from the messages the run saved. */
function commandsOf(state: RunState | undefined): CommandRun[] {
  const results = new Map<string, { readonly text: string; readonly error: string | undefined }>();
  for (const message of state?.messages ?? []) {
    if (message.role === "toolResult") {
      const details = message.details as { readonly error?: string } | undefined;
      results.set(message.toolCallId, {
        text: message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
        error: details?.error ?? (message.isError ? "error" : undefined),
      });
    }
  }
  return (state?.messages ?? []).flatMap((message) =>
    message.role !== "assistant"
      ? []
      : message.content.flatMap((part) => {
          if (part.type !== "toolCall") {
            return [];
          }
          const args = part.arguments as { readonly command?: unknown } | undefined;
          const result = results.get(part.id);
          return [{ command: typeof args?.command === "string" ? args.command : "", error: result?.error, out: result?.text ?? "" }];
        }),
  );
}

export async function askQuestion(rig: Rig, line: CommandLine<SyloContext>, ask: string, options: TurnOptions): Promise<Turn> {
  const started = Date.now();
  let cost = 0;
  const track = (usd: number): void => {
    cost += usd;
    options.spent(usd);
  };
  const said: string[] = [];
  let saved: RunState | undefined;
  let failure: string | undefined;
  const system = systemPrompt({
    index: line.index(),
    now: NOW,
    syloName: "Sylo",
    settings: { name: "Ana", timeZone: ZONE },
    tasks: rig.tasks,
    autonomy: { level: "proactive" },
  });
  // Recall that fails puts nothing after the words, as in the product; the turn goes on.
  const recall = await recalled(rig, ask).catch(() => ({ text: undefined, count: 0 }));
  const turn = (ended: Turn["ended"], error?: string): Turn => ({
    answer: said.join("\n\n"),
    commands: commandsOf(saved),
    modelCalls: saved?.steps ?? 0,
    promptTokens: saved?.usage.input ?? 0,
    completionTokens: saved?.usage.output ?? 0,
    costUsd: cost,
    ms: Date.now() - started,
    ended,
    recalled: recall.count,
    ...(error === undefined ? {} : { error }),
  });
  try {
    const { readModelConfig, createModelStreamFn } = await modelModules();
    const config = readModelConfig({ MODEL_ID: options.model, OPENROUTER_API_KEY: options.endpoint.key, MODEL_BASE_URL: options.endpoint.baseUrl }, "turn");
    const send = options.endpoint.fetch ?? fetch;
    const modelStream = createModelStreamFn({
      config,
      newStream: newModelEventStream,
      // Every paid request is reserved against the run's cap first; a retry is a request too.
      fetch: (url, init) => {
        options.reserve();
        return send(url, init);
      },
      onCallEnd: (report) => track(report.usage.cost.total),
    });
    const streamFn = loopModel(modelStream);
    const history = historyMessages(committed(rig));
    const seq = (rig.messages.at(-1)?.seq ?? 0) + 1;
    const run = startAgentRun({
      streamFn,
      systemPrompt: system,
      history,
      input: [{ seq, text: recall.text === undefined ? ask : `${ask}\n\n${recall.text}`, at: NOW }],
      tool: { commandLine: line, ctx: rig.ctx },
      limits: FRONT_TURN_LIMITS,
      thinking: "medium",
      reply: {
        send: () => undefined,
        commit: async (message) => {
          said.push(message.text);
        },
        newMessageId: () => `reply-${said.length + 1}`,
      },
      durable: {
        id: "journal-eval",
        save: async (state) => {
          saved = state;
        },
      },
      onError: (error) => {
        failure = error instanceof Error ? error.message.slice(0, 160) : "failed";
      },
    });
    const result = await run.done;
    const handedOff = commandsOf(saved).some((each) => startsPlainHelper(each.command) && each.error === undefined);
    if (result.outcome === "failed") {
      return turn("error", failure ?? "failed");
    }
    if (handedOff) {
      return turn("handoff");
    }
    return turn(result.outcome === "step_cap" || result.outcome === "cost_ceiling" ? "cap" : "replied");
  } catch (error) {
    return turn("error", error instanceof Error ? error.message.slice(0, 160) : "failed");
  }
}

/** A person's message as the store holds it, with its words: a reader of it is handed no more than the `Committed` it is. */
function personRecord(record: Committed<PersonRecord>): Committed {
  return record;
}
