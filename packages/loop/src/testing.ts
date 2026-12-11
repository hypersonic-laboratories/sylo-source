// Doubles for testing the loop on Node and in workerd without a network: a scripted model that streams pi's events, a transcript and queue
// kept in memory, and commands that reach a turn's or a run's hands.
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, AssistantMessageEvent, Message, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { type Call, defineCommand, defineNamespace, type Namespace } from "@sylo/cli/command";
import type { HostCall, SyloContext } from "@sylo/cli/context";
import { newModelEventStream, OUTCOME_COMMAND } from "./agent-run.ts";
import { INTAKE_INSTRUCTION } from "./intake.ts";
import { recordedWords, recordOf } from "./person-record.ts";
import { STATE_NOTE } from "./prompt.ts";
import type { KeptValues } from "./reaction-turns.ts";
import {
  type CheckpointStore,
  type Committed,
  type Erasure,
  headOf,
  isSet,
  type MessageDeletion,
  orderReactions,
  type PersonMessage,
  type QueueStore,
  type Reaction,
  type ReactionStore,
  type Run,
  type RunMail,
  type RunMailStore,
  type RunStore,
  type Stored,
  type Message as StoredMessage,
  type SyloMessage,
  type TranscriptStore,
} from "./store.ts";
import { ASKED_AGAIN, lostActionStop } from "./typed-command.ts";

type Usage = AssistantMessage["usage"];
type Ending = "stop" | "toolUse";

export function usage(costUsd = 0, input = 100, output = 20): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: costUsd },
  };
}

/** A model reply: what it streams, and how it ends. */
export interface Scripted {
  /** Text deltas, streamed one per event. */
  readonly text?: readonly string[];
  /** `sylo` command lines the reply calls. */
  readonly commands?: readonly string[];
  readonly usage?: Usage;
  /** Streams `text`, then waits until the call is aborted instead of ending. */
  readonly stall?: true;
  /** Streams `text`, then waits for this before ending. */
  readonly hold?: Promise<void>;
  /** Streams `text`, then fails as the model module does once its retries are spent. */
  readonly fail?: true;
  /** With `fail`: the kind of trouble the failed reply names (client protocol, rule 926), as the model module marks it. */
  readonly problem?: "refused" | "no_money" | "rate_limited" | "overloaded" | "down" | "bad_model";
  /** With `fail`: the account's limit that refused the call, as the model module marks it. */
  readonly limit?: "week" | "day";
  /** Ends the reply as the model module does one whose action was lost, with the command already cut out of its `text` (`lostActionStop`). */
  readonly lost?: "typed" | "markup";
  /** The model layer asked the model again for this reply (it took a second model call): the run counts it as two steps. */
  readonly asked?: true;
}

/** One call the scripted model got: the transcript pi sent and the options. */
export interface ModelCall {
  /** The messages of the call without the state block (`tailText`), which `state` holds: tests read the conversation, and the block where it is their subject. */
  readonly messages: readonly Message[];
  /** The words of the call's own state block, the last user message that opens with `STATE_NOTE`; undefined when it carried none. The blocks of earlier turns replayed in the history are not in `messages` either. */
  readonly state: string | undefined;
  /** Every message of the call as the model read it, the state blocks of earlier turns where the history replays them. */
  readonly wire: readonly Message[];
  readonly options: SimpleStreamOptions | undefined;
}

function isState(message: Message): boolean {
  return message.role === "user" && textOf(message).startsWith(STATE_NOTE);
}

/** A call's messages without the state block, as a test reads the conversation. */
export function withoutState(messages: readonly Message[]): Message[] {
  return messages.filter((message) => !isState(message));
}

/** A call as a test reads it: the context's messages, with the state block taken out and kept beside them. */
function called(messages: readonly Message[], options: SimpleStreamOptions | undefined): ModelCall {
  const state = messages.findLast(isState);
  return { messages: messages.filter((message) => !isState(message)), state: state === undefined ? undefined : textOf(state), wire: [...messages], options };
}

export interface ScriptedModel {
  readonly streamFn: StreamFn;
  readonly calls: readonly ModelCall[];
}

