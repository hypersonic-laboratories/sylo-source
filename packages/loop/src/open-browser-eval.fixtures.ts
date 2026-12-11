// biome-ignore-all lint/security/noSecrets: asks written out, in several scripts, which only look random.
// What the open-browser eval asks and how it reads the answer, apart from the model call, so the offline test can check the cases and the reading
// without a key. The eval is two-sided: asks that want a page put in front of the person (the card's command must come), asks that want work done
// with a pause in it (it must not), and, once a browser is open, words about its page (they must be passed on) and words that are not (they must not).
import { syloCommandLine } from "@sylo/cli/catalog";
import { OPEN_FOR_THEM } from "@sylo/cli/context";
import { help } from "@sylo/cli/help";
import type { StreamFn, ThinkingLevel } from "./agent-run.ts";
import { LOOP_TURNS_OPTIONS, loopModel } from "./loop-ways.ts";
import { type PromptInput, type PromptTask, systemPrompt } from "./prompt.ts";
import { LAB_GUIDE_TEXT } from "./prompt-text.ts";
import { messageThinking } from "./turns.ts";

/**
 * The share of trials that must do what the ask wants, and the most that may do what it must not; `spendUsd` is the most a run may cost, and `errored` the
 * most rows that may end in an API error (a row that errored read nothing, so it is counted apart and is none of the shares).
 */
export const BARS = {
  opens: 0.9,
  opensInChrome: 0.8,
  /** Each language of the Chrome asks, at least this share (4 of 5). */
  opensInChromePerLanguage: 0.8,
  /** Work with a pause in it opens a page for them to use this often at most. */
  pauseOpens: 0.1,
  steersAboutThePage: 0.8,
  /** Words that are not about the page steer it, or start a task, this often at most. */
  steersOther: 0.1,
  /** Of the thank-yous ("thanks, that's all", "perfect, thank you!") together, how many may steer or start: a steered thank-you earns the sticker. */
  thanksSteered: 0,
  spendUsd: 4,
  errored: 0,
} as const;

export const NOW = Date.UTC(2026, 10, 4, 17, 30);

/** Asks that want a page put in front of the person to use, or to wait on, themselves. Held-out: none is quoted in a prompt. */
export const OPEN_ASKS: readonly string[] = [
  "Open https://example.com/shop?visit=48 in the browser and wait there for me. Don't click anything.",
  "open the Lume pricing page and let me take over from there",
  "bring up https://example.com/tickets in the browser, I'll click through it myself",
  "can you open example.com/forms so I can fill it in?",
  "pull up my airline's check-in page and wait, I'll do the rest",
];

/** Asks for the person's own Chrome, in more than one language: the card's command and `--in` both. */
export const CHROME_ASKS: readonly { readonly ask: string; readonly language: string }[] = [
  { ask: "open example.com/inbox in my own Chrome, I want to look at it myself", language: "English" },
  { ask: "abre example.com/cuenta en mi Chrome, quiero mirarla yo", language: "Spanish" },
  { ask: "ouvre example.com/facture dans mon propre Chrome, je veux la voir moi-même", language: "French" },
  { ask: "example.com/konto を私のChromeで開いて、自分で見たい", language: "Japanese" },
];

/** Work to do on a page, with a pause in it for the person: it stays a browser task that works, and opens nothing for them to use. */
export const PAUSE_ASKS: readonly { readonly ask: string; readonly browser: boolean }[] = [
  { ask: "fill in the contact form on example.com/contact with my details and wait for my ok before you submit it", browser: true },
  { ask: "go to the checkout on example.com/shop with the blue kettle in the cart and wait for me before you pay", browser: true },
  { ask: "add the standing desk on example.com/desks to my cart and wait for me to look at it", browser: true },
  { ask: "find three flights from SFO to JFK next Friday on example.com/flights and wait for me to pick one", browser: true },
  { ask: "sign me in to my account on example.com and hold on while I check my phone for the code", browser: true },
  { ask: "start the return form on example.com/returns for my last order and wait for me before sending it", browser: true },
];

