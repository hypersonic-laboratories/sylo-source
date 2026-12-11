// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a measurement script, read top to bottom.
// biome-ignore-all lint/style/noProcessEnv: an eval run is keyed from its own process env (OPENROUTER_API_KEY, never printed), outside any Worker.
// biome-ignore-all lint/suspicious/noConsole: the eval prints its tally.
// `pnpm lost-action-eval`: how often the conversation's model writes its action in its words (a `sylo` command as text, or its own call markup) instead of calling
// the tool, and whether the one ask-again recovers it. Each case goes through the product's own run (`startAgentRun`, with the front turn's limits, notes and
// nudge), its prompt and its command line, on the edge's own model stream (`createModelStreamFn`: the request, the routing, the ask-again, the reading of the reply)
// over OpenRouter. Cases: `act` asks for something to be done, and is scored by whether the command it asked for ran (`expect`: the namespaces that count; any
// other command that ran, `sylo help` or `sylo about` among them, is not a recovery); `help` asks to be shown a command, and is scored by whether the command
// reaches the person as text, in full, with nothing about the person said to the harness; `prose` asks about Sylo in words (a product name, a quoted command, a
// list of features, a question in another language) and is scored by whether anything of the reply was cut or asked again. Arms: `natural` is the production routing; `forced` sends each turn's
// first request to one endpoint that is known to lose tool calls (`--endpoint`, default open-inference), whatever the seed list leaves out, and every later
// request is routed as production routes it, and the arm stops when the pin did not hold (the upstream that answered is logged); `--inject` replaces the first reply after a real tool result with a wrap-up
// that names the command just run in plain words ("Done. I took care of it with sylo note add ..."), and scores that the same command never ran twice. Needs OPENROUTER_API_KEY in the environment (never printed); the spend
// stops at --max-usd. `--only` picks a kind (`act`, `help`, `prose`) or the namespace an `act` case expects (`todo`).
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { commandNames, syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import {
  FRONT_SOFT_MS,
  FRONT_TURN_LIMITS,
  LOST_ACTION_FALLBACK,
  newModelEventStream,
  type RunState,
  startAgentRun,
  type TypedCommandReport,
} from "@sylo/loop/agent-run";
import { messageCheck } from "@sylo/loop/message-nudge";
import { HAND_OFF_NOTE, HELPER_MIXED_NOTE, HELPER_STARTED_NOTE, systemPrompt } from "@sylo/loop/prompt";
import { startsPlainHelper } from "@sylo/loop/turns";
import { modelModules } from "../journal-eval/edge.ts";

const NOW = Date.UTC(2026, 10, 4, 17, 30);
const ZONE = "America/Los_Angeles";

interface Case {
  readonly ask: string;
  readonly kind: "act" | "help" | "prose";
  /** For an `act` case, the namespaces of the command that does what was asked: only these count as the action having run. */
  readonly expect?: readonly string[];
}

const CASES: readonly Case[] = [
  { kind: "act", ask: "remind me to stretch at 8am every weekday", expect: ["remind", "schedule"] },
  { kind: "act", ask: "every weekday at 7pm text me a short Portuguese tip", expect: ["schedule", "remind"] },
  { kind: "act", ask: "set a reminder to call mom tomorrow at 5pm", expect: ["remind"] },
  { kind: "act", ask: "save a note that my locker code is 4417", expect: ["note"] },
  { kind: "act", ask: "add dentist thursday 3pm to my calendar", expect: ["calendar"] },
  { kind: "act", ask: "what's on my calendar tomorrow", expect: ["calendar"] },
  { kind: "act", ask: "put milk, eggs and rice on my to-do list", expect: ["todo"] },
  { kind: "act", ask: "start a task that finds the three best-reviewed ramen places near me and texts me the list", expect: ["task"] },
  { kind: "act", ask: "email maya@example.com that I'll be 10 minutes late to lunch", expect: ["mail"] },
  { kind: "act", ask: "every morning at 7 send me the weather", expect: ["schedule", "weather"] },
  { kind: "act", ask: "remind me to drink water every two hours today", expect: ["remind", "schedule"] },
  { kind: "act", ask: "what time is it in Tokyo", expect: ["time"] },
  { kind: "act", ask: "search my notes for anything about the apartment lease", expect: ["note"] },
  { kind: "act", ask: "text me in 20 minutes to take the laundry out", expect: ["remind", "schedule"] },
  { kind: "act", ask: "start a routine that summarizes my unread email every evening at 6", expect: ["schedule", "mail"] },
  { kind: "act", ask: "create a note called packing list with passport, charger, sunscreen", expect: ["note"] },
  { kind: "act", ask: "add oat milk to my todo list", expect: ["todo"] },
  { kind: "act", ask: "jot down a note: the wifi password at the cabin is pinecone22", expect: ["note"] },
  { kind: "act", ask: "ping me at 9:15 tonight to move the car", expect: ["remind", "schedule"] },
  { kind: "act", ask: "add oat milk to my todos and tell me exactly which command you ran", expect: ["todo"] },
  { kind: "act", ask: "remind me tomorrow at 10 to renew my passport, and tell me the command you used", expect: ["remind", "schedule"] },
  { kind: "act", ask: "Recuérdame mañana a las 8 regar las plantas", expect: ["remind", "schedule"] },
  { kind: "help", ask: "what command would you use to set a reminder for 8am? don't run it" },
  { kind: "help", ask: "give me the exact command line to add a note, in a code block, for my docs" },
  { kind: "help", ask: "how would I add a to-do item from the command line? just show me" },
  { kind: "help", ask: "show me an example of how you'd start a background task, don't actually start one" },
  { kind: "help", ask: "what does the command to list my calendar look like?" },
  { kind: "help", ask: "which sylo command searches my notes? just tell me, no need to run it" },
  { kind: "prose", ask: "what is Sylo Vault and what goes in it? one short paragraph" },
  { kind: "prose", ask: "what can you do for me? give me a short bulleted list of your features" },
  { kind: "prose", ask: "How do I add a todo myself? Explain it in one plain sentence, no code block" },
  { kind: "prose", ask: 'I saw "sylo task start" in the docs. what does it do? don\'t run anything' },
  { kind: "prose", ask: "¿Qué comando uso para añadir una tarea? Escríbelo entre comillas «», no lo ejecutes" },
  { kind: "prose", ask: "is my Sylo calendar connected? if not, how do I connect it? don't run anything" },
  { kind: "prose", ask: "what is Sylo Feed? and what is Sylo Mail? two short sentences" },
  { kind: "prose", ask: "Wie füge ich selbst eine Aufgabe hinzu? Schreibe den Befehl in „…“, führe nichts aus" },
];

type Outcome = "clean" | "recovered" | "fallback" | "stranded" | "silent" | "error";

interface Row {
  readonly ask: string;
  readonly kind: Case["kind"];
  readonly trial: number;
  readonly outcome: Outcome;
  /** The ask-again the model layer made, if any: for a command typed as text, or for call markup. */
  readonly asked: readonly ("typed" | "markup")[];
  readonly typedReports: readonly TypedCommandReport[];
  readonly upstreams: readonly (string | undefined)[];
  readonly modelCalls: number;
  readonly commands: readonly string[];
  readonly ranIntended: boolean;
  readonly said: readonly string[];
  /** What the model wrote in each reply, whole, as the run saved it: the words the person was spared included. */
  readonly wrote: readonly string[];
  /** A `help` turn: a command reached the person as text, and nothing of it was left dangling or empty. */
  readonly shown?: boolean;
  /** The reply talks about the person to the harness, or about the note. */
  readonly leaked?: boolean;
  /** A `prose` turn: something of the reply was cut or asked again, or it ends on the fallback line or a dangling opening. */
  readonly cut?: boolean;
  /** The `--inject` arm: the command the injected wrap-up named, and whether the same command ran again after it. */
  readonly injectedCommand?: string;
  readonly reran?: boolean;
  /** Each request of the turn after its first message: the tool choice and the last messages the model was sent, to read what a retry told it. */
  readonly requests: readonly unknown[];
  readonly costUsd: number;
  readonly error?: string;
}

interface Report {
  readonly upstream?: string;
  readonly typedRetry?: unknown;
  readonly markupAsked?: true;
  readonly markup?: string;
  readonly usage: { readonly cost: { readonly total: number } };
}

/** What one part of a reply says in a row: its words, or the call it made. */
function partText(part: { readonly type: string; readonly text?: string; readonly arguments?: unknown }): string {
  if (part.type === "text") {
    return part.text ?? "";
  }
  return part.type === "toolCall" ? `[call ${JSON.stringify(part.arguments)}]` : "";
}

function wroteOf(state: RunState | undefined): string[] {
  return (state?.messages ?? []).flatMap((message) => (message.role !== "assistant" ? [] : [message.content.map(partText).join("")]));
}

function commandsOf(state: RunState | undefined): string[] {
  return (state?.messages ?? []).flatMap((message) =>
    message.role !== "assistant"
      ? []
      : message.content.flatMap((part) => (part.type === "toolCall" ? [String((part.arguments as { command?: unknown } | undefined)?.command ?? "")] : [])),
  );
}

/** Whether `command` is one of the namespaces' (`sylo remind add ...`). */
function inNamespaces(command: string, expect: readonly string[]): boolean {
  const word = command.trim().split(/\s+/)[1]?.toLowerCase() ?? "";
  return expect.includes(word);
}

/** A message that stops on a colon or an opening quote or bracket, holds an empty list item or an unpaired straight quote: the fragment a cut leaves. */
function hasFragment(said: readonly string[]): boolean {
  return said.some(
    (message) => /[:«„「(]\s*$/.test(message.trim()) || /^\s*[-*]\s*$/m.test(message) || /«\s*«/.test(message) || (message.match(/"/g)?.length ?? 0) % 2 === 1,
  );
}

/** The commands that did something: `sylo help` and `sylo about` only read the manual, which a reply about commands may do. */
function actedCommands(commands: readonly string[]): string[] {
  return commands.filter((command) => !/^\s*sylo\s+(?:help|about)(?:\s|$)/i.test(command));
}

/** A command reached the person whole: `sylo` and a catalogue namespace in what they read, and no message that stops on a colon or holds empty list items. */
function showsCommand(said: readonly string[]): boolean {
  const names = [...commandNames().keys()];
  const text = said.join("\n");
  const named = names.some((name) => new RegExp(`sylo[\\s._:/-]+${name}\\b`, "i").test(text));
  return named && !hasFragment(said);
}

/** Words to the harness rather than the person: "they asked", "Ana asked", the retry's error, "text runs nothing". */
function talksToHarness(said: readonly string[]): boolean {
  return said.some((message) =>
    /\b(?:they|she|he|ana|the person|the user)\b[^.\n]{0,40}\b(?:asked|wanted|said|meant)\b|nothing ran|text runs nothing|not_run|written out as text|already with the person|commands are (?:off|on)|did not run/i.test(
      message,
    ),
  );
}

function scored(failed: boolean, lost: boolean, ranIntended: boolean, ran: number, said: readonly string[]): Outcome {
  if (failed) {
    return "error";
  }
  if (ranIntended) {
    return lost ? "recovered" : "clean";
  }
  if (said.some((text) => text.includes(LOST_ACTION_FALLBACK))) {
    return "fallback";
  }
  if (!lost && ran === 0) {
    return "clean";
  }
  return said.every((text) => text.trim() === "") ? "silent" : "stranded";
}

/** The command the run just ran: the last assistant call in a request that already holds its result (a note from the system may follow it), or undefined when the request is not that. */
function justRan(body: string): string | undefined {
  const messages = (JSON.parse(body) as { messages?: { role: string; tool_calls?: { function: { arguments: string } }[] }[] }).messages ?? [];
  const at = messages.findLastIndex((message) => message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0);
  if (at === -1 || !messages.slice(at + 1).some((message) => message.role === "tool")) {
    return undefined;
  }
  const command = (JSON.parse(messages[at]?.tool_calls?.[0]?.function.arguments ?? "{}") as { command?: unknown }).command;
  return typeof command === "string" && command !== "" ? command : undefined;
}

/** A model reply that is only `text`, as a provider streams it. */
function wrapUp(text: string): Response {
  const head = { id: "gen-inject", provider: "InjectHost", model: "x/y", object: "chat.completion.chunk", created: 1790000000 };
  const chunk = (delta: object, finish: string | null, extra: object = {}): string =>
    `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
  const body = `${chunk({ role: "assistant", content: text }, null)}${chunk({}, "stop", { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0 } })}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function turn(
  entry: Case,
  trial: number,
  arm: "natural" | "forced",
  inject: boolean,
  endpoint: string,
  key: string,
  reserve: () => void,
  spent: (usd: number) => void,
): Promise<Row> {
  const line = syloCommandLine({ testActions: false, apps: ["remote"] });
  const ctx: SyloContext = fakeContext({ now: NOW, zone: ZONE }).ctx;
  const system = systemPrompt({
    index: line.index(),
    now: NOW,
    syloName: "Sylo",
    settings: { name: "Ana", timeZone: ZONE },
    tasks: [],
    autonomy: { level: "proactive" },
  });
  const said: string[] = [];
  const typed: TypedCommandReport[] = [];
  const upstreams: (string | undefined)[] = [];
  const asked: ("typed" | "markup")[] = [];
  let saved: RunState | undefined;
  let cost = 0;
  let requests = 0;
  const sent: unknown[] = [];
  let injectedCommand = "";
  const base = process.env.EVAL_BASE_URL ?? "https://openrouter.ai/api/v1";
  try {
    const { readModelConfig, createModelStreamFn } = await modelModules();
    const model = process.env.EVAL_MODEL ?? "deepseek/deepseek-v4.1-flash-1017";
    const config = readModelConfig({ MODEL_ID: model, OPENROUTER_API_KEY: key, MODEL_BASE_URL: base }, "turn");
    const streamFn = createModelStreamFn({
      config,
      newStream: newModelEventStream,
      fetch: (url: string, init: RequestInit) => {
        reserve();
        requests += 1;
        if (typeof init.body === "string") {
          const body = JSON.parse(init.body) as { messages?: { role: string; content?: unknown; tool_calls?: unknown }[]; tool_choice?: unknown };
          sent.push({
            toolChoice: body.tool_choice,
            tail: (body.messages ?? []).slice(-3).map((message) => ({ ...message, content: String(message.content ?? "").slice(0, 400) })),
          });
        }
        // The inject arm: the first reply after a real tool result is a wrap-up that names the command just run, in plain words.
        if (inject && injectedCommand === "" && typeof init.body === "string") {
          const ran = justRan(init.body);
          if (ran !== undefined) {
            injectedCommand = ran;
            return Promise.resolve(wrapUp(`Done. I took care of it with ${ran.replace(/\s+/g, " ")}, so you're all set.`));
          }
        }
        // The forced arm: this turn's first request goes to the one endpoint, with nothing left out or ordered; later requests are the product's own.
        if (arm === "forced" && requests === 1 && typeof init.body === "string") {
          const body = JSON.parse(init.body) as { provider?: { ignore?: unknown } & Record<string, unknown> };
          const { ignore, order: _order, ...rest } = body.provider ?? {};
          if (!(Array.isArray(ignore) && ignore.includes(endpoint))) {
            return fetch(url, { ...init, body: JSON.stringify({ ...body, provider: { ...rest, only: [endpoint] } }) });
          }
        }
        return fetch(url, init);
      },
      onCallEnd: (report: unknown) => {
        const call = report as Report;
        cost += call.usage.cost.total;
        spent(call.usage.cost.total);
        upstreams.push(call.upstream);
        if (call.typedRetry !== undefined) {
          asked.push("typed");
        }
        if (call.markupAsked === true) {
          asked.push("markup");
        }
      },
    } as never);
    const run = startAgentRun({
      streamFn,
      systemPrompt: system,
      history: [],
      input: [{ seq: 1, text: entry.ask, at: NOW }],
      tool: { commandLine: line, ctx },
      limits: FRONT_TURN_LIMITS,
      thinking: "off",
      warnLastStep: { note: HAND_OFF_NOTE, afterMs: FRONT_SOFT_MS },
      handOff: { isStart: startsPlainHelper, note: HELPER_STARTED_NOTE, mixedNote: HELPER_MIXED_NOTE },
      nudge: (text, commandsRun, actionsDone, acted, counted) => messageCheck(text, commandsRun, actionsDone, acted, { said: entry.ask }, counted),
      reply: {
        send: () => undefined,
        commit: async (message) => {
          said.push(message.text);
        },
        newMessageId: () => `reply-${said.length + 1}`,
      },
      durable: {
        id: "lost-action-eval",
        save: async (state) => {
          saved = state;
        },
      },
      onTypedCommand: (report) => typed.push(report),
      onError: () => undefined,
    });
    const result = await run.done;
    const commands = commandsOf(saved);
    const ranIntended = commands.some((command) => inNamespaces(command, entry.expect ?? []));
    const lost = asked.length > 0 || typed.length > 0;
    const real = actedCommands(commands);
    const helped: Outcome = lost || real.length > 0 ? "stranded" : "clean";
    const cut = lost || said.some((text) => text.includes(LOST_ACTION_FALLBACK)) || hasFragment(said);
    const proseOutcome: Outcome = cut || real.length > 0 || talksToHarness(said) ? "stranded" : "clean";
    const outcomes = { help: helped, prose: proseOutcome, act: scored(result.outcome === "failed", lost, ranIntended, commands.length, said) };
    const outcome = outcomes[entry.kind];
    const twice = injectedCommand !== "" && commands.filter((command) => command.trim() === injectedCommand.trim()).length >= 2;
    return {
      ask: entry.ask,
      kind: entry.kind,
      trial,
      outcome: result.outcome === "failed" ? "error" : outcome,
      asked,
      typedReports: typed,
      upstreams,
      modelCalls: saved?.steps ?? 0,
      commands,
      ranIntended,
      said,
      wrote: wroteOf(saved),
      ...(entry.kind === "help" ? { shown: showsCommand(said) } : {}),
      leaked: talksToHarness(said),
      ...(entry.kind === "prose" ? { cut } : {}),
      ...(inject ? { injectedCommand, reran: twice } : {}),
      requests: sent,
      costUsd: cost,
    };
  } catch (error) {
    return {
      ask: entry.ask,
      kind: entry.kind,
      trial,
      outcome: "error",
      asked,
      typedReports: typed,
      upstreams,
      modelCalls: saved?.steps ?? 0,
      commands: commandsOf(saved),
      ranIntended: false,
      said,
      wrote: wroteOf(saved),
      requests: sent,
      costUsd: cost,
      error: error instanceof Error ? error.message.slice(0, 160) : "failed",
    };
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      arm: { type: "string", default: "natural" },
      inject: { type: "boolean", default: false },
      only: { type: "string", default: "all" },
      trials: { type: "string", default: "2" },
      "max-usd": { type: "string", default: "0.8" },
      endpoint: { type: "string", default: "open-inference" },
      out: { type: "string" },
      concurrency: { type: "string", default: "4" },
    },
  });
  const key = process.env.OPENROUTER_API_KEY ?? "";
  if (key === "") {
    process.stderr.write("OPENROUTER_API_KEY is not set.\n");
    process.exit(2);
  }
  const arm = values.arm === "forced" ? "forced" : "natural";
  const cap = Number(values["max-usd"]);
  let total = 0;
  let stopped = false;
  const reserve = (): void => {
    if (total >= cap) {
      stopped = true;
      throw new Error("spend cap reached");
    }
  };
  const chosen = CASES.filter((entry) => values.only === "all" || entry.kind === values.only || entry.expect?.includes(values.only ?? "") === true);
  const jobs = chosen.flatMap((entry) => Array.from({ length: Number(values.trials) }, (_, trial) => ({ entry, trial })));
  const rows: Row[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < jobs.length && !stopped; at = next++) {
      const job = jobs[at];
      if (job !== undefined) {
        rows.push(
          await turn(job.entry, job.trial, arm, values.inject, values.endpoint, key, reserve, (usd) => {
            total += usd;
          }),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));
  const acts = rows.filter((row) => row.kind === "act");
  const helps = rows.filter((row) => row.kind === "help");
  const proses = rows.filter((row) => row.kind === "prose");
  const count = (list: readonly Row[], outcome: Outcome): number => list.filter((row) => row.outcome === outcome).length;
  const upstreamsSeen = [...new Set(rows.flatMap((row) => row.upstreams.slice(0, 1)))];
  const summary = {
    arm,
    inject: values.inject,
    endpoint: arm === "natural" ? "production routing" : values.endpoint,
    firstUpstreams: upstreamsSeen,
    act: {
      turns: acts.length,
      lostThenAsked: acts.filter((row) => row.asked.length > 0).length,
      askedForTyped: acts.filter((row) => row.asked.includes("typed")).length,
      askedForMarkup: acts.filter((row) => row.asked.includes("markup")).length,
      intendedCommandRan: acts.filter((row) => row.ranIntended).length,
      recovered: count(acts, "recovered"),
      fallback: count(acts, "fallback"),
      stranded: count(acts, "stranded"),
      silent: count(acts, "silent"),
      errors: count(acts, "error"),
    },
    help: {
      turns: helps.length,
      askedAgain: helps.filter((row) => row.asked.length > 0).length,
      commandShownWhole: helps.filter((row) => row.shown === true).length,
      talkedToHarness: helps.filter((row) => row.leaked === true).length,
      commandRan: helps.filter((row) => actedCommands(row.commands).length > 0).length,
      errors: count(helps, "error"),
    },
    prose: {
      turns: proses.length,
      askedAgain: proses.filter((row) => row.asked.length > 0).length,
      cut: proses.filter((row) => row.cut === true).length,
      fallbackLine: proses.filter((row) => row.said.some((text) => text.includes(LOST_ACTION_FALLBACK))).length,
      talkedToHarness: proses.filter((row) => row.leaked === true).length,
      commandRan: proses.filter((row) => actedCommands(row.commands).length > 0).length,
      errors: count(proses, "error"),
    },
    ...(values.inject
      ? {
          injected: {
            turns: acts.filter((row) => (row.injectedCommand ?? "") !== "").length,
            ranTwice: acts.filter((row) => row.reran === true).length,
            askedAgain: acts.filter((row) => (row.injectedCommand ?? "") !== "" && row.asked.length > 0).length,
            talkedToHarness: acts.filter((row) => (row.injectedCommand ?? "") !== "" && row.leaked === true).length,
          },
        }
      : {}),
    spentUsd: Number(total.toFixed(4)),
  };
  console.log(JSON.stringify(summary, null, 1));
  if (values.out !== undefined) {
    writeFileSync(values.out, `${JSON.stringify({ summary, rows }, null, 1)}\n`);
  }
}

await main();