/** Whether a call is the intake call (`intake.ts`): the person's words read first by a turn in a mode with intake, not a step of the conversation. */
export function isIntakeCall(messages: readonly Message[]): boolean {
  const first = messages[0];
  return first?.role === "system" && textOf(first).startsWith(INTAKE_INSTRUCTION.slice(0, 80));
}

/**
 * Answers each call with the next reply in `replies`, or with `fallback` once they run out. The intake call of a turn in a mode with intake is no step of the
 * conversation: it is answered with nothing, so the turn goes on as without it, and is neither counted nor given a reply of `replies`; `answersIntake` has it
 * counted and answered from `replies` like any other, for a test of intake.
 */
export function scriptedModel(
  replies: readonly Scripted[],
  fallback: Scripted = { text: ["Done."] },
  options: { readonly answersIntake?: true } = {},
): ScriptedModel {
  const calls: ModelCall[] = [];
  const streamFn: StreamFn = (_model, context, callOptions) => {
    if (options.answersIntake !== true && isIntakeCall(context.messages)) {
      const quiet = newModelEventStream();
      void play(quiet, { text: [] }, 0, callOptions?.signal);
      return quiet;
    }
    calls.push(called(context.messages, callOptions));
    const stream = newModelEventStream();
    void play(stream, replies[calls.length - 1] ?? fallback, calls.length, callOptions?.signal);
    return stream;
  };
  return { streamFn, calls };
}

/**
 * A model that reads what its commands returned: each call is answered with what `reply` makes of every result so far, oldest first, and of
 * which call it is, from 1. So a test's model can list something and then use what the list said, as a model does.
 */
export function readingModel(reply: (results: readonly string[], call: number) => Scripted): ScriptedModel {
  const calls: ModelCall[] = [];
  const streamFn: StreamFn = (_model, context, options) => {
    if (isIntakeCall(context.messages)) {
      const quiet = newModelEventStream();
      void play(quiet, { text: [] }, 0, options?.signal);
      return quiet;
    }
    calls.push(called(context.messages, options));
    const results = context.messages.filter((message) => message.role === "toolResult").map(textOf);
    const stream = newModelEventStream();
    void play(stream, reply(results, calls.length), calls.length, options?.signal);
    return stream;
  };
  return { streamFn, calls };
}

async function play(stream: ReturnType<typeof newModelEventStream>, reply: Scripted, call: number, signal: AbortSignal | undefined): Promise<void> {
  const commands = reply.commands ?? [];
  const ending: Ending = commands.length > 0 ? "toolUse" : "stop";
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "scripted",
    model: "scripted",
    usage: reply.usage ?? usage(),
    stopReason: ending,
    timestamp: call,
  };
  const push = (event: AssistantMessageEvent): void => stream.push(event);
  await Promise.resolve();
  if (signal?.aborted === true) {
    push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted", errorMessage: "aborted" } });
    stream.end();
    return;
  }
  push({ type: "start", partial: message });
  let text = "";
  for (const delta of reply.text ?? []) {
    text += delta;
    message.content = [{ type: "text", text }];
    push({ type: "text_delta", contentIndex: 0, delta, partial: message });
    await Promise.resolve();
  }
  await reply.hold;
  if (reply.fail === true) {
    push({
      type: "error",
      reason: "error",
      error: {
        ...message,
        stopReason: "error",
        errorMessage: "scripted failure",
        ...(reply.problem === undefined ? {} : { rawStopReason: `problem:${reply.problem}` }),
        ...(reply.limit === undefined ? {} : { rawStopReason: `limit:${reply.limit}` }),
      },
    });
    stream.end();
    return;
  }
  if (reply.stall === true) {
    await new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
      }
      signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    const stopped: AssistantMessage = { ...message, stopReason: "aborted", errorMessage: "aborted" };
    push({ type: "error", reason: "aborted", error: stopped });
    stream.end();
    return;
  }
  for (const [index, command] of commands.entries()) {
    const toolCall = { type: "toolCall" as const, id: `call-${call}-${index}`, name: "sylo", arguments: { command } };
    message.content = [...message.content, toolCall];
    push({ type: "toolcall_end", contentIndex: message.content.length - 1, toolCall, partial: message });
  }
  if (reply.lost !== undefined) {
    message.rawStopReason = lostActionStop(reply.lost, reply.asked === true);
  } else if (reply.asked === true) {
    message.rawStopReason = ASKED_AGAIN;
  }
  push({ type: "done", reason: ending, message });
  stream.end();
}

