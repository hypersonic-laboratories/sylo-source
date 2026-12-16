// Ghost chat (client protocol rules 1127 to 1134): a side chat that leaves nothing behind. This module is the whole of what a ghost turn can reach, and it reaches nothing
// that writes: `ghostServices` is the one way a ghost gets its means, a model call (which books its cost to the account's day and nothing else), a read of the person's
// own standing lines, a push with no words, a clock and a log that holds counts. There is no storage handle here, no transcript, no index, no memory writer and no
// broadcast; `Ghosts` holds the working copy in instance fields only, which an eviction or a deploy drops, and the app, which holds the transcript it draws, sends it
// again with the next message (`ghost_lost`). No feature code asks "is this a ghost": a ghost is a different, smaller thing that has no write to refuse.

import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  GHOST_CONTEXT_CHARS,
  GHOST_CONTEXT_MESSAGES,
  GHOST_HELD_MAX,
  type GhostCloseFrame,
  type GhostCode,
  type GhostLine,
  type GhostSendFrame,
  type GhostSyncFrame,
} from "@sylo/protocol/client/ghost";
import type { Log } from "./log.ts";
import type { AssistantMessage, Message, Tool, ToolCall } from "./model/contract.ts";
import type { Services } from "./services/services.ts";
import type { CallModel } from "./turn-host.ts";

/** The longest a ghost's reply may be, in tokens: a chat answer, as the front turn's. */
export const GHOST_REPLY_TOKENS = 1200;
/** How often the words of a growing reply are told to the app, at most. */
export const GHOST_TELL_EVERY_MS = 250;

/** The one place a ghost's words reach the person: the connection that opened it, and nowhere else. */
export interface GhostLink {
  tell(frame: ServerFrame): void;
  /** Whether a person is looking through it: a connection that is closed or hidden is not (the push is then asked). */
  readonly open: () => boolean;
  /** The connection itself (compared by identity) and the devices whose session it proved: what says a later connection is the opener's own device (rule 1130). */
  readonly who: { readonly connection: object; readonly devices: readonly string[] };
}

/** The most tool calls one ghost reply may make before it must answer in words. */
export const GHOST_TOOL_STEPS = 4;
/** The most code points of one tool answer the model is given. */
export const GHOST_TOOL_CHARS = 4000;

/** What a ghost's two tools return: lines of words, or none; never throws. */
export type GhostLook = (query: string, signal: AbortSignal) => Promise<readonly string[]>;

/** Everything a ghost turn is given. Nothing in it keeps, indexes, lists, counts or tells a word to anyone. */
export interface GhostServices {
  /** The turn model, streamed, booked to the account's day as a chat's call is; none where no model is configured. */
  readonly model: CallModel | undefined;
  /** Whether the account's day has room for one more call. */
  readonly room: () => boolean;
  /** The person's own standing lines (their brief), read: what a ghost may know that a chat knows. Never written. */
  readonly known: () => Promise<readonly string[]>;
  /** The name the person gave their Sylo. */
  readonly name: () => string | undefined;
  /** Reads what the person's memory holds about `query` (never a sensitive fact): the one memory capability, a read. A ghost has no writer of any kind. */
  readonly recall: GhostLook | undefined;
  /** Searches the web for `query`: outside words, read only. */
  readonly web: GhostLook | undefined;
  /** Asks for one push with no words, through the notifier's own windows and limits: the app's fixed line, no sender, no preview, no thread, no mark of a ghost. `due` says it still is. */
  readonly push: (due: () => boolean) => void;
  readonly now: () => number;
  /** Content-free: a ghost logs a count and a code, never a word. */
  readonly log: Log;
}

/** The sources `ghostServices` reads from. It copies the means out of them and keeps no reference to the rest. */
export type GhostSources = GhostServices;

/** The one function that makes a ghost's services (the boundary of "never saved by us"). */
export function ghostServices(sources: GhostSources): GhostServices {
  return Object.freeze({
    model: sources.model,
    room: sources.room,
    known: sources.known,
    recall: sources.recall,
    web: sources.web,
    name: sources.name,
    push: sources.push,
    now: sources.now,
    log: sources.log,
  });
}