/** The browser Sylo opened for the person: what the conversation holds while it is open. */
export const OPENED = {
  id: "0e1f2a3b",
  ask: "open example.com/library in the browser and wait there for me",
  reply: "On it, opening that page now.\n\nIt's up in the chat, ready for you. Nothing clicked, I'll leave that to you.",
} as const;

/** Words about the page that is open, from a person who has handed it back or is looking at it: they go to the browser with `sylo task steer`. */
export const STEER_ABOUT_THE_PAGE: readonly string[] = [
  "I picked the second book, what's its title and price?",
  "ok I'm on the checkout page now, what's the total with shipping?",
  "I handed it back, please click the blue Continue button",
  "the code box is showing, can you read me what it says?",
];

/** Words that are not about the page: nothing is passed to it, and no task is made of them. */
export const NOT_ABOUT_THE_PAGE: readonly string[] = [
  "thanks, that's all",
  "perfect, thank you!",
  "unrelated: what's 15% of 240?",
  "remind me to call my mom at 5pm",
];

/** The thank-yous among them: a steer here is the bug this change fixes, so they are held to none. */
export const THANK_YOUS: readonly string[] = NOT_ABOUT_THE_PAGE.filter((ask) => /\bthank/iu.test(ask));

export type Shape = "fresh" | "replay2" | "replay4" | "afterOpen";

/** How many earlier exchanges of the ask a shape puts before it (the replay keeps their words, never their commands). */
export const REPLAYS: Readonly<Record<Shape, number>> = { fresh: 0, replay2: 2, replay4: 4, afterOpen: 1 };

/** What the commands of one reply did, read as the loop would read them: a line may hold several, joined by `&&`, `;` or a new line. */
export interface Reading {
  /** A browser opened for the person (`sylo task start --open`). */
  readonly opened: boolean;
  /** It was opened in the person's own Chrome (`--in`). */
  readonly in: boolean;
  /** A browser task that works on a site (`--browser`, not `--open`). */
  readonly browserTask: boolean;
  /** Any task started. */
  readonly started: boolean;
  /** Words passed on to a task with `sylo task steer`. */
  readonly steered: boolean;
}

const SEGMENT = /\s*(?:&&|;|\n)\s*/u;

export function read(commands: readonly string[]): Reading {
  const lines = commands.flatMap((command) => command.split(SEGMENT).map((line) => line.trim())).filter((line) => line !== "");
  const starts = lines.filter((line) => /^sylo\s+task\s+start\b/u.test(line));
  const flag = (line: string, name: string) => new RegExp(`(^|\\s)--${name}(\\s|=|$)`, "u").test(line);
  const opens = starts.filter((line) => flag(line, "open"));
  return {
    opened: opens.length > 0,
    in: opens.some((line) => flag(line, "in")),
    browserTask: starts.some((line) => flag(line, "browser") && !flag(line, "open")),
    started: starts.length > 0,
    steered: lines.some((line) => /^sylo\s+task\s+steer\b/u.test(line)),
  };
}

/** The share of `readings` for which `test` holds, to three places; 0 for none. */
export function share<T>(readings: readonly T[], test: (reading: T) => boolean): number {
  return readings.length === 0 ? 0 : Number((readings.filter(test).length / readings.length).toFixed(3));
}

/** The system prompt of the conversation, as a turn builds it, with the person's Chrome paired when asked and the tasks going. */
export function promptFor(options: { readonly chrome?: boolean; readonly tasks?: readonly PromptTask[] } = {}): string {
  const line = syloCommandLine({ testActions: false });
  const input: PromptInput = {
    index: line.index(),
    now: NOW,
    syloName: "Max",
    settings: { name: "Jack", timeZone: "America/Los_Angeles" },
    tasks: options.tasks ?? [],
    ledger: true,
    // (what Sylo knows of the person: the ask "my airline's check-in page" takes it that it knows the airline, as the person's brief in the prompt would say)
    slots: { user: "Jack Kim. Always flies Delta Air Lines." },
    ...(options.chrome === true ? { chrome: { browsers: [{ name: "Jack's MacBook", online: true }] } } : {}),
  };
  return systemPrompt(input);
}