/** Answers a background task's calls (their first message is the task) from `task`, and every other call from `conversation`. */
export function splitModel(conversation: ScriptedModel, task: ScriptedModel): StreamFn {
  return (model, context, options) => {
    const isTask = firstAsked(context.messages).startsWith("Your task:");
    return (isTask ? task : conversation).streamFn(model, context, options);
  };
}

/** The ids of the calls made in the model's place to hand it a card's outcome. */
function outcomeCalls(messages: readonly Message[]): Set<string> {
  return new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) =>
            part.type === "toolCall" && (part.arguments.command === OUTCOME_COMMAND || String(part.arguments.command).startsWith("sylo task result --id "))
              ? [part.id]
              : [],
          )
        : [],
    ),
  );
}

/** The cards' outcomes the model read, oldest first: the results of the calls made in its place. */
export function outcomesRead(messages: readonly Message[]): string[] {
  const calls = outcomeCalls(messages);
  return messages.filter((message) => message.role === "toolResult" && calls.has(message.toolCallId)).map(textOf);
}

/** The results of the commands the model called itself, oldest first: no card's outcome among them. */
export function commandResults(messages: readonly Message[]): string[] {
  const calls = outcomeCalls(messages);
  return messages.filter((message) => message.role === "toolResult" && !calls.has(message.toolCallId)).map(textOf);
}

/**
 * The message a model call is told apart by in a test: a task's own first message ("Your task: ...", the chat above it and the note that it is
 * context set aside), else the first message of the person's.
 */
export function firstAsked(messages: readonly Message[]): string {
  const texts = messages.filter((message) => message.role === "user").map(textOf);
  const task = texts.find((text) => /^(?:[^\n]+\n\n)?Your task:/.test(text));
  return task === undefined ? (texts[0] ?? "") : task.slice(task.indexOf("Your task:"));
}