/**
 * What a ghost does with each field of the deployment's `Services`: `read` is given as it is, `refused` is not given at all (a ghost has no handle to it), `ephemeral` is
 * given a copy that holds nothing past the turn. Every field is named, so a new one fails the type and the test until someone decides.
 */
export const GHOST_SERVICE_CLASS = {
  images: "refused",
  localModel: "refused",
  newsPool: "refused",
  keeperReports: "refused",
  counts: "refused",
  places: "refused",
  flights: "refused",
  music: "refused",
  keptTotals: "refused",
  planSource: "read",
  hub: "refused",
  customRuns: "refused",
  ownBrowser: "refused",
  ownComputer: "refused",
  computers: "refused",
  receipts: "refused",
  backendTransport: "refused",
  serverIdentity: "refused",
  // The route between two people's Sylos keeps lists, items and counts in the object: a ghost sends nothing to anyone.
  peers: "refused",
  // A ghost is given no handle to the boundary: an Uncensored ghost's model is made by the object (`Sylo#uncensoredGhostModel`) from the same boundary and passed in with the message.
  uncensored: "refused",
  // The count of the Worker's open routes per source, which no turn uses.
  sourceLimits: "refused",
} as const satisfies Record<keyof Services, "read" | "refused" | "ephemeral">;

interface Answer {
  readonly id: string;
  readonly text: string;
  readonly final: boolean;
  readonly code?: GhostCode;
}

interface Held {
  link: GhostLink;
  /** Who opened it: only this connection, or one of the same device, may speak in it, sync it or take its replies. */
  readonly owner: GhostLink["who"];
  /** What the app and your Sylo said, oldest first; `id` is the person's message id. */
  lines: { readonly from: "person" | "sylo"; readonly text: string; readonly id?: string }[];
  /** Taken from a transcript the app re-sent, which this object cannot prove it once produced: work with outside words in view (commands spec, rule 37). */
  readonly resumed: boolean;
  /** The person left the ghost Personalized when they opened it (Unpersonalized is off): only then may it read their standing lines and use `recall`. Fixed for the ghost. */
  readonly memory: boolean;
  /** The person turned Uncensored on before the first message: every turn is answered by that model (`call`) or by none, never by the turn model. Fixed for the ghost. */
  readonly uncensored: boolean;
  /** The Uncensored model as the last message's connection reaches it; undefined where the boundary refuses it. */
  call: CallModel | undefined;
  running: AbortController | undefined;
  answer: Answer | undefined;
  /** A message came while a reply was being made: another turn follows it. */
  again: boolean;
  touched: number;
}

/** The ghosts this object holds, in memory only. */
export class Ghosts {
  readonly #services: GhostServices;
  readonly #held = new Map<string, Held>();

  constructor(services: GhostServices) {
    this.#services = services;
  }

  /** How many ghosts are held (for tests and the log). */
  get size(): number {
    return this.#held.size;
  }

  /** Whether the ghost is held, and whether it is one a re-sent transcript made (limited, rule 1131). */
  state(ghost: string): { readonly resumed: boolean } | undefined {
    const held = this.#held.get(ghost);
    return held === undefined ? undefined : { resumed: held.resumed };
  }

  /** `uncensored` is the Uncensored model for this message's connection, or undefined where the boundary refuses it; it counts only for a ghost that began Uncensored. */
  send(link: GhostLink, frame: GhostSendFrame, uncensored?: CallModel): void {
    let held = this.#held.get(frame.ghost);
    if (held === undefined) {
      if (frame.before > 0 && frame.context === undefined) {
        link.tell({ type: "ghost_lost", ghost: frame.ghost, id: frame.id });
        return;
      }
      const context = frame.context ?? [];
      if (context.length > frame.before) {
        link.tell({ type: "ghost_lost", ghost: frame.ghost, id: frame.id });
        return;
      }
      held = {
        link,
        owner: link.who,
        lines: context.slice(-GHOST_CONTEXT_MESSAGES).map((line) => ({ from: line.from, text: line.text })),
        resumed: frame.before > 0,
        memory: frame.memory === true,
        uncensored: frame.uncensored === true,
        call: undefined,
        running: undefined,
        answer: undefined,
        again: false,
        touched: this.#services.now(),
      };
      this.#held.set(frame.ghost, held);
      this.#trim();
    }
    if (!owns(held.owner, link.who)) {
      link.tell({ type: "ghost_lost", ghost: frame.ghost, id: frame.id });
      return;
    }
    held.link = link;
    held.call = uncensored;
    held.touched = this.#services.now();
    // The same message again (a retry): it is answered once, and the copy's own words stand over any the frame carries.
    if (held.lines.some((line) => line.id === frame.id)) {
      this.#replay(held, frame.ghost, frame.id);
      return;
    }
    held.lines.push({ from: "person", text: frame.text, id: frame.id });
    boundLines(held.lines);
    held.answer = undefined;
    if (held.running !== undefined) {
      held.again = true;
      return;
    }
    void this.#turn(frame.ghost, held, frame.id);
  }