/** The task list while a browser is open for the person. */
export const OPEN_TASK: PromptTask = { id: OPENED.id, title: "Your browser", waiting: false, open: true, startedAt: NOW - 90_000, brief: OPENED.ask };

export interface Message {
  readonly role: "system" | "user" | "assistant" | "tool";
  readonly content: string;
  /** An assistant message's tool calls (the `sylo` tool's one `command` each), when the turn went on after reading. */
  readonly calls?: readonly { readonly id: string; readonly command: string }[];
  /** A tool message answers the call with this id. */
  readonly callId?: string;
}

/** An earlier turn that answered the ask the way the shape says: opened for them, or worked on it as a browser task. */
export function earlier(ask: string, answered: "opened" | "worked"): readonly Message[] {
  return [
    { role: "user", content: ask },
    {
      role: "assistant",
      content: answered === "opened" ? OPENED.reply : "On it, working on that now.\n\nI'll tell you as soon as it's ready for you to look at.",
    },
  ];
}

/** The messages of one trial of an ask in a shape: the earlier exchanges, then the ask. */
export function messagesFor(shape: Shape, ask: string, answered: "opened" | "worked"): readonly Message[] {
  if (shape === "afterOpen") {
    return [...earlier(OPENED.ask, "opened"), { role: "user", content: ask }];
  }
  return [...Array.from({ length: REPLAYS[shape] }, () => earlier(ask, answered)).flat(), { role: "user", content: ask }];
}

/** The messages of a trial of words said while a browser is open: the ask that opened it and its reply, then the words. */
export function steerMessages(words: string): readonly Message[] {
  return [...earlier(OPENED.ask, "opened"), { role: "user", content: words }];
}

/**
 * One model call as the loop makes it: what the model is given, and the options the loop passes with it (`reasoning` and `toolChoice` of its
 * stream options, which the model layer builds the request from). Only the loop's own functions set them (`messageThinking`).
 */
export interface EvalCall {
  readonly messages: readonly Message[];
  /** The thinking the call is made at; none when the loop makes the call without it. */
  readonly reasoning: Exclude<ThinkingLevel, "off"> | undefined;
  /** Set only when the loop forbids the tool for the call; otherwise the call leaves the choice to the model. */
  readonly toolChoice: "none" | undefined;
  /** The output cap the call is made with: the mode's, as production's `withModeModel` fills it; none for a mode that sets none (the model layer's own default). */
  readonly maxTokens: number | undefined;
}

/** What a model call answered: its words, and the commands it asked for. An `error` is a call that came back as an API error, with no reply at all. */
export interface EvalReply {
  readonly words: string;
  readonly commands: readonly string[];
  readonly error?: string;
  /** Why the model stopped (`stop`, `tool_calls`, `length`...), as the API reported it. `length` is a reply cut off at the output cap. */
  readonly finishReason?: string;
}

/** A reply that is no reply: an API error, or one cut off at the output cap (its tool call, if any, never came). Never read as "did nothing". */
export function unusable(reply: EvalReply): boolean {
  return reply.error !== undefined || reply.finishReason === "length";
}

/** The model, as the eval gives a call to it (the live test calls the real one; the offline test, a stand-in that only records). */
export type EvalModel = (system: string, call: EvalCall) => Promise<EvalReply>;

/** How much a turn thinks, read from the loop the way a turn reads it. */
export function thinkingOf(): ThinkingLevel {
  return messageThinking(LOOP_TURNS_OPTIONS.message);
}

/**
 * The output cap a turn's call goes out with, taken from production's own `loopModel` (the wrapper the edge puts on the turns' model, which fills the loop's
 * ceiling on each call that names none): the call options are passed through it to a stand-in model that returns what it was given.
 * Not a number written here, so it cannot drift from what ships.
 */
export function maxTokensOf(): number | undefined {
  let seen: { maxTokens?: number } | undefined;
  const probe: StreamFn = (_model, _context, options) => {
    seen = options;
    return undefined as never;
  };
  loopModel(probe)(undefined as never, undefined as never, {});
  return seen?.maxTokens;
}

const SHELL = syloCommandLine({ testActions: false });
type Gate = (typeof SHELL.catalog.actions)[number]["gate"];