/** The text of a pi message, or "" for one without text. */
export function textOf(message: Message | undefined): string {
  if (message === undefined || message.role === "system") {
    return message?.role === "system" && typeof message.content === "string" ? message.content : "";
  }
  if (typeof message.content === "string") {
    return message.content;
  }
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export interface MemoryStore {
  readonly transcript: TranscriptStore;
  readonly reactions: ReactionStore;
  readonly queue: QueueStore;
  readonly runs: RunStore;
  readonly mail: RunMailStore;
  readonly checkpoints: CheckpointStore;
  readonly messages: readonly Committed[];
  readonly pending: () => readonly number[];
  /** Every run stored, by id. */
  readonly stored: ReadonlyMap<string, Run>;
  /** Every piece of mail no run has taken yet, oldest first. */
  readonly letters: () => readonly RunMail[];
  readonly erased: readonly Erasure[];
}

/** A transcript, queue, runs, run mail and checkpoints in memory, meeting the store's contract for what turns and runs use. */
export function memoryStore(): MemoryStore {
  const messages: Committed[] = [];
  const erased: Erasure[] = [];
  const deleted: MessageDeletion[] = [];
  // The person's deleted messages' ids, with the deletion that took each, kept as long as the deletion (client protocol, rule 18).
  const deletedSends = new Map<string, MessageDeletion>();
  const deletedRepeat = (person: PersonMessage): Stored<PersonMessage> | undefined => {
    const deletion = deletedSends.get(person.clientMessageId);
    return deletion === undefined ? undefined : { message: { ...person, seq: deletion.message, at: deletion.at }, created: false, deleted: deletion };
  };
  let lastSeq = 0;
  const queued = new Set<number>();
  const checkpointed = new Map<string, Uint8Array>();
  const stored = new Map<string, Run>();
  let letters: RunMail[] = [];
  let mailIds = 0;
  let reacted: Reaction[] = [];
  const append = <M extends StoredMessage>(message: M, at: number): Stored<M> => {
    lastSeq += 1;
    const committed = { ...message, seq: lastSeq, at };
    messages.push(committed);
    return { message: committed, created: true };
  };
  const transcript: TranscriptStore = {
    admit: async (person, at, toRun) => {
      const found = messages.find((kept) => kept.from === "person" && kept.clientMessageId === person.clientMessageId);
      if (found !== undefined) {
        return { message: { ...person, seq: found.seq, at: found.at }, created: false };
      }
      const gone = deletedRepeat(person);
      if (gone !== undefined) {
        return gone;
      }
      const added = append<PersonMessage>(person, at);
      if (toRun === undefined) {
        queued.add(added.message.seq);
      } else {
        letters.push({ id: ++mailIds, runId: toRun, at, from: "person", seq: added.message.seq, text: person.text });
      }
      return added;
    },
    record: async (person, at) => {
      const found = messages.find((kept) => kept.from === "person" && kept.clientMessageId === person.clientMessageId);
      if (found !== undefined) {
        return { message: { ...person, seq: found.seq, at: found.at }, created: false };
      }
      return deletedRepeat(person) ?? append<PersonMessage>(person, at);
    },
    commit: async (message, at) => {
      const found = messages.find((kept): kept is Committed<SyloMessage> => kept.from === "sylo" && kept.messageId === message.messageId);
      return found === undefined ? append<SyloMessage>(message, at) : { message: found, created: false };
    },
    acked: async (clientMessageId) => {
      const found = messages.find((kept) => kept.from === "person" && kept.clientMessageId === clientMessageId);
      if (found !== undefined) {
        return { seq: found.seq, at: found.at };
      }
      const gone = deletedSends.get(clientMessageId);
      return gone === undefined ? undefined : { seq: gone.message, at: gone.at };
    },
    latestSeq: async () => lastSeq,
    exists: async (seqs) => new Set(seqs.filter((seq) => messages.some((message) => message.seq === seq))),
    latest: async (afterSeq, limit) => messages.filter((message) => message.seq > afterSeq).slice(-limit),
    heads: async (afterSeq, limit) =>
      messages
        .filter((message) => message.seq > afterSeq)
        .slice(-limit)
        .map(headOf),
    between: async (fromAt, beforeAt, limit) =>
      messages
        .filter((message) => message.at >= fromAt && message.at < beforeAt)
        .slice(-limit)
        .map(headOf),
    bySeqs: async (seqs) => messages.filter((message) => seqs.includes(message.seq)),
    byId: async (id) => messages.find((message) => (message.from === "person" ? message.clientMessageId : message.messageId) === id),
    around: async (seq, thread, before, after) => {
      const same = messages.filter((message) => message.thread === thread);
      const at = same.findIndex((message) => message.seq === seq);
      if (at < 0) {
        return { held: false, messages: [], moreBefore: false, moreAfter: false };
      }
      return { held: true, messages: same.slice(Math.max(0, at - before), at + after + 1), moreBefore: at > before, moreAfter: at + after + 1 < same.length };
    },
    newest: async (thread, count) => {
      const same = messages.filter((message) => message.thread === thread);
      return { held: same.length > 0, messages: same.slice(-count), moreBefore: same.length > count, moreAfter: false };
    },
    older: async (beforeSeq, limit) => {
      const below = messages.filter((message) => beforeSeq === undefined || message.seq < beforeSeq).reverse();
      const read = below.slice(0, limit);
      const lowest = read.at(-1)?.seq;
      return { messages: read, looked: read.length, ...(lowest === undefined ? {} : { lowest }), more: below.length > read.length };
    },
    erase: async (thread, at) => {
      const gone = new Set(messages.filter((message) => message.thread === thread).map((message) => message.seq));
      const before = erased.findLast((kept) => kept.thread === thread);
      if (gone.size === 0 && before !== undefined) {
        return { erasure: before, created: false };
      }
      const runsGone = new Set(
        [...stored.values()].filter((run) => run.thread === thread && run.status !== "running" && run.status !== "waiting").map((run) => run.runId),
      );
      for (let index = messages.length - 1; index >= 0; index--) {
        if (gone.has(messages[index]?.seq ?? 0)) {
          messages.splice(index, 1);
        }
      }
      for (const seq of gone) {
        queued.delete(seq);
      }
      reacted = reacted.filter((reaction) => !gone.has(reaction.seq));
      for (const runId of runsGone) {
        stored.delete(runId);
      }
      letters = letters.filter((letter) => !runsGone.has(letter.runId) && (letter.seq === undefined || !gone.has(letter.seq)));
      lastSeq += 1;
      const erasure: Erasure = { seq: lastSeq, at, thread };
      erased.push(erasure);
      return { erasure, created: true };
    },
    erasures: async (afterSeq) => erased.filter((erasure) => erasure.seq > afterSeq),
    deleteMessage: async (seq, at) => {
      const before = deleted.find((each) => each.message === seq);
      const found = messages.findIndex((message) => message.seq === seq);
      const gone = messages[found];
      if (gone === undefined || (gone.from === "person" && recordOf(gone).cardId !== undefined)) {
        return before === undefined ? undefined : { deletion: before, created: false };
      }
      const thread = gone.thread;
      messages.splice(found, 1);
      queued.delete(seq);
      reacted = reacted.filter((reaction) => reaction.seq !== seq);
      letters = letters.filter((letter) => letter.seq !== seq);
      lastSeq += 1;
      const deletion: MessageDeletion = { seq: lastSeq, at, message: seq };
      deleted.push(deletion);
      if (gone.from === "person") {
        deletedSends.set(gone.clientMessageId, deletion);
      }
      return { deletion, created: true, ...(thread === undefined ? {} : { thread }) };
    },
    deletions: async (afterSeq) => deleted.filter((deletion) => deletion.seq > afterSeq),
  };
  const reactions: ReactionStore = {
    set: async (reaction) => {
      const message = messages.find((kept) => kept.seq === reaction.seq);
      if (message === undefined || (reaction.from === "sylo" && message.from !== "person")) {
        return undefined;
      }
      reacted = [...reacted.filter((kept) => kept.seq !== reaction.seq || kept.from !== reaction.from), reaction];
      return reaction;
    },
    latest: async (limit) => {
      const seqs = new Set(messages.slice(-limit).map((message) => message.seq));
      return orderReactions(reacted.filter((reaction) => seqs.has(reaction.seq)));
    },
    between: async (fromSeq, toSeq) => orderReactions(reacted.filter(isSet).filter((reaction) => reaction.seq >= fromSeq && reaction.seq <= toSeq)),
  };
  const queue: QueueStore = {
    pending: async () => messages.filter((message): message is Committed<PersonMessage> => message.from === "person" && queued.has(message.seq)),
    consume: async (seqs) => {
      for (const seq of seqs) {
        queued.delete(seq);
      }
    },
    requeue: async (seqs) => {
      for (const seq of seqs) {
        if (messages.some((message) => message.seq === seq)) {
          queued.add(seq);
        }
      }
    },
  };
  const checkpoints: CheckpointStore = {
    put: async (key, checkpoint) => {
      checkpointed.set(key, checkpoint.slice());
    },
    get: async (key) => checkpointed.get(key)?.slice(),
    delete: async (key) => {
      checkpointed.delete(key);
    },
  };
  const runs: RunStore = {
    put: async (run) => {
      stored.set(run.runId, { ...run });
    },
    get: async (runId) => stored.get(runId),
    unfinished: async () =>
      [...stored.values()].filter((run) => run.status === "running" || run.status === "waiting").sort((a, b) => a.startedAt - b.startedAt),
  };
  const mail: RunMailStore = {
    relay: async (runId, text, at, from = "relay") => {
      const letter: RunMail = { id: ++mailIds, runId, at, from, text };
      letters.push(letter);
      return letter;
    },
    pending: async (runId) => letters.filter((letter) => letter.runId === runId),
    consume: async (ids) => {
      letters = letters.filter((letter) => !ids.includes(letter.id));
    },
    release: async (runId) => {
      const seqs = letters.flatMap((letter) => (letter.runId === runId && letter.seq !== undefined ? [letter.seq] : []));
      const relayed = letters.filter((letter) => letter.runId === runId && letter.from === "relay");
      letters = letters.filter((letter) => letter.runId !== runId);
      for (const seq of seqs) {
        queued.add(seq);
      }
      return { queued: seqs.sort((a, b) => a - b), relayed };
    },
    claim: async (runId, seq) => {
      const message = messages.find((kept) => kept.seq === seq);
      if (!queued.has(seq) || message?.from !== "person") {
        return false;
      }
      queued.delete(seq);
      letters.push({ id: ++mailIds, runId, at: message.at, from: "person", seq, text: recordedWords(message) });
      return true;
    },
  };
  return {
    transcript,
    reactions,
    queue,
    runs,
    mail,
    checkpoints,
    messages,
    pending: () => [...queued].sort((a, b) => a - b),
    stored,
    letters: () => [...letters],
    erased,
  };
}

/** Small values kept in memory, as a host keeps them in its own storage: what `keptReactionInbox` is built over in a test. */
export function memoryValues(): KeptValues & { readonly values: ReadonlyMap<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    get: (key) => values.get(key),
    put: (key, value) => {
      values.set(key, value);
    },
  };
}