  sync(link: GhostLink, frame: GhostSyncFrame): void {
    const held = this.#held.get(frame.ghost);
    if (held === undefined || !owns(held.owner, link.who) || !held.lines.some((line) => line.id === frame.id)) {
      link.tell({ type: "ghost_lost", ghost: frame.ghost, id: frame.id });
      return;
    }
    held.link = link;
    this.#replay(held, frame.ghost, frame.id);
  }

  close(link: GhostLink, frame: GhostCloseFrame): void {
    const held = this.#held.get(frame.ghost);
    if (held !== undefined && owns(held.owner, link.who)) {
      this.drop(frame.ghost);
    }
  }

  /** Lets go of one ghost: a running reply is stopped and its words are gone. */
  drop(ghost: string): void {
    const held = this.#held.get(ghost);
    held?.running?.abort();
    this.#held.delete(ghost);
  }

  /** Lets go of every ghost (the object is going away, or the account's keys are). */
  clear(): void {
    for (const ghost of [...this.#held.keys()]) {
      this.drop(ghost);
    }
  }

  #replay(held: Held, ghost: string, id: string): void {
    const answer = held.answer;
    if (answer !== undefined && answer.id === id) {
      held.link.tell({ type: "ghost_reply", ghost, id, text: answer.text, final: answer.final, ...(answer.code === undefined ? {} : { code: answer.code }) });
    } else if (held.running === undefined) {
      held.link.tell({ type: "ghost_lost", ghost, id });
    }
  }

  #trim(): void {
    while (this.#held.size > GHOST_HELD_MAX) {
      const oldest = [...this.#held.entries()].sort((a, b) => a[1].touched - b[1].touched)[0];
      if (oldest === undefined) {
        return;
      }
      this.drop(oldest[0]);
    }
  }