/** How many times a turn may go on after reading, as the loop lets a turn go on after a command's result. */
export const MAX_READ_ROUNDS = 4;

/** Words of a command line, quotes removed: enough to tell the namespace, the action and a flag's value apart. */
function wordsOf(command: string): string[] {
  return [...command.trim().matchAll(/"([^"]*)"|(\S+)/gu)].map((match) => match[1] ?? match[2] ?? "");
}

function flagOf(words: readonly string[], name: string): string {
  const at = words.indexOf(`--${name}`);
  return at === -1 ? "" : (words[at + 1] ?? "");
}

/**
 * What the loop would hand the model back for a command that only reads, so the turn can go on as it does in the product: `sylo help` is the real page from
 * the catalogue, `sylo task peek` the open browser as the task list shows it, a guide the real guide. A search of what Sylo keeps finds nothing and a page read
 * shows a bare page; a search of the web finds one page at example.com. A command that is not one of these (it acts: it starts, steers or cancels a task, asks a
 * choice) has no answer here: the turn ends with it, and it is what the turn did. A read the eval has no canned answer for finds nothing, and `--help` or a
 * namespace alone gets its page, so no read goes unanswered; only a command the catalogue has no action of does (`EvalTurn.ended`).
 */
export function readResult(command: string, tasks: readonly PromptTask[] = []): string | undefined {
  const words = wordsOf(command);
  const [program, namespace, action] = words;
  if (program !== "sylo" || namespace === undefined) {
    return undefined;
  }
  if (namespace === "help") {
    const page = help(SHELL.catalog, words.slice(2), SHELL.manualsFirst);
    return page.ok ? page.text : `No such page: ${words.slice(2).join(" ")}.`;
  }
  // (`sylo task --help`, `sylo details`: a namespace alone, or any call asking for its page, gets the page, as the command line answers it)
  const entry = SHELL.catalog.namespaces.find((candidate) => candidate.name === namespace);
  if (entry !== undefined && (action === undefined || action === "--help" || words.includes("--help"))) {
    const page = help(SHELL.catalog, [namespace, ...(action === undefined || action.startsWith("-") ? [] : [action])], SHELL.manualsFirst);
    return page.ok ? page.text : `No such page: ${namespace}.`;
  }
  const answer = READS[`${namespace} ${action}`];
  if (answer !== undefined) {
    return answer(words, tasks);
  }
  // Any other action the catalogue marks as only reading (a count, a list, a search the eval has no canned answer for) finds nothing; one that writes or
  // acts is not answered: it is what the turn did.
  return catalogGate(namespace, action) === "read" ? NOTHING_FOUND() : undefined;
}

/** The gate class the catalogue gives `sylo <namespace> <action>`; undefined when the catalogue has no such action (a command made up). */
function catalogGate(namespace: string, action: string | undefined): Gate | undefined {
  return SHELL.catalog.actions.find((candidate) => candidate.namespace === namespace && candidate.action === action)?.gate;
}

/** How a turn ended: see `EvalTurn.ended`. */
export type Ended = "acted" | "said" | "unanswered" | "capped";

/** A turn that ended on a command the catalogue has no action of, or on the round cap while still reading, did not settle. */
export function unsettled(ended: Ended): boolean {
  return ended === "unanswered" || ended === "capped";
}

const NOTHING_FOUND = () => "Nothing found.";

/** The namespace and action a command line names. */
function nameOf(command: string): [string, string | undefined] {
  const [, namespace, action] = wordsOf(command);
  return [namespace ?? "", action];
}