/** The arguments `sylo hands call` sends with each op it knows: the device-host spec's own examples, so they pass its check. */
export const PROBE_CALLS: Readonly<Record<string, HostCall>> = Object.freeze({
  status: { op: "status", args: {} },
  notes_search: { op: "notes_search", args: { query: "milk", limit: 5 } },
  notes_add: { op: "notes_add", args: { title: "Groceries", text: "eggs, oat milk" } },
  notes_delete: { op: "notes_delete", args: { id: "note-1" } },
  mail_send: { op: "mail_send", args: { to: ["ana@example.com"], subject: "Lunch", body: "At one?" } },
});

const probeCall = defineCommand(
  {
    namespace: "hands",
    action: "call",
    summary: "Send the person's Mac one op with set arguments, and print its answer.",
    gate: "read",
    flags: [{ name: "op", type: "string", description: "The op, such as notes_search.", required: true, maxLength: 32 }],
    output: { maxChars: 2000 },
    examples: [{ command: "sylo hands call --op notes_search", description: "Search the notes." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const request = PROBE_CALLS[flags.op] ?? { op: flags.op, args: {} };
    return JSON.stringify(await call.ctx.hands.call(request, { signal: call.signal, ...(call.key === undefined ? {} : { key: call.key }) }));
  },
);

const probeUse = defineCommand(
  {
    namespace: "hands",
    action: "use",
    summary: "Choose the person's Mac by its name.",
    gate: "read",
    flags: [{ name: "mac", type: "string", description: "Its name.", required: true, maxLength: 40 }],
    output: { maxChars: 2000 },
    examples: [{ command: 'sylo hands use --mac "Kitchen Mac"', description: "Choose the kitchen Mac." }],
  },
  async (flags, call: Call<SyloContext>) => JSON.stringify(await call.ctx.hands.use(flags.mac)),
);

const probeWait = defineCommand(
  {
    namespace: "hands",
    action: "wait",
    summary: "Wait for one of the person's Macs to connect.",
    gate: "read",
    flags: [{ name: "minutes", type: "integer", description: "How long to wait.", required: true, min: 1, max: 1440 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo hands wait --minutes 30", description: "Wait half an hour." }],
  },
  async (flags, call: Call<SyloContext>) => call.ctx.hands.waitForMac(flags.minutes, call.signal),
);

const probeMacs = defineCommand(
  {
    namespace: "hands",
    action: "macs",
    summary: "List the person's Macs.",
    gate: "read",
    output: { maxChars: 4000 },
    examples: [{ command: "sylo hands macs", description: "List them." }],
  },
  async (_flags, call: Call<SyloContext>) => JSON.stringify(await call.ctx.hands.macs()),
);

/** `sylo hands`: what a test drives a turn's or a run's hands with, before a namespace of the catalogue does. Never in a catalogue. */
export const HANDS_PROBE: Namespace<SyloContext> = defineNamespace({ name: "hands", summary: "Reach the person's Macs, for tests." }, [
  probeCall,
  probeUse,
  probeWait,
  probeMacs,
]);