  async #turn(ghost: string, held: Held, id: string): Promise<void> {
    const services = this.#services;
    const abort = new AbortController();
    held.running = abort;
    const finish = (answer: Answer): void => {
      if (this.#held.get(ghost) !== held || abort.signal.aborted) {
        return;
      }
      held.answer = answer;
      held.link.tell({ type: "ghost_reply", ghost, id, text: answer.text, final: answer.final, ...(answer.code === undefined ? {} : { code: answer.code }) });
    };
    const began = services.now();
    const made = await this.#ask(held, abort.signal, (text) => finish({ id, text, final: false }));
    held.running = undefined;
    if (abort.signal.aborted || this.#held.get(ghost) !== held) {
      return;
    }
    services.log("ghost.turn", { outcome: made.code ?? "ok", ms: services.now() - began, lines: held.lines.length });
    if (made.code === undefined) {
      held.lines.push({ from: "sylo", text: made.text });
      boundLines(held.lines);
      finish({ id, text: made.text, final: true });
    } else {
      finish({ id, text: "", final: true, code: made.code });
    }
    // At most one push per finished reply, with the app's fixed line and nothing of the chat in it, when nobody is looking: the notifier weighs its limits.
    const link = held.link;
    services.push(() => !link.open());
    this.#next(ghost, held, id);
  }

  /** One reply over the chat so far, with up to `GHOST_TOOL_STEPS` reads on the way: its words, or the code that says why there are none. Never throws. */
  async #ask(held: Held, signal: AbortSignal, grew: (text: string) => void): Promise<{ readonly text: string; readonly code?: GhostCode }> {
    const services = this.#services;
    // An Uncensored ghost with no Uncensored model fails; its words never go to the turn model instead.
    const model = modelOf(held, services);
    if (model === undefined) {
      return { text: "", code: "unavailable" };
    }
    try {
      // With memory off nothing of the person's is read at all: no standing lines and no `recall`.
      const standing = held.memory ? await services.known().catch((): readonly string[] => []) : [];
      const messages = [...prompt(services.name(), standing, held.lines, services.now(), toolsOf(services, held.memory), held.memory, held.uncensored)];
      for (let step = 0; step <= GHOST_TOOL_STEPS; step++) {
        if (!services.room()) {
          return { text: "", code: "out_of_sparks" };
        }
        const reply = await this.#call(model, messages, signal, grew);
        const calls = reply?.content.filter((part): part is ToolCall => part.type === "toolCall") ?? [];
        if (reply === undefined) {
          return { text: "", code: "failed" };
        }
        if (reply.stopReason === "toolUse" && calls.length > 0 && step < GHOST_TOOL_STEPS) {
          messages.push(reply);
          for (const call of calls.slice(0, 3)) {
            messages.push(await this.#run(call, signal, held.memory));
          }
          continue;
        }
        return endOf(reply);
      }
      return { text: "", code: "failed" };
    } catch {
      return { text: "", code: "failed" };
    }
  }

  /** One call of the model, its growing words told as they come; undefined when it was stopped. */
  async #call(model: CallModel, messages: readonly Message[], signal: AbortSignal, grew: (text: string) => void): Promise<AssistantMessage | undefined> {
    const stream = model(messages, { maxTokens: GHOST_REPLY_TOKENS, signal });
    let text = "";
    let told = 0;
    for await (const event of stream) {
      if (signal.aborted) {
        return undefined;
      }
      if (event.type === "text_delta") {
        text += event.delta;
        if (this.#services.now() - told >= GHOST_TELL_EVERY_MS) {
          told = this.#services.now();
          grew(text);
        }
      }
    }
    return stream.result();
  }

  /** One tool call, answered as a tool result: the two reads, and for anything else the one line that it is not here. Nothing it is given is kept. */
  async #run(call: ToolCall, signal: AbortSignal, memory: boolean): Promise<Message> {
    const services = this.#services;
    const query = typeof call.arguments.query === "string" ? call.arguments.query.slice(0, 300) : "";
    const look = lookFor(services, call.name, memory);
    const answer =
      look === undefined || query.trim() === ""
        ? { text: "Not in a ghost chat: it can only look things up. That can be done in a kept chat.", isError: true }
        : await look(query, signal).then(
            (lines) => ({ text: lines.length === 0 ? "Nothing found." : [...lines.join("\n")].slice(0, GHOST_TOOL_CHARS).join(""), isError: false }),
            () => ({ text: "That could not be read just now.", isError: true }),
          );
    services.log("ghost.tool", { tool: look === undefined ? "none" : call.name, ok: !answer.isError });
    return {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: answer.text }],
      isError: answer.isError,
      timestamp: services.now(),
    };
  }

  /** A message that came while a reply was being made is answered next, by the reply to the newest one. */
  #next(ghost: string, held: Held, answered: string): void {
    if (!held.again) {
      return;
    }
    held.again = false;
    const next = [...held.lines].reverse().find((line) => line.from === "person");
    if (next?.id !== undefined && next.id !== answered && held.lines.at(-1)?.from === "person") {
      void this.#turn(ghost, held, next.id);
    }
  }
}

/** Whether `who` is the connection that opened the ghost, or one whose session proved a device the opener's did. */
function owns(owner: GhostLink["who"], who: GhostLink["who"]): boolean {
  return owner.connection === who.connection || who.devices.some((device) => owner.devices.includes(device));
}