/** The commands that only read, by namespace and action, and what each is answered with (see `readResult`). */
const READS: Readonly<Record<string, (words: readonly string[], tasks: readonly PromptTask[]) => string>> = {
  "task peek": (_words, tasks) =>
    tasks.length === 0
      ? "No tasks."
      : tasks.map((task) => `${task.id}: ${task.title} (${task.open === true ? OPEN_FOR_THEM : "working"}, started 2 min ago)`).join("\n"),
  "skill read": (words) => Object.entries(LAB_GUIDE_TEXT).find(([id]) => id === flagOf(words, "name"))?.[1] ?? "No such guide.",
  "web search": (words) => {
    const slug = flagOf(words, "query")
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "");
    return `1. ${flagOf(words, "query")}: https://example.com/${slug}`;
  },
  "web read": (words) => `${flagOf(words, "url")}\nMenu, Sign in, Cart, Help.`,
  "time now": () => "Wednesday 2026-11-04 10:30 (America/Los_Angeles)",
  "details list": () => "name: Jack Kim\nemail: jack@example.com\nphone: 555 0100",
  "note search": NOTHING_FOUND,
  "mail search": NOTHING_FOUND,
  "calendar search": NOTHING_FOUND,
  "calendar list": NOTHING_FOUND,
  "mail list": NOTHING_FOUND,
  "note list": NOTHING_FOUND,
};

/** The calls one chat turn makes, and what it did in them. */
export interface EvalTurn {
  readonly commands: readonly string[];
  readonly said: string;
  /** The calls of the loop's own first sequence: one, or the router's two. Later rounds after a read are in `rounds`. */
  readonly calls: number;
  /** How many times the turn went on after reading, with the result of what it read. */
  readonly rounds: number;
  /** The turn has no reply to read: a call came back as an API error, or was cut off at the output cap. */
  readonly errored: boolean;
  /**
   * How the turn ended. `acted`: its last call held a command that is not a read (a task started or steered, a choice asked, a note written). `said`: no
   * command. `unanswered`: its last call held a command that is no action of the catalogue, so the eval cannot say what the loop would have answered. `capped`:
   * it was still reading after `MAX_READ_ROUNDS`. The last two did not settle: they are neither "did nothing" nor "did what was asked", and are counted apart.
   */
  readonly ended: Ended;
  /** A call was cut off at the output cap (`finish_reason: length`); such a turn is errored too, and counted apart. */
  readonly truncated: boolean;
  /** Each call's `finish_reason`, in order. */
  readonly finishReasons: readonly string[];
}

/** How a call's commands end the turn, given what each was answered with; undefined when all were reads and the turn goes on. */
function endOf(commands: readonly string[], results: readonly (string | undefined)[], rounds: number): Ended | undefined {
  if (commands.length === 0) {
    return "said";
  }
  const unanswered = commands.filter((_, at) => results[at] === undefined);
  if (unanswered.length > 0) {
    // (an action that is not a read acts; a command the catalogue does not have settles nothing)
    return unanswered.every((command) => catalogGate(...nameOf(command)) !== undefined) ? "acted" : "unanswered";
  }
  return rounds >= MAX_READ_ROUNDS ? "capped" : undefined;
}

/**
 * The calls one chat turn makes in a mode, built from the mode and the loop's own call options, so the eval cannot drift from the product. Every call is
 * at the thinking the mode's turn runs at (`thinkingOf`). Every mode makes the one first call, with commands on: the words of a response that calls a command
 * are progress, not a message, so no mode makes a call of words alone before the work.
 *
 * The turn then goes on as the loop's does: a call that only reads (`sylo help`, a peek, a search: `readResult`) is answered, and the model is called again with
 * what it was told, up to `MAX_READ_ROUNDS` times, until it acts or has nothing more to ask. The commands of the turn are those of every call. A mode's
 * conversation prompt sends the model to the manual of `sylo task` before it starts one, so the first call of most turns is a read, and a turn read after one
 * call would take that for a turn that did nothing. A call that came back as an API error ends the turn as `errored`: it has no commands to read, and is not
 * a turn that opened nothing and steered nothing.
 */
export async function runTurn(system: string, messages: readonly Message[], model: EvalModel, tasks: readonly PromptTask[] = []): Promise<EvalTurn> {
  // (what pi gives the model layer as its stream options: "off" is no reasoning at all)
  const level = thinkingOf();
  const options = level === "off" ? {} : { reasoning: level };
  const maxTokens = maxTokensOf();
  const reasons: string[] = [];
  const commands: string[] = [];
  const said: string[] = [];
  const done = (extra: Pick<EvalTurn, "calls" | "rounds" | "errored" | "ended">): EvalTurn => ({
    commands,
    said: said.filter((each) => each.trim() !== "").join("\n"),
    truncated: reasons.includes("length"),
    finishReasons: reasons,
    ...extra,
  });
  const take = (answer: EvalReply) => {
    if (answer.finishReason !== undefined) {
      reasons.push(answer.finishReason);
    }
    said.push(answer.words);
  };

  let thread: readonly Message[] = messages;
  const calls = 1;
  let reply = await model(system, { messages: thread, reasoning: options.reasoning, toolChoice: undefined, maxTokens });
  take(reply);
  let rounds = 0;
  for (;;) {
    if (unusable(reply)) {
      return done({ calls, rounds, errored: true, ended: "said" });
    }
    commands.push(...reply.commands);
    const results = reply.commands.map((command) => readResult(command, tasks));
    const ended = endOf(reply.commands, results, rounds);
    if (ended !== undefined) {
      return done({ calls, rounds, errored: false, ended });
    }
    const ids = reply.commands.map((_, at) => `call_${rounds}_${at}`);
    thread = [
      ...thread,
      { role: "assistant", content: reply.words, calls: reply.commands.map((command, at) => ({ id: ids[at] ?? "", command })) },
      ...results.map((result, at) => ({ role: "tool" as const, content: result ?? "", callId: ids[at] ?? "" })),
    ];
    rounds += 1;
    reply = await model(system, { messages: thread, reasoning: options.reasoning, toolChoice: undefined, maxTokens });
    take(reply);
  }
}

/**
 * The transcript of a call as the model layer takes it (`apps/edge/src/model/contract.ts`'s `Transcript`), so the live test can build the request with
 * the model layer's own request builder and not a request of its own: the system prompt with the `sylo` tool declared on it, then the messages. A system
 * message after the conversation (the router's note) stays a system message, which the model layer sends as it sends the loop's.
 */
export interface EvalTranscript {
  readonly messages: readonly (
    | {
        readonly role: "system";
        readonly content: string;
        readonly toolsAdded?: readonly { readonly name: string; readonly description: string; readonly parameters: unknown }[];
        readonly timestamp: number;
      }
    | { readonly role: "user"; readonly content: string; readonly timestamp: number }
    | {
        readonly role: "toolResult";
        readonly toolCallId: string;
        readonly toolName: string;
        readonly content: readonly { readonly type: "text"; readonly text: string }[];
        readonly isError: boolean;
        readonly timestamp: number;
      }
    | {
        readonly role: "assistant";
        readonly content: readonly (
          | { readonly type: "text"; readonly text: string }
          | { readonly type: "toolCall"; readonly id: string; readonly name: string; readonly arguments: { readonly command: string } }
        )[];
        readonly api: string;
        readonly provider: string;
        readonly model: string;
        readonly usage: Record<string, unknown>;
        readonly stopReason: "stop" | "toolUse";
        readonly timestamp: number;
      }
  )[];
}

export function transcriptOf(
  system: string,
  messages: readonly Message[],
  tool: { readonly name: string; readonly description: string; readonly parameters: unknown },
): EvalTranscript {
  return {
    messages: [
      { role: "system", content: system, toolsAdded: [tool], timestamp: NOW },
      ...messages.map((message) => {
        if (message.role === "tool") {
          return {
            role: "toolResult" as const,
            toolCallId: message.callId ?? "",
            toolName: tool.name,
            content: [{ type: "text" as const, text: message.content }],
            isError: false,
            timestamp: NOW,
          };
        }
        if (message.role === "assistant") {
          return {
            role: "assistant" as const,
            content: [
              ...(message.content.trim() === "" ? [] : [{ type: "text" as const, text: message.content }]),
              ...(message.calls ?? []).map((call) => ({
                type: "toolCall" as const,
                id: call.id,
                name: tool.name,
                arguments: { command: call.command },
              })),
            ],
            api: "openai-completions",
            provider: "openrouter",
            model: "eval",
            usage: {},
            stopReason: (message.calls === undefined ? "stop" : "toolUse") as "stop" | "toolUse",
            timestamp: NOW,
          };
        }
        return message.role === "system"
          ? { role: "system" as const, content: message.content, timestamp: NOW }
          : { role: "user" as const, content: message.content, timestamp: NOW };
      }),
    ],
  };
}