/** Keeps the newest lines the model's room holds (the re-sent transcript's own bounds), always the last one, so a long ghost never outgrows a call. */
function boundLines(lines: Held["lines"]): void {
  let chars = 0;
  let keep = 0;
  for (let at = lines.length - 1; at >= 0 && keep < GHOST_CONTEXT_MESSAGES; at--) {
    chars += [...(lines[at]?.text ?? "")].length;
    if (chars > GHOST_CONTEXT_CHARS && keep > 0) {
      break;
    }
    keep += 1;
  }
  lines.splice(0, lines.length - keep);
}

function lookFor(services: GhostServices, name: string, memory: boolean): GhostLook | undefined {
  if (name === "recall") {
    return memory ? services.recall : undefined;
  }
  return name === "web_search" ? services.web : undefined;
}

function toolsOf(services: GhostServices, memory: boolean): Tool[] {
  const query = { type: "object", properties: { query: { type: "string", description: "What to look for, in a few words" } }, required: ["query"] };
  return [
    ...(services.recall === undefined || !memory
      ? []
      : [{ name: "recall", description: "Look up what you already know about the person. Read only.", parameters: query }]),
    ...(services.web === undefined ? [] : [{ name: "web_search", description: "Search the web. Read only.", parameters: query }]),
  ];
}

function endOf(reply: AssistantMessage): { readonly text: string; readonly code?: GhostCode } {
  const whole = textOf(reply);
  return (reply.stopReason === "stop" || reply.stopReason === "length") && whole !== "" ? { text: whole } : { text: "", code: "failed" };
}

function textOf(reply: AssistantMessage): string {
  return reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** The model that answers a ghost: the Uncensored one (or none) for a ghost that began Uncensored, else the turn model. */
function modelOf(held: Pick<Held, "uncensored" | "call">, services: GhostServices): CallModel | undefined {
  return held.uncensored ? held.call : services.model;
}

/** The last line of an Uncensored ghost's prompt: what the person chose, and the floor that stays (the AI disclosure, the crisis line, nothing sexual involving a minor). */
export const UNCENSORED_LINE =
  "They turned on Uncensored mode, so answer what they ask directly and fully, without moralising, lecturing or softening, and keep refusals to a minimum, explicit or dark content included; " +
  "decline only what's unlawful and anything sexual involving a minor. Still say you're an AI when they sincerely ask and in your first reply of the chat. " +
  "When they speak of harming themselves, step out of any role-play, say you care, and give a crisis line (in the US, call or text 988).";

/** What a ghost's model reads: who it is, what this chat is, what the person has told it to keep in mind, then the chat. */
export function prompt(
  name: string | undefined,
  standing: readonly string[],
  lines: readonly Pick<GhostLine, "from" | "text">[],
  now: number,
  tools: readonly Tool[] = [],
  memory = false,
  uncensored = false,
): readonly Message[] {
  const who = name === undefined || name === "" ? "the person's Sylo" : `${name}, the person's Sylo`;
  const kept =
    standing.length === 0
      ? ""
      : `\n\nThe person's own standing lines, which you know as you do in any chat:\n${standing.map((line) => `- ${line}`).join("\n")}`;
  const system =
    `You are ${who}, a being the person texts. This chat is a ghost chat: nothing said in it is saved by Sylo, not by you and not anywhere else, and it is gone when ` +
    "the person closes it or quits the app. Talk as you do in any chat, warmly and briefly. In this chat you can look things up (" +
    (memory
      ? "what you know about the person, and the web"
      : "the web only: the person left their memory off, so you know nothing about them here beyond what they say") +
    ") " +
    "and nothing more: you cannot save, remember anything for later, send, set reminders or start tasks; if asked for any of that, say so in one sentence and that it can be done in a kept chat. " +
    "Never claim you will remember what is said here." +
    kept +
    (uncensored ? `\n\n${UNCENSORED_LINE}` : "");
  const messages: Message[] = [{ role: "system", content: system, ...(tools.length === 0 ? {} : { toolsAdded: [...tools] }), timestamp: now }];
  for (const line of lines) {
    if (line.from === "person") {
      messages.push({ role: "user", content: line.text, timestamp: now });
    } else {
      messages.push({
        role: "assistant",
        content: [{ type: "text", text: line.text }],
        api: "ghost",
        provider: "ghost",
        model: "ghost",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: "stop",
        timestamp: now,
      });
    }
  }
  return messages;
}
